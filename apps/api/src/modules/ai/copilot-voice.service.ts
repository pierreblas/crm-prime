import { createHash } from "node:crypto";
import { BadRequestException, Injectable, Logger, type OnModuleDestroy, ServiceUnavailableException } from "@nestjs/common";
import { voiceCostTokens, type CopilotSpeech, type CopilotTranscript } from "@crm/shared";
import { env } from "../../common/utils/env";
import { PrismaService } from "../../infra/prisma/prisma.service";
import type { ReadFile } from "../../infra/storage/storage.provider";
import { AiSettingsService } from "./ai-settings.service";
import { AiUsageService } from "./ai-usage.service";
import { VOICE_RATE, VoiceLines, type SpeechRequest, type SpokenAudio } from "./copilot-realtime";
import { sameSpeech, wavOf } from "./copilot-speech";
import type { CopilotViewer } from "./copilot-viewer";
import { MediaUnderstandingService } from "./media-understanding.service";

/** Cuánto se espera a la voz: una frase de 15 segundos tarda unos 4 en llegar. */
const VOICE_TIMEOUT_MS = 20_000;
/** Lo que el navegador entiende como «no hay voz aquí»: dice la respuesta con la voz del aparato. */
const NO_VOICE = "La voz no está disponible ahora mismo.";

/**
 * La voz del copiloto de la cabecera: se le habla y responde hablando.
 *
 *  - HABLARLE es dictar. El audio se pasa a texto (con los nombres propios de
 *    la cuenta como pista) y se pregunta como siempre. El audio no se guarda.
 *  - RESPONDE en voz alta un resumen corto de lo que ya escribió. Lo que
 *    propone hacer se sigue confirmando con el botón, nunca con la voz.
 *  - Para que no tarde, la conexión con la voz se abre en cuanto termina de
 *    hablar (mientras se pasa a texto y se piensa) y se queda abierta entre
 *    respuesta y respuesta de esa conversación.
 *
 * Todo sale de los tokens del plan (decisión del dueño, 21-12-2026): el
 * dictado como el resto de audios, y la voz convertida a tokens por lo que
 * costó de verdad, porque un token de audio cuesta 80 veces uno del plan.
 */
