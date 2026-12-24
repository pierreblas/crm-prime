"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { COPILOT_VOICE_MAX_SECONDS } from "@crm/shared";
import { speakCopilot, transcribeCopilotAudio } from "@/lib/bff";
import { speechParts } from "./speech-parts";

/**
 * La voz del Copiloto en el navegador: el micrófono para hablarle y el altavoz
 * para que responda. Hablarle es dictar (el audio se pasa a texto y se pregunta
 * como siempre); lo que dice en voz alta es un resumen corto de lo que ya está
 * escrito. Lo que propone hacer se confirma con el botón, nunca con la voz.
 */

export type MicState =
  | { kind: "idle" }
  | { kind: "asking" }
  | { kind: "recording"; startedAt: number }
  | { kind: "working" }
  // Por qué falló: sin permiso, sin micrófono, grabación vacía, nadie habló, o no se pudo pasar a texto.
  | { kind: "error"; message: string; why: "denied" | "none" | "empty" | "quiet" | "failed" };

function pickMime(): { mime: string; ext: string } | null {
  if (typeof MediaRecorder === "undefined") return null;
  const options: [string, string][] = [
    ["audio/webm;codecs=opus", "webm"],
    ["audio/webm", "webm"],
    ["audio/mp4", "m4a"],
    ["audio/ogg;codecs=opus", "ogg"],
  ];
  for (const [mime, ext] of options) if (MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  return { mime: "", ext: "webm" };
}

type AudioCtor = typeof AudioContext;

function audioCtor(): AudioCtor | null {
  if (typeof window === "undefined") return null;
  return window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext ?? null;
}

/** Cuánto suena un trozo de audio, de 0 a 1, con curva para que la voz baja también se vea. */
function loudness(rms: number): number {
  return Math.min(1, Math.sqrt(Math.max(0, rms - 0.006)) * 2.6);
}

type Meter = { analyser: AnalyserNode; buf: Float32Array<ArrayBuffer> };

/** El volumen crudo de lo que oye el micrófono ahora mismo. */
function rmsOf(m: Meter): number {
  m.analyser.getFloatTimeDomainData(m.buf);
  let sum = 0;
  for (let i = 0; i < m.buf.length; i++) sum += m.buf[i] * m.buf[i];
  return Math.sqrt(sum / m.buf.length);
}

// Saber cuándo la persona terminó de hablar, para enviar sin que toque nada.
/** Cada cuánto se escucha, en ms. */
const EAR_TICK = 50;
/** Por debajo de esto nunca es voz, por silenciosa que esté la sala. */
const SPEECH_MIN = 0.015;
/** Voz seguida que hace falta para darla por empezada (un clic o una tos corta no cuentan). */
const SPEECH_RUN_MS = 150;
/** Silencio, tras haber hablado, que se toma como «ya terminé»: lo justo para no cortar una pausa entre frases. */
const END_SILENCE_MS = 1000;
/** Sin oír nada desde el principio, se deja de escuchar (y no se gasta en pasar silencio a texto). */
const NO_SPEECH_MS = 10000;

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * El micrófono: graba hasta que la persona deja de hablar (lo detecta solo), se
 * pulsa enviar o se llega al máximo; pasa el audio a texto y lo entrega.
 * Cancelar no envía nada. El audio no se guarda. `aloud`: la respuesta se dirá
 * en voz alta, y el servidor va conectando la voz mientras pasa esto a texto.
 */
export function useCopilotMic(onText: (text: string) => void, say: { denied: string; none: string; empty: string; silent: string }, aloud = false) {
  const [state, setState] = useState<MicState>({ kind: "idle" });
  const [elapsed, setElapsed] = useState(0);
  const [supported, setSupported] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  // El medidor de la voz (para la esfera): vive lo que dura la grabación.
  const meterCtx = useRef<AudioContext | null>(null);
  const meter = useRef<Meter | null>(null);
  // Si esta grabación se envía sola al callar (hace falta el medidor).
  const [auto, setAuto] = useState(false);
  // Lo que lleva oído esta grabación: el ruido de fondo, si ya habló y cuándo fue la última voz.
  const ear = useRef<{ floor: number; run: number; heard: boolean; lastVoice: number; startedAt: number } | null>(null);
  const chunks = useRef<Blob[]>([]);
  // Cada grabación tiene su número: cancelar lo cambia, y un dictado que llega tarde ya no se pregunta.
  const job = useRef(0);
  const cancelled = useRef(false);
  const unmounted = useRef(false);
  const deliver = useRef(onText);
  deliver.current = onText;
  const words = useRef(say);
  words.current = say;
  const loud = useRef(aloud);
  loud.current = aloud;

  useEffect(() => setSupported(typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && !!pickMime()), []);

  const release = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    meter.current = null;
    const ctx = meterCtx.current;
    meterCtx.current = null;
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => undefined);
  }, []);

  // Al cerrar el panel o cambiar de pantalla a medio grabar, el micrófono se suelta.
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      cancelled.current = true;
      if (recorder.current?.state === "recording") recorder.current.stop();
      release();
    };
  }, [release]);

  const start = useCallback(async () => {
    const pick = pickMime();
    if (!pick) return;
    setState({ kind: "asking" });
    // Este arranque tiene su número: si se cancela (o se arranca otro) mientras el navegador
    // abre el micrófono, al volver ya no es el suyo y no graba.
    const mine = ++job.current;
    // El medidor se abre aquí, dentro del toque: Safari no deja abrirlo después.
    release();
    const Ctor = audioCtor();
    try {
      meterCtx.current = Ctor ? new Ctor() : null;
    } catch {
      meterCtx.current = null;
    }
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      if (job.current !== mine) return;
      release();
      const denied = (e as DOMException)?.name === "NotAllowedError";
      setState({ kind: "error", why: denied ? "denied" : "none", message: denied ? words.current.denied : words.current.none });
      return;
    }
    if (unmounted.current || job.current !== mine) {
      // Lo que se abrió se suelta; lo demás ya lo soltó quien canceló (o es del arranque nuevo).
      media.getTracks().forEach((t) => t.stop());
      if (unmounted.current) release();
      return;
    }
    stream.current = media;
    const ctx = meterCtx.current;
    if (ctx) {
      try {
        if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        ctx.createMediaStreamSource(media).connect(analyser);
        // A un volumen cero hacia la salida: así todos los navegadores lo miden, y no se oye.
        const mute = ctx.createGain();
        mute.gain.value = 0;
        analyser.connect(mute).connect(ctx.destination);
        meter.current = { analyser, buf: new Float32Array(analyser.fftSize) };
      } catch {
        meter.current = null;
      }
    }
    setAuto(!!meter.current);
    chunks.current = [];
    cancelled.current = false;
    const rec = new MediaRecorder(media, pick.mime ? { mimeType: pick.mime } : undefined);
    recorder.current = rec;
    rec.ondataavailable = (ev) => {
      if (ev.data.size) chunks.current.push(ev.data);
    };
    rec.onstop = () => {
      // Cancelada, ya la soltó quien canceló; y si ya hay otra grabación en marcha, nada de esto es suyo.
      if (job.current !== mine) return;
      release();
      if (cancelled.current || unmounted.current) return;
      const blob = new Blob(chunks.current, { type: rec.mimeType || pick.mime || "audio/webm" });
      if (!blob.size) {
        setState({ kind: "error", why: "empty", message: words.current.empty });
        return;
      }
      setState({ kind: "working" });
      transcribeCopilotAudio(blob, `pedido.${pick.ext}`, loud.current)
        .then((text) => {
          if (unmounted.current || job.current !== mine) return;
          setState({ kind: "idle" });
          deliver.current(text);
        })
        .catch((e: Error) => {
          if (!unmounted.current && job.current === mine) setState({ kind: "error", why: "failed", message: e.message });
        });
    };
    rec.start(500);
    setElapsed(0);
    setState({ kind: "recording", startedAt: Date.now() });
  }, [release]);

  const stop = useCallback(() => {
    if (recorder.current?.state === "recording") recorder.current.stop();
  }, []);

  const cancel = useCallback(() => {
    cancelled.current = true;
    job.current++;
    if (recorder.current?.state === "recording") recorder.current.stop();
    release();
    setState({ kind: "idle" });
  }, [release]);

  const clearError = useCallback(() => setState((s) => (s.kind === "error" ? { kind: "idle" } : s)), []);

  /** Cuánto suena la voz ahora mismo (0 a 1), o null si no hay medidor. */
  const level = useCallback((): number | null => (meter.current ? loudness(rmsOf(meter.current)) : null), []);

  /** Cuánto falta para enviar solo: 0 mientras habla, hasta 1 al cumplirse el silencio; null si aún no habló. */
  const quiet = useCallback((): number | null => {
    const e = ear.current;
    if (!e?.heard) return null;
    // Las pausas entre palabras no cuentan: la cuenta se ve a partir de 300 ms callado.
    return Math.max(0, Math.min(1, (performance.now() - e.lastVoice - 300) / (END_SILENCE_MS - 300)));
  }, []);

  // El oído: tras haber hablado, un silencio largo envía; si nunca se oye nada, deja de escuchar.
  useEffect(() => {
    if (state.kind !== "recording") return;
    const e = { floor: 0.008, run: 0, heard: false, lastVoice: 0, startedAt: performance.now() };
    ear.current = e;
    const id = window.setInterval(() => {
      const m = meter.current;
      if (!m || recorder.current?.state !== "recording") return;
      const rms = rmsOf(m);
      const now = performance.now();
      // Voz es lo que sobresale del ruido de la sala; ya hablando, cuesta menos seguir
      // contando como voz (el final de las palabras suena bajo).
      const line = Math.max(SPEECH_MIN, e.floor * 2.5);
      const voiced = rms > (e.heard && now - e.lastVoice < 400 ? line * 0.6 : line);
      if (voiced) {
        e.run += EAR_TICK;
        // Un ruido constante (un ventilador) acaba contando como fondo, no como voz.
        e.floor += (rms - e.floor) * 0.002;
        if (e.run >= SPEECH_RUN_MS) e.heard = true;
        if (e.heard) e.lastVoice = now;
      } else {
        e.run = 0;
        e.floor += (rms - e.floor) * 0.05;
      }
      if (e.heard && now - e.lastVoice >= END_SILENCE_MS) {
        recorder.current.stop();
      } else if (!e.heard && now - e.startedAt >= NO_SPEECH_MS) {
        cancelled.current = true;
        job.current++;
        recorder.current.stop();
        release();
        setState({ kind: "error", why: "quiet", message: words.current.silent });
      }
    }, EAR_TICK);
    return () => {
      window.clearInterval(id);
      ear.current = null;
    };
  }, [state, release]);

  // El reloj, y el corte al llegar al máximo: se envía lo dicho hasta ahí.
  useEffect(() => {
    if (state.kind !== "recording") return;
    const id = window.setInterval(() => {
      const s = (Date.now() - state.startedAt) / 1000;
      setElapsed(s);
      if (s >= COPILOT_VOICE_MAX_SECONDS && recorder.current?.state === "recording") recorder.current.stop();
    }, 250);
    return () => window.clearInterval(id);
  }, [state]);

  return { state, elapsed, supported, auto, start, stop, cancel, clearError, level, quiet };
}

