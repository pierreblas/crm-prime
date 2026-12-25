import { isWaUserId } from "@crm/shared";

/**
 * Por dónde sale una plantilla hacia Meta.
 *
 * Meta tiene dos vías para un mismo número: `/messages` (Cloud API, la de
 * siempre) y `/marketing_messages` (API de mensajes de marketing), que solo
 * acepta plantillas de marketing y reparte la entrega a su criterio. Desde el
 * 13-10-2027 las de marketing solo salen por la segunda.
 *
 * Mientras la cuenta no acepte las condiciones de la vía nueva, Meta mismo
 * devuelve el envío a la Cloud API (`product_policy: CLOUD_API_FALLBACK`, que
 * es su valor por omisión). Aun así, si la vía nueva rechaza el envío por algo
 * suyo (la plantilla aún se está preparando, la cuenta no puede usarla), aquí
 * se reintenta una vez por la de siempre: una difusión no puede fallar por
 * haber cambiado de vía.
 *
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/send-marketing-messages
 */
export type SendRoute = "messages" | "marketing_messages";

/** Lo que hace falta saber de un rechazo de Meta para decidir. */
export interface RouteFailure {
  status: number;
  code: number | null;
}

/** Marketing desactivado en la Cloud API para esa cuenta (o, desde el 13-10-2027, para todas). */
export const CLOUD_MARKETING_OFF = 131063;

/**
 * Rechazos que no dependen de la vía: el acceso caducado, los límites de envío
 * y la cuenta bloqueada. Reintentar por la otra solo repetiría el golpe.
 */
const SAME_ON_BOTH = new Set([190, 4, 80007, 130429, 131048, 131056, 368, 131031]);

/** `WHATSAPP_MARKETING_API=off` devuelve todo a la vía de siempre sin tocar código. */
export function marketingApiEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.WHATSAPP_MARKETING_API ?? "").trim().toLowerCase() !== "off";
}

/**
 * La vía del primer intento. Solo las plantillas de marketing van por la nueva.
 * A quien escribe con usuario de WhatsApp (sin número) se le envía por la de
 * siempre: Meta no optimiza esos envíos y así no cambia nada para ellos.
 */
export function routeFor(input: { category?: string | null; to: string; enabled: boolean; skip?: boolean }): SendRoute {
  if (!input.enabled || input.skip) return "messages";
  if (input.category !== "MARKETING") return "messages";
  return isWaUserId(input.to) ? "messages" : "marketing_messages";
}

/** Tras un rechazo, la otra vía por la que reintentar una vez; null = no reintentar. */
export function retryRoute(route: SendRoute, failure: RouteFailure, enabled: boolean): SendRoute | null {
  if (route === "marketing_messages") {
    // 401 o 403 sin código legible es un problema de acceso: igual en las dos.
    if ((failure.status === 401 || failure.status === 403) && (failure.code === null || failure.code === 190)) return null;
    if (failure.code !== null && SAME_ON_BOTH.has(failure.code)) return null;
    return "messages";
  }
  // La plantilla consta aquí como de utilidad y Meta la pasó a marketing: la
  // Cloud API la rechaza y por la vía nueva sí sale.
  return enabled && failure.code === CLOUD_MARKETING_OFF ? "marketing_messages" : null;
}

/**
 * Con dos rechazos, cuál se le cuenta a quien envía. «La vía antigua ya no
 * acepta marketing» no explica por qué falló la nueva: se cuenta lo que dijo
 * esta. En lo demás manda el segundo, que es el último intento.
 */
export function failureToTell(first: RouteFailure, second: RouteFailure): "first" | "second" {
  return second.code === CLOUD_MARKETING_OFF ? "first" : "second";
}

/**
 * Plantillas que la vía nueva acaba de rechazar y la de siempre sí envió. Meta
 * tarda hasta 10 minutos en preparar una plantilla nueva (o una sin uso en 7
 * días): durante ese rato una difusión no repite el intento fallido en cada
 * destinatario.
 */
export class RouteMemory {
  private readonly until = new Map<string, number>();

  constructor(
    private readonly ms = 10 * 60_000,
    private readonly max = 2000,
  ) {}

  skip(key: string, now = Date.now()): boolean {
    const t = this.until.get(key);
    if (t === undefined) return false;
    if (t > now) return true;
    this.until.delete(key);
    return false;
  }

  remember(key: string, now = Date.now()): void {
    if (this.until.size >= this.max) {
      for (const [k, t] of this.until) if (t <= now) this.until.delete(k);
      if (this.until.size >= this.max) this.until.clear();
    }
    this.until.set(key, now + this.ms);
  }
}
