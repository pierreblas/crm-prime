import { env } from "../../common/utils/env";

/**
 * Los límites del servidor MCP. La especificación pide que el servidor limite
 * las llamadas a sus herramientas; aquí hay tres frenos, cada uno para un
 * susto distinto:
 *
 *  - **Llamadas por minuto, por clave**: un asistente en bucle, o alguien con
 *    una clave robada vaciando el CRM a toda velocidad.
 *  - **Cambios por hora, por clave**: lo más que puede estropear un asistente
 *    al que un mensaje de un cliente le coló una orden («etiqueta a todos…»).
 *  - **Intentos con clave mala, por IP**: no se bloquea (una clave tiene 192
 *    bits al azar: adivinarla no es viable, y bloquear por IP dejaría fuera a
 *    todos los que salen por la misma dirección, como los conectores de Claude);
 *    se avisa en el registro del servidor cuando una dirección insiste.
 *
 * Se cuenta por herramienta llamada, no por petición HTTP: varias llamadas en
 * un mismo envío cuentan cada una.
 *
 * Vive en la memoria del proceso. Con una sola réplica de la API (lo que hay)
 * es exacto; con varias, cada una llevaría su cuenta y habría que pasarlo a
 * Redis.
 */
export interface McpLimitOptions {
  callsPerMinute: number;
  writesPerHour: number;
  failedAuthPer5Min: number;
}

const positive = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
};

/** Los de serie, o los que fije el operador en el servidor. */
export function mcpLimitsFromEnv(): McpLimitOptions {
  return {
    callsPerMinute: positive(env("MCP_CALLS_PER_MINUTE"), 120),
    writesPerHour: positive(env("MCP_WRITES_PER_HOUR"), 300),
    failedAuthPer5Min: positive(env("MCP_FAILED_AUTH_PER_5MIN"), 30),
  };
}

export type LimitVerdict =
  | { ok: true }
  | {
      ok: false;
      /** Qué límite frenó. */
      kind: "calls" | "writes";
      limit: number;
      /** Segundos hasta que vuelva a haber sitio. */
      retryAfterSec: number;
      /** La primera vez que se frena en esta ventana: para anotarlo una sola vez. */
      first: boolean;
    };

interface Window {
  /** Inicio de la ventana actual. */
  start: number;
  count: number;
  /** Lo contado en la ventana anterior: pesa menos según avanza la actual. */
  prev: number;
  /** Ya se avisó de que esta ventana está llena. */
  flagged: boolean;
}

const MINUTE = 60_000;
const HOUR = 3_600_000;
const FIVE_MINUTES = 5 * MINUTE;

export class McpLimits {
  private readonly windows = new Map<string, Window>();
  private takes = 0;

  constructor(
    readonly options: McpLimitOptions = mcpLimitsFromEnv(),
    private readonly now: () => number = Date.now,
  ) {}

  /** Cuenta una llamada a una herramienta. Si no cabe, no se cuenta y dice cuánto esperar. */
  take(keyId: string, write: boolean): LimitVerdict {
    this.sweepSometimes();
    const calls = this.peek(`c:${keyId}`, MINUTE, this.options.callsPerMinute);
    if (!calls.fits) return this.blocked(calls.window, "calls", this.options.callsPerMinute, MINUTE);
    if (write) {
      const writes = this.peek(`w:${keyId}`, HOUR, this.options.writesPerHour);
      if (!writes.fits) return this.blocked(writes.window, "writes", this.options.writesPerHour, HOUR);
      writes.window.count++;
    }
    calls.window.count++;
    return { ok: true };
  }

  /**
   * Anota un intento con una clave que no vale. Devuelve true la primera vez
   * que esa dirección pasa del umbral en la ventana: el momento de avisar.
   */
  authFailed(ip: string): boolean {
    this.sweepSometimes();
    const { fits, window } = this.peek(`a:${ip}`, FIVE_MINUTES, this.options.failedAuthPer5Min);
    window.count++;
    if (fits || window.flagged) return false;
    window.flagged = true;
    return true;
  }

  /**
   * Ventana deslizante por contadores: la ventana anterior cuenta en
   * proporción a lo que todavía solapa con el último periodo. Barata (dos
   * números por clave) y sin el efecto de «doble ráfaga» en el cambio de
   * ventana que tiene un contador fijo.
   */
  private peek(key: string, size: number, limit: number): { fits: boolean; window: Window } {
    const now = this.now();
    let w = this.windows.get(key);
    if (!w || now >= w.start + 2 * size) {
      w = { start: now - (now % size), count: 0, prev: 0, flagged: false };
      this.windows.set(key, w);
    } else if (now >= w.start + size) {
      w.prev = w.count;
      w.count = 0;
      w.start += size;
      w.flagged = false;
    }
    const overlap = 1 - (now - w.start) / size;
    return { fits: w.prev * overlap + w.count + 1 <= limit, window: w };
  }

  private blocked(window: Window, kind: "calls" | "writes", limit: number, size: number): LimitVerdict {
    const first = !window.flagged;
    window.flagged = true;
    return { ok: false, kind, limit, retryAfterSec: this.retryAfter(window, size), first };
  }

  /** Hasta el final de la ventana: para entonces lo anterior ya pesa menos. Al menos un segundo. */
  private retryAfter(window: Window, size: number): number {
    return Math.max(1, Math.ceil((window.start + size - this.now()) / 1000));
  }

  /** De vez en cuando se sueltan las ventanas viejas: las claves que ya no llaman no deben quedarse para siempre. */
  private sweepSometimes(): void {
    if (++this.takes % 2000 !== 0) return;
    const now = this.now();
    for (const [key, w] of this.windows) {
      const size = key.startsWith("w:") ? HOUR : key.startsWith("a:") ? FIVE_MINUTES : MINUTE;
      if (now >= w.start + 2 * size) this.windows.delete(key);
    }
  }
}

/** Lo que se le dice al asistente cuando se pasa: claro y con el tiempo de espera, para que no reintente a ciegas. */
export function limitMessage(v: Extract<LimitVerdict, { ok: false }>): string {
  const wait = v.retryAfterSec >= 120 ? `${Math.ceil(v.retryAfterSec / 60)} minutos` : `${v.retryAfterSec} segundos`;
  return v.kind === "calls"
    ? `Límite alcanzado: esta conexión admite ${v.limit} consultas por minuto. Espera ${wait} antes de seguir y no repitas la llamada hasta entonces.`
    : `Límite alcanzado: esta conexión admite ${v.limit} cambios por hora (crear o editar contactos y oportunidades). Espera ${wait}, o dile a la persona que el resto lo haga desde Driony.`;
}
