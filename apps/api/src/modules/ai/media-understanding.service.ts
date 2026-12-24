import { Inject, Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { env } from "../../common/utils/env";
import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  STORAGE_PROVIDER,
  parseStorageRef,
  type ReadFile,
  type StorageProvider,
} from "../../infra/storage/storage.provider";
import { AI_TIMEOUT_AUDIO_MS, AI_TIMEOUT_CHAT_MS, aiFetch } from "./ai-http";
import { AiSettingsService } from "./ai-settings.service";
import { outputLimit } from "./providers/openai-llm.provider";
import { AI_INCLUDED_MODEL, TRANSCRIBE_TOKENS_PER_SECOND, successorOfModel } from "@crm/shared";
import { AiUsageService } from "./ai-usage.service";
import { sameSaying } from "./dictation-check";

/** Tipos de mensaje que la IA puede «leer» además del texto. */
const MEDIA_TYPES = ["AUDIO", "IMAGE", "STICKER"] as const;
const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 25_000;
/** Lo que queda de un audio en el que no se oye a nadie hablar. */
const SILENT = "(audio sin voz reconocible)";

const LABEL: Record<string, string> = {
  AUDIO: "audio transcrito",
  IMAGE: "imagen",
  STICKER: "sticker",
  VIDEO: "video",
  DOCUMENT: "documento",
  LOCATION: "ubicación",
};