@Injectable()
export class CopilotVoiceService implements OnModuleDestroy {
  private readonly logger = new Logger("CopilotVoice");
  private readonly lines = new VoiceLines();
  /** Quien de verdad habla; las pruebas ponen aquí una voz de mentira. */
  synth: (req: SpeechRequest) => Promise<SpokenAudio> = (req) => this.lines.say(req);
  /** Abrir por adelantado la línea por la que hablará; las pruebas ponen aquí un apunte. */
  prepare: (req: SpeechRequest) => void = (req) => this.lines.warm(req);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: AiSettingsService,
    private readonly usage: AiUsageService,
    private readonly media: MediaUnderstandingService,
  ) {}

  onModuleDestroy(): void {
    this.lines.closeAll();
  }

  // ── Hablarle ────────────────────────────────────────────────

  /** `aloud`: la respuesta se va a decir en voz alta, así que la voz se va conectando ya. */
  async transcribe(file: ReadFile, viewer: CopilotViewer, opts: { aloud?: boolean } = {}): Promise<CopilotTranscript> {
    if (opts.aloud) void this.warm(viewer.userId);
    let result: Awaited<ReturnType<MediaUnderstandingService["transcribeForCopilot"]>>;
    try {
      result = await this.media.transcribeForCopilot(file, await this.keywords(viewer));
    } catch {
      throw new ServiceUnavailableException("No pudimos entender el audio ahora mismo. Inténtalo de nuevo o escríbelo.");
    }
    if ("text" in result) return { text: result.text.slice(0, 4000) };
    if (result.error === "no_ai") {
      throw new ServiceUnavailableException("Para hablarle al Copiloto hace falta la IA de Driony o una clave de OpenAI. Mientras tanto, escríbele.");
    }
    if (result.error === "silent") throw new BadRequestException("No se oyó nada. Acércate al micrófono y prueba otra vez.");
    throw new BadRequestException("No pudimos leer ese audio. Prueba otra vez o escríbelo.");
  }

  /**
   * Los nombres propios que esta persona puede llegar a decir: su equipo, las
   * etapas, las etiquetas y los clientes con los que habló hace poco. Solo los
   * que ve en Driony: el dictado no puede «oír» a un cliente fuera de su alcance.
   */
  private async keywords(viewer: CopilotViewer): Promise<string[]> {
    const [users, stages, tags, contacts] = await Promise.all([
      this.prisma.user.findMany({ where: { isActive: true }, select: { name: true }, take: 40 }),
      this.prisma.pipelineStage.findMany({ select: { name: true }, orderBy: { order: "asc" }, take: 40 }),
      this.prisma.tag.findMany({ select: { name: true }, orderBy: { name: "asc" }, take: 40 }),
      this.prisma.contact.findMany({
        where: { AND: [...(viewer.contactWhere ? [viewer.contactWhere] : []), { name: { not: null } }] },
        orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
        select: { name: true },
        take: 40,
      }),
    ]);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const row of [...users, ...stages, ...tags, ...contacts]) {
      const name = (row.name ?? "").replace(/\s+/g, " ").trim();
      // Un teléfono o un nombre de una letra no ayudan a oír mejor.
      if (name.length < 3 || name.length > 60 || !/\p{L}{2}/u.test(name) || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      out.push(name);
    }
    return out.slice(0, 120);
  }

  // ── Que responda con voz ────────────────────────────────────

  /**
   * Dice un texto corto en voz alta. Si lo que dijo no coincide con el texto
   * (una cifra cambiada, una frase de más), se repite una vez y, si insiste,
   * se rinde: el navegador lo dirá con la voz del aparato, que lee tal cual.
   */
  async speak(text: string, userId: string): Promise<CopilotSpeech> {
    const creds = await this.settings.resolveFor("openai");
    const req = this.request(creds, text, userId);
    if (!req) throw new ServiceUnavailableException(NO_VOICE);
    const model = req.model;
    for (let attempt = 1; attempt <= 2; attempt++) {
      let spoken: SpokenAudio;
      try {
        spoken = await this.synth(req);
      } catch (e) {
        this.logger.warn(`La voz falló: ${(e as Error).message}`);
        throw new ServiceUnavailableException(NO_VOICE);
      }
      // Cada intento se pagó, saliera bien o no.
      this.usage.record({
        feature: "admin_copilot",
        model,
        inputTokens: voiceCostTokens(spoken.usage),
        outputTokens: 0,
        conversationId: null,
        billingMode: creds.billingMode,
      });
      if (spoken.pcm.length && sameSpeech(text, spoken.transcript)) {
        return { audio: wavOf(spoken.pcm, VOICE_RATE).toString("base64"), mime: "audio/wav" };
      }
      this.logger.warn(`La voz no dijo lo que tenía que decir (intento ${attempt})`);
    }
    throw new ServiceUnavailableException(NO_VOICE);
  }

  /** Lo que se le pide a la voz, o null si esta cuenta no la tiene. */
  private request(creds: { apiKey?: string | null; baseUrl?: string | null }, text: string, userId: string): SpeechRequest | null {
    // Una API compatible (Groq, etc.) no tiene esta voz.
    if (!creds.apiKey || creds.baseUrl) return null;
    return {
      apiKey: creds.apiKey,
      model: env("AI_VOICE_MODEL") ?? "gpt-realtime-2.1-mini",
      voice: env("AI_VOICE") ?? "marin",
      text,
      timeoutMs: VOICE_TIMEOUT_MS,
      safetyId: createHash("sha256").update(`driony:${userId}`).digest("hex").slice(0, 32),
      // Su línea se queda abierta para la siguiente respuesta de la conversación.
      keep: userId,
    };
  }

  /** Abre la línea de voz de esta persona sin esperar a tener qué decir. Si no se puede, conectará al pedirla. */
  private async warm(userId: string): Promise<void> {
    try {
      const req = this.request(await this.settings.resolveFor("openai"), "", userId);
      if (req) this.prepare(req);
    } catch {
      /* la voz conectará cuando haya que decir algo */
    }
  }
}