/** Un WAV vacío: sonarlo dentro de un toque deja al navegador reproducir después la respuesta (iOS lo exige). */
const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

/** ¿En qué idioma está el texto? Para elegir la voz del aparato cuando hace falta. */
function langOf(text: string): "es" | "en" {
  const es = (text.match(/\b(el|la|los|las|que|de|para|con|una?|tu|tus)\b/gi) ?? []).length;
  const en = (text.match(/\b(the|and|you|your|for|with|to|of|is)\b/gi) ?? []).length;
  return en > es ? "en" : "es";
}

/** Valores de volumen por segundo de la respuesta hablada. */
const ENV_RATE = 50;

/**
 * Cómo sube y baja la voz de la respuesta, de antemano: se lee del audio (no
 * se toca lo que suena) y la esfera lo sigue con el tiempo de reproducción.
 */
async function envelopeOf(bytes: Uint8Array): Promise<Float32Array | null> {
  try {
    const Off = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (!Off) return null;
    const decoded = await new Off(1, 1, 16000).decodeAudioData(bytes.slice().buffer);
    const data = decoded.getChannelData(0);
    const step = Math.max(1, Math.round(decoded.sampleRate / ENV_RATE));
    const out = new Float32Array(Math.ceil(data.length / step));
    for (let k = 0; k < out.length; k++) {
      const from = k * step;
      const to = Math.min(data.length, from + step);
      let sum = 0;
      for (let j = from; j < to; j++) sum += data[j] * data[j];
      out[k] = Math.sqrt(sum / Math.max(1, to - from));
    }
    // A la escala de esta voz: lo más fuerte (sin contar picos sueltos) llega a 1.
    const heard = Array.from(out).filter((v) => v > 0.003).sort((a, b) => a - b);
    const top = heard[Math.floor(heard.length * 0.95)] ?? 0;
    if (top > 0) for (let k = 0; k < out.length; k++) out[k] = Math.min(1, Math.sqrt(out[k] / top));
    return out;
  } catch {
    return null;
  }
}

