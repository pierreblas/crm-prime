"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { COPILOT_VOICE_MAX_SECONDS } from "@crm/shared";
import { speakCopilot, transcribeCopilotAudio } from "@/lib/bff";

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
  | { kind: "error"; message: string };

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

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * El micrófono: graba hasta que se pulsa otra vez (o al llegar al máximo), pasa
 * el audio a texto y lo entrega. Cancelar no envía nada. El audio no se guarda.
 */
export function useCopilotMic(onText: (text: string) => void, say: { denied: string; none: string; empty: string }) {
  const [state, setState] = useState<MicState>({ kind: "idle" });
  const [elapsed, setElapsed] = useState(0);
  const [supported, setSupported] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const cancelled = useRef(false);
  const unmounted = useRef(false);
  const deliver = useRef(onText);
  deliver.current = onText;
  const words = useRef(say);
  words.current = say;

  useEffect(() => setSupported(typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && !!pickMime()), []);

  const release = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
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
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      setState({ kind: "error", message: (e as DOMException)?.name === "NotAllowedError" ? words.current.denied : words.current.none });
      return;
    }
    if (unmounted.current) {
      media.getTracks().forEach((t) => t.stop());
      return;
    }
    stream.current = media;
    chunks.current = [];
    cancelled.current = false;
    const rec = new MediaRecorder(media, pick.mime ? { mimeType: pick.mime } : undefined);
    recorder.current = rec;
    rec.ondataavailable = (ev) => {
      if (ev.data.size) chunks.current.push(ev.data);
    };
    rec.onstop = () => {
      release();
      if (cancelled.current || unmounted.current) return;
      const blob = new Blob(chunks.current, { type: rec.mimeType || pick.mime || "audio/webm" });
      if (!blob.size) {
        setState({ kind: "error", message: words.current.empty });
        return;
      }
      setState({ kind: "working" });
      transcribeCopilotAudio(blob, `pedido.${pick.ext}`)
        .then((text) => {
          if (unmounted.current) return;
          setState({ kind: "idle" });
          deliver.current(text);
        })
        .catch((e: Error) => {
          if (!unmounted.current) setState({ kind: "error", message: e.message });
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
    if (recorder.current?.state === "recording") recorder.current.stop();
    release();
    setState({ kind: "idle" });
  }, [release]);

  const clearError = useCallback(() => setState((s) => (s.kind === "error" ? { kind: "idle" } : s)), []);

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

  return { state, elapsed, supported, start, stop, cancel, clearError };
}

/** Un WAV vacío: sonarlo dentro de un toque deja al navegador reproducir después la respuesta (iOS lo exige). */
const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

/** ¿En qué idioma está el texto? Para elegir la voz del aparato cuando hace falta. */
function langOf(text: string): "es" | "en" {
  const es = (text.match(/\b(el|la|los|las|que|de|para|con|una?|tu|tus)\b/gi) ?? []).length;
  const en = (text.match(/\b(the|and|you|your|for|with|to|of|is)\b/gi) ?? []).length;
  return en > es ? "en" : "es";
}

/**
 * El altavoz: dice un texto corto con la voz natural del servidor y, si no la
 * hay (sin clave de OpenAI, un fallo, o dijo otra cosa), con la voz del aparato,
 * que lee tal cual. Una respuesta nueva o `stop` callan la anterior.
 */
export function useCopilotSpeaker() {
  const [speaking, setSpeaking] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const turn = useRef(0);
  const url = useRef<string | null>(null);

  const element = useCallback(() => {
    if (!audio.current) audio.current = new Audio();
    return audio.current;
  }, []);

  const stop = useCallback(() => {
    turn.current++;
    audio.current?.pause();
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    setSpeaking(false);
  }, []);

  useEffect(() => stop, [stop]);

  /** Dentro del toque en el micrófono: deja listo el altavoz para después. */
  const unlock = useCallback(() => {
    const el = element();
    if (!el.paused) return;
    el.src = SILENCE;
    void el.play().catch(() => undefined);
  }, [element]);

  const device = useCallback((text: string, mine: number) => {
    const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
      setSpeaking(false);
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
    u.onend = u.onerror = () => {
      if (turn.current === mine) setSpeaking(false);
    };
    synth.cancel();
    synth.speak(u);
  }, []);

  const speak = useCallback(
    async (text: string) => {
      const said = text.trim();
      if (!said) return;
      stop();
      const mine = ++turn.current;
      setSpeaking(true);
      try {
        const r = await speakCopilot(said);
        if (turn.current !== mine) return;
        const bytes = Uint8Array.from(atob(r.audio), (c) => c.charCodeAt(0));
        url.current = URL.createObjectURL(new Blob([bytes], { type: r.mime }));
        const el = element();
        el.onended = el.onerror = () => {
          if (turn.current === mine) setSpeaking(false);
        };
        el.src = url.current;
        await el.play();
      } catch {
        // Sin voz del servidor, o el navegador no dejó sonar: la del aparato.
        if (turn.current === mine) device(said, mine);
      }
    },
    [device, element, stop],
  );

  return { speaking, speak, stop, unlock };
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
