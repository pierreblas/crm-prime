import { WebSocket } from "ws";

/**
 * Decir un texto en voz alta con la API Realtime de OpenAI.
 *
 * Por qué así: OpenAI apaga el 6-01-2027 su «texto a voz» de siempre
 * (/v1/audio/speech: tts-1, gpt-4o-mini-tts) y el relevo que da solo habla por
 * una sesión Realtime. Se abre una, se le pide que lea el texto tal cual y se
 * junta el audio. Devuelve también lo que dijo (su transcripción), porque quien
 * llama comprueba que coincida con el texto.
 *
 * Abrir la sesión es lo que más tarda (segundo y medio, medido el 23-12-2026:
 * la mitad de lo que tardaba una respuesta). Por eso, en una conversación de
 * voz, la sesión de cada persona se deja abierta entre respuesta y respuesta
 * (`VoiceLines`): se abre mientras se pasa a texto lo que dijo y, cuando llega
 * qué decir, ya solo falta decirlo.
 */
export const VOICE_RATE = 24_000;

export interface SpokenAudio {
  /** PCM de 16 bits, mono, a VOICE_RATE. */
  pcm: Buffer;
  /** Lo que dijo, según el propio modelo. */
  transcript: string;
  usage: { textIn: number; textOut: number; audioOut: number };
}

export interface SpeechRequest {
  apiKey: string;
  model: string;
  voice: string;
  text: string;
  timeoutMs: number;
  /** Para que OpenAI pueda atribuir un abuso a una persona y no a toda la cuenta. */
  safetyId?: string;
  /** De quién es la línea que se deja abierta para lo siguiente que haya que decir. Sin esto, se conecta y se cierra. */
  keep?: string;
}

/** Lo mínimo de un WebSocket que hace falta aquí; las pruebas ponen uno de mentira. */
export interface VoiceSocket {
  on(event: "message", cb: (raw: { toString(): string }) => void): unknown;
  on(event: "error", cb: (e: Error) => void): unknown;
  on(event: "close", cb: () => void): unknown;
  send(data: string): void;
  close(): void;
}
export type VoiceDial = (req: Pick<SpeechRequest, "apiKey" | "model" | "safetyId">) => VoiceSocket;