/**
 * Lo que se espera para pedir la segunda parte de una respuesta: así la primera
 * llega antes al servidor, que las dice en el orden en que le llegan. Sobra
 * tiempo: la segunda no hace falta hasta que la primera termina de sonar.
 */
const PART_STAGGER_MS = 200;

/** Un vaivén como de sílabas, para cuando no se puede leer la voz (la del aparato). */
function syllables(t: number): number {
  return Math.max(0, Math.min(1, 0.5 + 0.28 * Math.sin(t * 11.3) + 0.18 * Math.sin(t * 4.1 + 1.3) + 0.1 * Math.sin(t * 23.7)));
}

/**
 * Lo que está sonando, para la esfera y los subtítulos. `from` y `span` dicen
 * qué trozo de la respuesta es (de 0 a 1): la respuesta puede sonar en dos partes.
 */
type Sounding =
  | { kind: "audio"; envelope: Float32Array | null; from: number; span: number }
  | { kind: "device"; startedAt: number; chars: number; at: number; from: number; span: number };

/**
 * El altavoz: dice un texto corto con la voz natural del servidor y, si no la
 * hay (sin clave de OpenAI, un fallo, o dijo otra cosa), con la voz del aparato,
 * que lee tal cual. Una respuesta nueva o `stop` callan la anterior.
 *
 * Para que empiece antes, una respuesta de varias frases se pide en dos partes
 * a la vez: la primera frase suena en cuanto llega y el resto, a continuación.
 */
