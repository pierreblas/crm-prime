/**
 * Cuántas respuestas de la IA se redactan a la vez en este servidor.
 *
 * Los turnos de respuesta salen de una sola fila para todas las empresas y
 * cada uno espera medio minuto al modelo: de uno en uno, una empresa con
 * muchos chats hacía esperar a las demás. Esperar al modelo no gasta
 * procesador ni conexiones a la base (cada consulta suelta la suya), así que
 * el tope real lo pone el límite por minuto de la cuenta del proveedor de IA:
 * si se rebasa, la llamada falla y ese chat pasa a una persona («Error al
 * generar la respuesta»). Bajar el número con AI_REPLY_CONCURRENCY lo evita.
 *
 * En paralelo, un mismo chat sigue con una sola respuesta en curso
 * (AutopilotService.inFlight).
 */
export const AI_REPLY_CONCURRENCY_DEFAULT = 10;
export const AI_REPLY_CONCURRENCY_MAX = 50;

/** El valor de AI_REPLY_CONCURRENCY, o el de siempre si no es un entero positivo. */
export function aiReplyConcurrency(raw: string | undefined): number {
  const n = Number((raw ?? "").trim() || NaN);
  if (!Number.isInteger(n) || n < 1) return AI_REPLY_CONCURRENCY_DEFAULT;
  return Math.min(n, AI_REPLY_CONCURRENCY_MAX);
}
