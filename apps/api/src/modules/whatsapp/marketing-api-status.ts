import type { MarketingApiAccount } from "@crm/shared";

export type MarketingAccountStatus = MarketingApiAccount["status"];

/**
 * Lo que dice Meta de una cuenta ante la API de mensajes de marketing.
 * En la WABA el campo `marketing_messages_onboarding_status` es un texto
 * (`ONBOARDED` | `ELIGIBLE`); en el negocio, un objeto con `status`
 * (`TERM_OF_SERVICE_SIGNED` | `REQUEST_SENT` | `NOT_STARTED`). Cualquier otra
 * cosa es «no se sabe»: a esa cuenta no se le pide nada.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/onboarding
 */
export function readOnboarding(value: unknown): MarketingAccountStatus {
  const v = value && typeof value === "object" ? (value as { status?: unknown }).status : value;
  if (v === "ONBOARDED" || v === "TERM_OF_SERVICE_SIGNED") return "accepted";
  if (v === "ELIGIBLE" || v === "REQUEST_SENT" || v === "NOT_STARTED") return "pending";
  return "unknown";
}

interface ConnectionRow {
  wabaId: string | null;
  accessToken: string;
  displayPhoneNumber: string | null;
  label: string | null;
  phoneNumberId: string;
}

/** Los números agrupados por su cuenta de WhatsApp Business, con un token que la alcanza. */
export function groupByWaba(rows: ConnectionRow[]): { wabaId: string; token: string; numbers: string[] }[] {
  const by = new Map<string, { wabaId: string; token: string; numbers: string[] }>();
  for (const r of rows) {
    if (!r.wabaId || !r.accessToken) continue;
    const account = by.get(r.wabaId) ?? { wabaId: r.wabaId, token: r.accessToken, numbers: [] };
    account.numbers.push(r.label?.trim() || r.displayPhoneNumber || r.phoneNumberId);
    by.set(r.wabaId, account);
  }
  return [...by.values()];
}

/** Cuánto vale cada respuesta guardada. Aceptar no se deshace: esa dura más. */
const TTL_MS: Record<MarketingAccountStatus, number> = {
  accepted: 6 * 60 * 60_000,
  pending: 10 * 60_000,
  unknown: 2 * 60_000,
};
/** «Comprobar ahora» tampoco pregunta a Meta más de una vez cada tanto. */
const FRESH_GAP_MS = 15_000;

/**
 * Lo último que dijo Meta de cada cuenta. Vive en memoria: tras un reinicio se
 * vuelve a preguntar, y así no hay un dato guardado que pueda quedar viejo.
 */
export class MarketingStatusCache {
  private readonly seen = new Map<string, { status: MarketingAccountStatus; at: number }>();

  get(wabaId: string, fresh = false, now = Date.now()): MarketingAccountStatus | null {
    const hit = this.seen.get(wabaId);
    if (!hit) return null;
    const age = now - hit.at;
    if (hit.status === "accepted") return age < TTL_MS.accepted ? "accepted" : null;
    return age < (fresh ? FRESH_GAP_MS : TTL_MS[hit.status]) ? hit.status : null;
  }

  set(wabaId: string, status: MarketingAccountStatus, now = Date.now()): void {
    this.seen.set(wabaId, { status, at: now });
  }
}