export function useCopilotSpeaker() {
  // «loading» mientras llega la voz del servidor; «playing» mientras suena (también entre parte y parte).
  const [talk, setTalk] = useState<"off" | "loading" | "playing">("off");
  const audio = useRef<HTMLAudioElement | null>(null);
  const turn = useRef(0);
  const url = useRef<string | null>(null);
  const playing = useRef<Sounding | null>(null);

  const element = useCallback(() => {
    if (!audio.current) audio.current = new Audio();
    return audio.current;
  }, []);

  const stop = useCallback(() => {
    turn.current++;
    // Lo que el reproductor avise a partir de aquí ya no es de ninguna respuesta.
    if (audio.current) audio.current.onended = audio.current.onerror = null;
    audio.current?.pause();
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    playing.current = null;
    setTalk("off");
  }, []);

  useEffect(() => stop, [stop]);

  /** Dentro del toque en el micrófono: deja listo el altavoz para después. */
  const unlock = useCallback(() => {
    const el = element();
    if (!el.paused) return;
    el.onended = el.onerror = null;
    el.src = SILENCE;
    void el.play().catch(() => undefined);
  }, [element]);

  /** Con la voz del aparato. `from`: desde qué punto de la respuesta (0 a 1), si ya sonó una parte. */
  const device = useCallback((text: string, mine: number, from = 0) => {
    const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
      playing.current = null;
      setTalk("off");
      return;
    }
    const lang = langOf(text);
    const voices = synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang));
    // Las naturales primero; en español, antes las de América.
    const score = (v: SpeechSynthesisVoice) =>
      (/natural|neural|online/i.test(v.name) ? 4 : 0) + (/google|siri|paulina|m[oó]nica|samantha/i.test(v.name) ? 2 : 0) + (lang === "es" && /-(mx|us|419|co|pe|ar|cl)/i.test(v.lang) ? 1 : 0);
    const u = new SpeechSynthesisUtterance(text);
    const best = [...voices].sort((a, b) => score(b) - score(a))[0];
    if (best) u.voice = best;
    u.lang = best?.lang ?? (lang === "es" ? "es-MX" : "en-US");
    const done = () => {
      if (turn.current !== mine) return;
      playing.current = null;
      setTalk("off");
    };
    u.onend = u.onerror = done;
    u.onstart = () => {
      if (turn.current === mine && playing.current?.kind === "device") playing.current.startedAt = performance.now();
    };
    u.onboundary = (e) => {
      if (turn.current === mine && playing.current?.kind === "device") playing.current.at = e.charIndex;
    };
    synth.cancel();
    playing.current = { kind: "device", startedAt: performance.now(), chars: text.length, at: 0, from, span: 1 - from };
    setTalk("playing");
    synth.speak(u);
  }, []);

  const speak = useCallback(
    async (text: string) => {
      const said = text.replace(/\s+/g, " ").trim();
      if (!said) return;
      stop();
      const mine = ++turn.current;
      setTalk("loading");
      // Las partes se piden ya, la primera por delante; suenan en orden, cada una en cuanto está.
      let at = 0;
      const parts = speechParts(said).map((part, i) => {
        const from = at / said.length;
        at += part.length + 1;
        const clip = new Promise<void>((go) => (i ? window.setTimeout(go, PART_STAGGER_MS * i) : go()))
          // Si en ese instante ya la callaron, la parte que falta ni se pide.
          .then(() => (turn.current === mine ? speakCopilot(part) : Promise.reject(new Error("callada"))))
          .then(
            (r) => ({ bytes: Uint8Array.from(atob(r.audio), (c) => c.charCodeAt(0)), mime: r.mime }),
            () => null,
          );
        return { text: part, from, span: part.length / said.length, clip };
      });
      const el = element();
      let fell = false;
      // Sin voz del servidor para esta parte, o el navegador no la dejó sonar: desde aquí, la del aparato.
      const fallback = (i: number) => {
        if (fell || turn.current !== mine) return;
        fell = true;
        el.onended = el.onerror = null;
        device(
          parts
            .slice(i)
            .map((p) => p.text)
            .join(" "),
          mine,
          parts[i].from,
        );
      };
      const play = async (i: number): Promise<void> => {
        const part = parts[i];
        if (!part) {
          // Terminó: el reproductor ya no tiene nada que avisar de esta respuesta.
          el.onended = el.onerror = null;
          playing.current = null;
          setTalk("off");
          return;
        }
        // Si la parte siguiente aún no llegó, se espera callado: sigue siendo la misma respuesta.
        const clip = await part.clip;
        if (turn.current !== mine) return;
        if (!clip) return fallback(i);
        if (url.current) URL.revokeObjectURL(url.current);
        url.current = URL.createObjectURL(new Blob([clip.bytes], { type: clip.mime }));
        const now: Sounding = { kind: "audio", envelope: null, from: part.from, span: part.span };
        void envelopeOf(clip.bytes).then((env) => {
          now.envelope = env;
        });
        el.onended = () => {
          if (turn.current === mine && !fell) void play(i + 1);
        };
        el.onerror = () => fallback(i);
        // Antes de cambiar el audio: los subtítulos siguen desde donde acabó la parte anterior.
        playing.current = now;
        el.src = url.current;
        try {
          await el.play();
        } catch {
          return fallback(i);
        }
        if (turn.current === mine && !fell) setTalk("playing");
      };
      await play(0);
    },
    [device, element, stop],
  );

  /** Cuánto suena ahora la respuesta (0 a 1), o null si aún no suena. */
  const level = useCallback((): number | null => {
    const now = playing.current;
    if (!now) return null;
    if (now.kind === "device") return syllables((performance.now() - now.startedAt) / 1000);
    const el = audio.current;
    if (!el || el.paused) return 0;
    if (!now.envelope) return syllables(el.currentTime);
    return now.envelope[Math.min(now.envelope.length - 1, Math.floor(el.currentTime * ENV_RATE))] ?? 0;
  }, []);

  /** Por dónde va lo que dice (0 a 1, de la respuesta entera), para los subtítulos; null si aún no suena. */
  const progress = useCallback((): number | null => {
    const now = playing.current;
    if (!now) return null;
    let part = 0;
    if (now.kind === "device") {
      // Sin marcas de palabra: unas 14 letras por segundo.
      part = now.at > 0 ? now.at / Math.max(1, now.chars) : (performance.now() - now.startedAt) / 1000 / Math.max(1, now.chars / 14);
    } else {
      const el = audio.current;
      // Mientras el audio de esta parte aún no se sabe cuánto dura, va por su principio.
      if (el && Number.isFinite(el.duration) && el.duration > 0) part = el.currentTime / el.duration;
    }
    return Math.min(1, now.from + now.span * Math.max(0, Math.min(1, part)));
  }, []);

  return { speaking: talk !== "off", talk, speak, stop, unlock, level, progress };
}

