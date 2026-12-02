/**
 * Reglas de reconexión del tiempo real, aparte para poder probarlas.
 *
 * socket.io vuelve a conectar solo tras un corte de red, de pestaña o un
 * ping perdido. Lo que no hace es reintentar cuando es el servidor quien
 * cierra (token rechazado, sesión que se está renovando, reinicio de la
 * API): de eso se encarga `nextRetry`.
 */

// Esperas entre reintentos cuando el servidor rechaza la conexión.
const DELAYS_MS = [1_000, 3_000, 8_000, 20_000, 60_000];

// Una conexión que duró menos que esto la rechazó el servidor al entrar:
// reintentar enseguida solo daría vueltas.
const REJECTED_WITHIN_MS = 10_000;

// Fuera de la pestaña más que esto: al volver se pide la bandeja de nuevo,
// por si se perdió algún aviso mientras tanto.
const RESYNC_AFTER_HIDDEN_MS = 60_000;

/** Cuánto esperar antes de volver a conectar nosotros, o null si no toca. */
export function nextRetry(input: {
  reason: string;
  lastedMs: number;
  attempt: number;
}): { delayMs: number; attempt: number } | null {
  if (input.reason !== "io server disconnect") return null;
  const attempt = input.lastedMs >= REJECTED_WITHIN_MS ? 0 : input.attempt;
  return { delayMs: DELAYS_MS[Math.min(attempt, DELAYS_MS.length - 1)], attempt: attempt + 1 };
}

/** Al volver a la pestaña tras este rato oculta, ¿se pide todo de nuevo? */
export function shouldResync(hiddenMs: number): boolean {
  return hiddenMs >= RESYNC_AFTER_HIDDEN_MS;
}
