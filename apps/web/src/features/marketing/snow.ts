import { useSyncExternalStore } from "react";

/**
 * La nieve de Navidad de la portada: cuándo se ve, quién la apagó y cómo se amontona. El dibujo está
 * en Snowfall.tsx; aquí queda lo que se puede probar sin navegador.
 */

/** Del 1 de diciembre al 6 de enero (Reyes), con la fecha del visitante. Después se apaga sola. */
export function isSnowSeason(d: Date): boolean {
  const month = d.getMonth();
  return month === 11 || (month === 0 && d.getDate() <= 6);
}

/** Copos según el tamaño de la ventana: en el celular, pocos. */
export function flakeCount(width: number, height: number): number {
  const per = width < 768 ? 8_200 : 9_600;
  return Math.max(26, Math.min(190, Math.round((width * height) / per)));
}

/** Nieve posada sobre un borde: una altura por columna, con un tope que baja hacia las puntas. */
export type Pile = { h: Float32Array; max: Float32Array };

/**
 * Deja caer un copo en la columna `i`. Se reparte entre las vecinas y cuanto más cerca del tope,
 * menos sube: el montón crece deprisa al principio y nunca se pasa.
 */
export function settle(pile: Pile, i: number, amount: number): void {
  const { h, max } = pile;
  for (let k = -3; k <= 3; k++) {
    const c = i + k;
    const top = max[c];
    if (top === undefined || top <= 0) continue;
    const room = Math.max(0, 1 - h[c]! / top);
    h[c] = Math.min(top, h[c]! + amount * Math.exp((-k * k) / 4) * room);
  }
}

/* ── Encender y apagar: lo recuerda el navegador del visitante ── */
const KEY = "driony-nieve";
const EVENT = "driony-nieve";

function off(): boolean {
  try {
    return localStorage.getItem(KEY) === "off";
  } catch {
    return false;
  }
}

export function setSnow(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "off");
  } catch {
    // Sin almacenamiento no se recuerda.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", fn);
  };
}

/** `null` fuera de temporada (y en el servidor); si no, si está encendida. */
export function useSnow(): boolean | null {
  return useSyncExternalStore<boolean | null>(
    subscribe,
    () => (isSnowSeason(new Date()) ? !off() : null),
    () => null,
  );
}
