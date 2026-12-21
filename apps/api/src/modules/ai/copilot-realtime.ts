import { WebSocket } from "ws";

/**
 * Decir un texto en voz alta con la API Realtime de OpenAI.
 *
 * Por qué así: OpenAI apaga el 6-01-2027 su «texto a voz» de siempre
 * (/v1/audio/speech: tts-1, gpt-4o-mini-tts) y el relevo que da solo habla por
 * una sesión Realtime. Aquí se abre una, se le pide que lea el texto tal cual,
 * se junta el audio y se cierra. Devuelve también lo que dijo (su
 * transcripción), porque quien llama comprueba que coincida con el texto.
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
}

const INSTRUCTIONS =
  "Lee en voz alta exactamente el siguiente texto, palabra por palabra y en su mismo idioma, sin añadir, quitar ni cambiar nada. Si está en español, con acento latinoamericano neutro. Tono natural y cercano, a ritmo ágil.";

export function realtimeSpeech(req: SpeechRequest): Promise<SpokenAudio> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(req.model)}`, {
      headers: { Authorization: `Bearer ${req.apiKey}`, ...(req.safetyId ? { "OpenAI-Safety-Identifier": req.safetyId } : {}) },
    });
    const chunks: Buffer[] = [];
    let transcript = "";
    let settled = false;
    const finish = (err: Error | null, out?: SpokenAudio) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* ya estaba cerrada */
      }
      if (err) reject(err);
      else resolve(out!);
    };
    const timer = setTimeout(() => finish(new Error("La voz tardó demasiado")), req.timeoutMs);

    ws.on("error", (e) => finish(new Error(`Voz: ${e.message}`)));
    ws.on("close", () => finish(new Error("La voz se cortó antes de terminar")));
    ws.on("message", (raw) => {
      let ev: any;
      try {
        ev = JSON.parse(raw.toString());
      } catch {
        return;
      }
      switch (ev.type) {
        case "session.created":
          ws.send(
            JSON.stringify({
              type: "session.update",
              session: {
                type: "realtime",
                output_modalities: ["audio"],
                audio: { output: { format: { type: "audio/pcm", rate: VOICE_RATE }, voice: req.voice } },
              },
            }),
          );
          // Sin contexto: solo esta lectura.
          ws.send(
            JSON.stringify({
              type: "response.create",
              response: { input: [], output_modalities: ["audio"], instructions: `${INSTRUCTIONS}\n\n${req.text}` },
            }),
          );
          break;
        case "response.output_audio.delta":
          if (typeof ev.delta === "string") chunks.push(Buffer.from(ev.delta, "base64"));
          break;
        case "response.output_audio_transcript.done":
          transcript = String(ev.transcript ?? "");
          break;
        case "response.done": {
          const r = ev.response ?? {};
          if (r.status && r.status !== "completed") return finish(new Error(`La voz no terminó (${r.status})`));
          const u = r.usage ?? {};
          const audioOut = Number(u.output_token_details?.audio_tokens ?? 0);
          finish(null, {
            pcm: Buffer.concat(chunks),
            transcript,
            usage: {
              textIn: Number(u.input_tokens ?? 0),
              textOut: Math.max(0, Number(u.output_tokens ?? 0) - audioOut),
              audioOut,
            },
          });
          break;
        }
        case "error":
          finish(new Error(`Voz: ${ev.error?.message ?? "error"}`));
          break;
      }
    });
  });
}