// Respuestas típicas de un modelo que no recibió la imagen (texto en vez de descripción).
const VISION_REFUSAL = /no puedo ayudar con es[ao]|no puedo (ver|procesar|analizar|acceder a|visualizar)|no tengo (la )?capacidad de ver|can('|’)?t (see|view|process|analyze)|cannot (see|view|process|analyze)|unable to (see|view|process)|proporciona una descripci/i;

const IMAGE_PROMPT =
  "Un cliente envió esta imagen por WhatsApp a un negocio. Describe en español, en una o dos frases, qué muestra. " +
  "Si tiene texto legible (comprobante de pago, pedido, dirección, captura de pantalla), transcribe los datos importantes: importes, nombres, números, fechas. Sin preámbulos.";
const STICKER_PROMPT =
  "Es un sticker de WhatsApp que envió un cliente. Di en español, en pocas palabras, qué expresa (una emoción, un gesto, un mensaje). Sin preámbulos.";

/**
 * Lo que la IA entiende de audios, imágenes y stickers. Hasta ahora el modelo
 * solo veía «[audio]» o «[image]» y no podía responder. Ahora, al llegar uno:
 *
 *  - un audio se transcribe (OpenAI, con la clave de la empresa);
 *  - una imagen o un sticker se describen con el modelo con visión del
 *    proveedor activo (OpenAI o Anthropic);
 *
 * y el resultado se guarda en `Message.transcript`: lo ve el equipo en la
 * bandeja y lo lee el agente como parte del historial. Cada llamada se
 * registra en el consumo de IA (función «media»).
 */
@Injectable()
export class MediaUnderstandingService {
  private readonly logger = new Logger("Medios");

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: AiSettingsService,
    private readonly usage: AiUsageService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    private readonly events: EventEmitter2,
  ) {}

  /** El texto que representa a un mensaje para la IA: lo escrito, o lo entendido del medio. */
  static textOf(m: { type: string; content: string | null; transcript?: string | null }): string {
    const label = LABEL[m.type] ?? m.type.toLowerCase();
    if (m.transcript) {
      return m.content ? `[${label}: ${m.transcript}] ${m.content}` : `[${label}: ${m.transcript}]`;
    }
    if (m.content) return m.content;
    return m.type === "TEXT" ? "" : `[${label}]`;
  }

  /**
   * Un mensaje tal como lo lee la IA en el historial: además de lo escrito, lo
   * que explica Driony (el contacto que compartió, su pedido, lo que WhatsApp no
   * entregó). Aparte de `textOf` a propósito: esta nota no es algo que dijo el
   * cliente, y las palabras clave y los flujos no deben reaccionar a ella.
   */
  static historyTextOf(m: { type: string; content: string | null; transcript?: string | null; note?: string | null }): string {
    if (m.note) return m.content || m.transcript ? `${MediaUnderstandingService.textOf(m)}\n(${m.note})` : m.note;
    return MediaUnderstandingService.textOf(m) || "[mensaje sin contenido: WhatsApp no lo compartió]";
  }

  /**
   * El último entrante con un medio aún sin entender: lo transcribe o lo
   * describe y lo guarda. Se llama antes de que la IA responda, así la
   * respuesta ya lo tiene en cuenta.
   */
  async enrichLatest(conversationId: string): Promise<void> {
    const m = await this.prisma.message.findFirst({
      where: {
        conversationId,
        direction: "INBOUND",
        type: { in: [...MEDIA_TYPES] },
        transcript: null,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, type: true, mediaUrl: true, orgId: true },
    });
    if (!m) return;

    let result: string | null = null;
    try {
      result = await withTimeout(this.understand(m, conversationId), TIMEOUT_MS);
    } catch (e) {
      // Fallo transitorio (red, cuota): se vuelve a intentar con el siguiente mensaje.
      this.logger.warn(`No se pudo entender el ${m.type} ${m.id}: ${(e as Error).message}`);
      return;
    }
    if (result === null) return;
    // Un modelo (o una clave de un proveedor intermedio) que no ve imágenes contesta
    // «no puedo ver la imagen»: eso no es una descripción y confundiría al agente.
    if (result && m.type !== "AUDIO" && VISION_REFUSAL.test(result)) {
      this.logger.warn(`El modelo de visión no vio el ${m.type} ${m.id} («${result.slice(0, 60)}»): revisa el proveedor o el modelo de IA`);
      result = "";
    }
    // "" = no se puede (sin clave, formato no admitido): se guarda para no reintentar.
    await this.prisma.message.update({ where: { id: m.id }, data: { transcript: result } });
    if (result) {
      this.logger.log(`${m.type} entendido en ${conversationId}: "${result.slice(0, 80)}"`);
      this.events.emit("inbox.changed", { conversationId, orgId: m.orgId });
    }
  }

  private async understand(
    m: { id: string; type: string; mediaUrl: string | null },
    conversationId: string,
  ): Promise<string | null> {
    const storageId = parseStorageRef(m.mediaUrl);
    if (!storageId) return "";
    const file = await this.storage.read(storageId);
    if (!file) {
      this.logger.warn(
        `El medio ${m.id} no está en el almacén (${storageId}): se perdió al redesplegar sin volumen para MEDIA_DIR, o nunca se descargó`,
      );
      return "";
    }
    if (file.size > MAX_BYTES) return "";
    if (m.type === "AUDIO") return this.transcribe(file, conversationId);
    // Un sticker cuesta lo mismo que una foto y no aporta nada a la venta: el
    // agente lo ve como «[sticker]» y sigue. Se puede volver a activar con AI_DESCRIBE_STICKERS=on.
    if (m.type === "STICKER" && env("AI_DESCRIBE_STICKERS") !== "on") return "";
    return this.describe(file, m.type === "STICKER", conversationId);
  }

  /** Transcribe un audio cualquiera (grabación de una llamada). Null si falla. */
  async transcribeAudio(file: ReadFile, conversationId: string): Promise<string | null> {
    const text = await this.transcribe(file, conversationId);
    return text || null;
  }

  /**
   * El audio que graba o sube quien arma un agente («cuéntame tu negocio»).
   * Cuenta como «Asistente de redacción», igual que lo que redacta el
   * asistente. Devuelve el texto, o por qué no se pudo.
   */
  async transcribeForAssistant(file: ReadFile): Promise<{ text: string } | { error: "no_ai" | "rejected" | "silent" }> {
    if (!(await this.settings.resolveFor("openai")).apiKey) return { error: "no_ai" };
    // Un fallo pasajero del proveedor (red, saturación) sale como excepción.
    const text = await this.transcribe(file, null, {
      feature: "prompt_assistant",
      // Ayuda a acertar con nombres, precios y horarios.
      prompt: "Un dueño de negocio explica cómo debe atender su asistente de WhatsApp: qué vende, a quién, precios, horarios, envíos y formas de pago.",
    });
    if (!text) return { error: "rejected" };
    if (text === SILENT) return { error: "silent" };
    return { text };
  }

  /**
   * Lo que alguien del equipo le pide HABLANDO al copiloto de la cabecera.
   * Cuenta como «Copiloto». Las palabras clave son los nombres propios de la
   * cuenta (compañeros, etapas, etiquetas, clientes recientes): ahí es donde un
   * dictado falla, y un nombre mal oído cambia a quién se le aplica el pedido.
   *
   * El audio se pasa a texto dos veces a la vez, tal cual y con esos nombres,
   * y manda la primera: si tal cual no se oye nada, no se oyó nada; y lo de la
   * segunda solo vale si dice lo mismo (ver `sameSaying`). Con un audio poco
   * claro, los nombres hacían que el modelo «oyera» pedidos que nadie dijo. Por
   * lo mismo no lleva pista de contexto: con una, los armaba enteros.
   */
  async transcribeForCopilot(
    file: ReadFile,
    keywords: string[],
  ): Promise<{ text: string } | { error: "no_ai" | "rejected" | "silent" }> {
    const creds = await this.settings.resolveFor("openai");
    if (!creds.apiKey) return { error: "no_ai" };
    const names = keywords.length > 0 && this.transcriber(creds).hints;
    const [plain, named] = await Promise.all([
      this.transcribe(file, null, { feature: "admin_copilot" }),
      // Si esta falla, queda la otra: es la que decide.
      names ? this.transcribe(file, null, { feature: "admin_copilot", keywords }).catch(() => null) : null,
    ]);
    if (!plain) return { error: "rejected" };
    if (plain === SILENT) return { error: "silent" };
    return { text: named && named !== SILENT && sameSaying(plain, named) ? named : plain };
  }

  /**
   * Con qué modelo se pasa un audio a texto, y si acepta palabras clave. Una API
   * compatible (Groq, etc.) suele exponer whisper. En OpenAI, gpt-transcribe:
   * whisper-1 y los gpt-4o-*-transcribe se apagan el 26-02-2027 y este es su relevo
   * para archivos (mismo punto de entrada; se cobra por minuto y no reporta tokens).
   */
  private transcriber(creds: { baseUrl?: string | null }): { model: string; hints: boolean } {
    const model = env("AI_TRANSCRIBE_MODEL") ?? (creds.baseUrl ? "whisper-1" : "gpt-transcribe");
    return { model, hints: /^gpt-transcribe/i.test(model) };
  }

  // ── Audio → texto (OpenAI) ──────────────────────────────────
  private async transcribe(
    file: ReadFile,
    conversationId: string | null,
    opts: { feature?: "media" | "prompt_assistant" | "admin_copilot"; prompt?: string; keywords?: string[] } = {},
  ): Promise<string | null> {
    const creds = await this.settings.resolveFor("openai");
    if (!creds.apiKey) {
      this.logger.log("Sin clave de OpenAI: los audios no se transcriben");
      return "";
    }
    const base = (creds.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    const { model, hints } = this.transcriber(creds);
    const mime = mimeOf(file.mimeType);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(file.buffer)], { type: mime }), fileNameFor(mime));
    form.append("model", model);
    form.append("response_format", "json");
    if (opts.prompt) form.append("prompt", opts.prompt);
    // Solo gpt-transcribe acepta palabras clave; una con salto de línea tumba la petición entera.
    if (hints) {
      for (const k of opts.keywords ?? []) {
        const word = k.replace(/[`\r\n]+/g, " ").trim();
        if (word) form.append("keywords[]", word.slice(0, 80));
      }
    }

    const res = await aiFetch(
      `${base}/audio/transcriptions`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${creds.apiKey}` },
        body: form,
      },
      AI_TIMEOUT_AUDIO_MS,
    );
    if (!res.ok) return this.fail("transcripción", res);
    const data = (await res.json()) as {
      text?: string;
      usage?: { input_tokens?: number; output_tokens?: number; seconds?: number };
    };
    this.usage.record({
      feature: opts.feature ?? "media",
      model,
      // Por duración: gpt-transcribe, lo mismo que reportaba el modelo anterior; whisper, lo de siempre.
      inputTokens: data.usage?.input_tokens ?? Math.round((data.usage?.seconds ?? 0) * (hints ? TRANSCRIBE_TOKENS_PER_SECOND : 50)),
      outputTokens: data.usage?.output_tokens ?? 0,
      conversationId,
      billingMode: creds.billingMode,
    });
    const text = (data.text ?? "").trim();
    return text || SILENT;
  }

  // ── Imagen o sticker → descripción (proveedor activo) ───────
  private async describe(file: ReadFile, sticker: boolean, conversationId: string): Promise<string | null> {
    const mime = mimeOf(file.mimeType);
    if (!/^image\/(jpeg|png|gif|webp)$/.test(mime)) return "";
    const active = await this.settings.resolve();
    const prompt = sticker ? STICKER_PROMPT : IMAGE_PROMPT;
    const b64 = file.buffer.toString("base64");

    if (active.provider === "openai" && active.apiKey) {
      const base = (active.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
      // Con gpt-4o-mini cada imagen costaba ~2.800 tokens aunque fuera en
      // «low» (multiplicaba los tokens de imagen por 33); desde los 4.1 se
      // cobra por parches y una foto en «low» son unos cientos. La visión va
      // con el modelo de la empresa si es de una familia vigente (gpt-5 en
      // adelante, sin fecha de retiro) y, si no, con el de la IA incluida.
      const model = env("AI_VISION_MODEL") ?? visionModel(active.model);
      const res = await aiFetch(
        `${base}/chat/completions`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${active.apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            ...outputLimit(model, 200, "low"),
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: prompt },
                  { type: "image_url", image_url: { url: `data:${mime};base64,${b64}`, detail: "low" } },
                ],
              },
            ],
          }),
        },
        AI_TIMEOUT_CHAT_MS,
      );
      if (!res.ok) return this.fail("visión", res);
      const data = (await res.json()) as {
        id?: string;
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      this.usage.record({
        feature: "media",
        model,
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
        conversationId,
        billingMode: active.billingMode,
        requestId: data.id ?? null,
      });
      return (data.choices?.[0]?.message?.content ?? "").trim();
    }

    if (active.provider === "anthropic" && active.apiKey) {
      const model = env("AI_VISION_MODEL") ?? (/^claude/.test(active.model) ? active.model : "claude-haiku-4-5");
      const res = await aiFetch(
        "https://api.anthropic.com/v1/messages",
        {
          method: "POST",
          headers: {
            "x-api-key": active.apiKey,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            max_tokens: 200,
            messages: [
              {
                role: "user",
                content: [
                  { type: "image", source: { type: "base64", media_type: mime, data: b64 } },
                  { type: "text", text: prompt },
                ],
              },
            ],
          }),
        },
        AI_TIMEOUT_CHAT_MS,
      );
      if (!res.ok) return this.fail("visión", res);
      const data = (await res.json()) as {
        id?: string;
        content?: { type: string; text?: string }[];
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      this.usage.record({
        feature: "media",
        model,
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
        conversationId,
        billingMode: active.billingMode,
        requestId: data.id ?? null,
      });
      return (data.content ?? [])
        .map((c) => c.text ?? "")
        .join("")
        .trim();
    }

    this.logger.log("Sin proveedor de IA con visión: las imágenes no se describen");
    return "";
  }

  /** Un rechazo del proveedor (formato, tamaño) no se reintenta; un fallo suyo, sí. */
  private async fail(what: string, res: Response): Promise<string | null> {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    const permanent = res.status >= 400 && res.status < 500 && res.status !== 429;
    this.logger.warn(`${what} ${res.status}: ${detail}`);
    if (permanent) return "";
    throw new Error(`${what} ${res.status}`);
  }
}

/**
 * Con qué modelo de OpenAI se describe una foto: el de la empresa si es de
 * una familia vigente que cobra las imágenes por parches (gpt-5 en adelante y
 * sin relevo anunciado); si no (uno antiguo, uno retirado, uno de otro
 * proveedor), el de la IA incluida.
 */
export function visionModel(active: string): string {
  return /^gpt-([5-9]|\d{2,})/i.test(active) && !successorOfModel(active) ? active : AI_INCLUDED_MODEL;
}

function mimeOf(raw: string): string {
  return (raw.split(";")[0] ?? "").trim().toLowerCase() || "application/octet-stream";
}

function fileNameFor(mime: string): string {
  const ext: Record<string, string> = {
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/amr": "amr",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/webm": "webm",
    "audio/x-m4a": "m4a",
    "audio/mp3": "mp3",
    "audio/flac": "flac",
    // Una nota de voz exportada de WhatsApp («.opus») es Ogg por dentro.
    "audio/opus": "ogg",
    "video/mp4": "mp4",
    "video/webm": "webm",
  };
  return `audio.${ext[mime] ?? "ogg"}`;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`tiempo agotado (${ms} ms)`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}