const PREF = "driony.copilotVoice";

/** Si el Copiloto responde en voz alta cuando se le habla. Encendido salvo que la persona lo apague. */
export function useVoicePref(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(true);
  useEffect(() => {
    try {
      setOn(localStorage.getItem(PREF) !== "off");
    } catch {
      /* sin almacenamiento: encendido */
    }
  }, []);
  const set = useCallback((next: boolean) => {
    setOn(next);
    try {
      localStorage.setItem(PREF, next ? "on" : "off");
    } catch {
      /* dura lo que la pantalla */
    }
  }, []);
  return [on, set];
}

const VIEW = "driony.copilotVoiceView";

/** Cómo se ve la conversación por voz: en su cápsula (sin tapar la app) o a toda la pantalla. La cápsula, salvo que la persona la agrande. */
export function useVoiceView(): ["dock" | "full", (view: "dock" | "full") => void] {
  const [view, setView] = useState<"dock" | "full">("dock");
  useEffect(() => {
    try {
      if (localStorage.getItem(VIEW) === "full") setView("full");
    } catch {
      /* sin almacenamiento: la cápsula */
    }
  }, []);
  const set = useCallback((next: "dock" | "full") => {
    setView(next);
    try {
      localStorage.setItem(VIEW, next);
    } catch {
      /* dura lo que la pantalla */
    }
  }, []);
  return [view, set];
}