const openaiDial: VoiceDial = (req) =>
  new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(req.model)}`, {
    headers: { Authorization: `Bearer ${req.apiKey}`, ...(req.safetyId ? { "OpenAI-Safety-Identifier": req.safetyId } : {}) },
  });

const INSTRUCTIONS =
  "Lee en voz alta exactamente el siguiente texto, palabra por palabra y en su mismo idioma, sin añadir, quitar ni cambiar nada. Si está en español, con acento latinoamericano neutro. Tono natural y cercano, a ritmo ágil.";

const SLOW = "La voz tardó demasiado";
const CUT = "La voz se cortó antes de terminar";

type Job = { chunks: Buffer[]; transcript: string; done: (err: Error | null, out?: SpokenAudio) => void };

/**
 * Una sesión abierta: dice un texto tras otro, de uno en uno y en el orden en
 * que se piden. Cada lectura va suelta (`conversation: "none"`): no recuerda la
 * anterior ni la paga otra vez. Al primer fallo se da por muerta.
 */
class VoiceLine {
  dead = false;
  /** Lecturas pedidas que aún no terminaron. */
  waiting = 0;
  onDead: (() => void) | null = null;
  private readonly ws: VoiceSocket;
  private readonly ready: Promise<void>;
  private refuse: (err: Error) => void = () => undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private job: Job | null = null;

  constructor(req: Pick<SpeechRequest, "apiKey" | "model" | "voice" | "safetyId">, dial: VoiceDial) {
    this.ws = dial(req);
    this.ready = new Promise<void>((resolve, reject) => {
      this.refuse = reject;
      this.ws.on("message", (raw) => this.hear(raw, req.voice, resolve));
    });
    // Si muere antes de que nadie le pida nada, no es un error sin atender.
    this.ready.catch(() => undefined);
    this.ws.on("error", (e) => this.die(new Error(`Voz: ${e.message}`)));
    this.ws.on("close", () => this.die(new Error(CUT)));
  }

  say(text: string, timeoutMs: number): Promise<SpokenAudio> {
    this.waiting++;
    const run = this.tail.then(() => this.read(text, timeoutMs));
    this.tail = run.catch(() => undefined);
    return run.finally(() => {
      this.waiting--;
    });
  }

  close(): void {
    this.die(new Error(CUT));
  }

  private read(text: string, timeoutMs: number): Promise<SpokenAudio> {
    return new Promise((resolve, reject) => {
      if (this.dead) return reject(new Error(CUT));
      // El plazo cuenta desde que le toca: incluye lo que falte para que la sesión abra.
      const timer = setTimeout(() => this.die(new Error(SLOW)), timeoutMs);
      const job: Job = {
        chunks: [],
        transcript: "",
        done: (err, out) => {
          clearTimeout(timer);
          if (this.job === job) this.job = null;
          if (err) reject(err);
          else resolve(out!);
        },
      };
      this.job = job;
      void this.ready.then(
        () => {
          if (this.dead || this.job !== job) return;
          // Sin contexto: solo esta lectura.
          this.ws.send(
            JSON.stringify({
              type: "response.create",
              response: { conversation: "none", input: [], output_modalities: ["audio"], instructions: `${INSTRUCTIONS}\n\n${text}` },
            }),
          );
        },
        () => undefined,
      );
    });
  }

  private hear(raw: { toString(): string }, voice: string, opened: () => void): void {
    let ev: any;
    try {
      ev = JSON.parse(raw.toString());
    } catch {
      return;
    }
    switch (ev.type) {
      case "session.created":
        this.ws.send(
          JSON.stringify({
            type: "session.update",
            session: {
              type: "realtime",
              output_modalities: ["audio"],
              // Aquí nadie le habla: solo lee.
              audio: { input: { turn_detection: null }, output: { format: { type: "audio/pcm", rate: VOICE_RATE }, voice } },
            },
          }),
        );
        opened();
        break;
      case "response.output_audio.delta":
        if (this.job && typeof ev.delta === "string") this.job.chunks.push(Buffer.from(ev.delta, "base64"));
        break;
      case "response.output_audio_transcript.done":
        if (this.job) this.job.transcript = String(ev.transcript ?? "");
        break;
      case "response.done": {
        const job = this.job;
        if (!job) break;
        const r = ev.response ?? {};
        if (r.status && r.status !== "completed") return this.die(new Error(`La voz no terminó (${r.status})`));
        const u = r.usage ?? {};
        const audioOut = Number(u.output_token_details?.audio_tokens ?? 0);
        job.done(null, {
          pcm: Buffer.concat(job.chunks),
          transcript: job.transcript,
          usage: {
            textIn: Number(u.input_tokens ?? 0),
            textOut: Math.max(0, Number(u.output_tokens ?? 0) - audioOut),
            audioOut,
          },
        });
        break;
      }
      case "error":
        this.die(new Error(`Voz: ${ev.error?.message ?? "error"}`));
        break;
    }
  }

  private die(err: Error): void {
    if (this.dead) return;
    this.dead = true;
    this.refuse(err);
    this.job?.done(err);
    try {
      this.ws.close();
    } catch {
      /* ya estaba cerrada */
    }
    this.onDead?.();
  }
}

/** Conectar, decir un texto y cerrar. */
export async function realtimeSpeech(req: SpeechRequest, dial: VoiceDial = openaiDial): Promise<SpokenAudio> {
  const line = new VoiceLine(req, dial);
  try {
    return await line.say(req.text, req.timeoutMs);
  } finally {
    line.close();
  }
}

/** Sin usarse este rato, la línea se cierra: una conversación de voz no deja pasar tanto entre respuestas. */
const IDLE_MS = 60_000;
/** OpenAI corta una sesión a la hora; se renueva mucho antes, en un momento en que no está diciendo nada. */
const MAX_AGE_MS = 20 * 60_000;
/** Líneas abiertas a la vez en este servidor. Quien llegue con todas ocupadas conecta y cierra, como siempre. */
const MAX_LINES = 40;

type Held = { line: VoiceLine; sig: string; since: number; idle: NodeJS.Timeout | null };

/**
 * Las líneas de voz que se dejan abiertas, una por persona. Una línea abierta
 * a la que no se le pide nada no consume tokens (lo que se cobra es lo que se
 * dice), y aun así se cierra sola al minuto de no usarse.
 */
export class VoiceLines {
  private readonly held = new Map<string, Held>();

  constructor(
    private readonly dial: VoiceDial = openaiDial,
    private readonly idleMs = IDLE_MS,
  ) {}

  /** Cuántas hay abiertas ahora. */
  get size(): number {
    return this.held.size;
  }

  /** Abre ya la línea de esta persona, para que lo que haya que decir después no espere a conectar. */
  warm(req: SpeechRequest): void {
    if (req.keep) this.lineOf(req.keep, req);
  }

  /** Dice el texto por la línea abierta de esa persona; si no la hay o se cae, conectando de nuevo. */
  async say(req: SpeechRequest): Promise<SpokenAudio> {
    const line = req.keep ? this.lineOf(req.keep, req) : null;
    if (line) {
      try {
        const out = await line.say(req.text, req.timeoutMs);
        const held = this.held.get(req.keep!);
        if (held?.line === line) this.touch(req.keep!, held);
        return out;
      } catch (e) {
        // Si ya agotó el plazo, no se le hace esperar otro tanto.
        if ((e as Error).message === SLOW) throw e;
      }
    }
    return realtimeSpeech(req, this.dial);
  }

  closeAll(): void {
    for (const [key, held] of [...this.held]) this.drop(key, held);
  }

  private lineOf(key: string, req: SpeechRequest): VoiceLine | null {
    const sig = `${req.model}|${req.voice}|${req.apiKey}`;
    const had = this.held.get(key);
    if (had) {
      const fresh = Date.now() - had.since < MAX_AGE_MS || had.line.waiting > 0;
      if (!had.line.dead && had.sig === sig && fresh) {
        this.touch(key, had);
        return had.line;
      }
      // Muerta, de otra clave o de otra voz, o ya vieja: una nueva.
      this.drop(key, had);
    }
    if (this.held.size >= MAX_LINES) return null;
    const line = new VoiceLine(req, this.dial);
    const held: Held = { line, sig, since: Date.now(), idle: null };
    this.held.set(key, held);
    line.onDead = () => this.drop(key, held);
    this.touch(key, held);
    return line;
  }

  private touch(key: string, held: Held): void {
    if (held.idle) clearTimeout(held.idle);
    held.idle = setTimeout(() => {
      if (held.line.waiting > 0) this.touch(key, held);
      else this.drop(key, held);
    }, this.idleMs);
    // Una línea abierta no impide que el servidor se apague.
    held.idle.unref?.();
  }

  private drop(key: string, held: Held): void {
    if (held.idle) clearTimeout(held.idle);
    held.idle = null;
    if (this.held.get(key) === held) this.held.delete(key);
    held.line.onDead = null;
    held.line.close();
  }
}
