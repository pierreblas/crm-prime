import type { MarketingApiAccount, MarketingApiStatus } from "@crm/shared";

/**
 * El aviso de Plantillas a quien le falta aceptar las condiciones de la API de
 * mensajes de marketing de Meta. Aquí solo se decide si se muestra y con qué
 * urgencia; la pantalla está en MarketingApiNotice.tsx.
 */

/** Hasta cuándo se pospuso el aviso en este navegador (milisegundos). */
export const HIDE_KEY = "driony.plantillas.avisoMarketing";
/** «Recordármelo en 30 días». */
export const HIDE_DAYS = 30;
/** Con la fecha a esta distancia o menos, el aviso ya no se puede posponer. */
export const URGENT_DAYS = 60;

const DAY = 86_400_000;

export interface MarketingNotice {
  /** Las cuentas a las que les falta aceptar. */
  pending: MarketingApiAccount[];
  /** Días hasta que Meta deja de enviar marketing por la vía antigua (0 o menos = ya pasó). */
  daysLeft: number;
  urgent: boolean;
  /** Ya pasó la fecha: sus plantillas de marketing no salen. */
  late: boolean;
  canHide: boolean;
}

/** Días que faltan para la fecha («2027-10-13»), contados hacia arriba. NaN si la fecha no se entiende. */
export function daysUntil(deadline: string, now: Date): number {
  // El «+ 0» convierte el −0 que da redondear el propio día en un 0 normal.
  return Math.ceil((Date.parse(`${deadline}T00:00:00Z`) - now.getTime()) / DAY) + 0;
}

/**
 * El aviso que toca, o null si no hay nada que pedir: nadie tiene pendiente
 * aceptar, el servidor tiene la vía nueva apagada, o se pospuso y aún hay
 * margen. Una cuenta de la que Meta no dijo nada no cuenta como pendiente.
 */
export function marketingNotice(
  status: MarketingApiStatus | null | undefined,
  now: Date,
  hiddenUntil: number | null,
): MarketingNotice | null {
  if (!status?.enabled) return null;
  const pending = status.accounts.filter((a) => a.status === "pending");
  if (!pending.length) return null;
  const daysLeft = daysUntil(status.deadline, now);
  if (Number.isNaN(daysLeft)) return null;
  const urgent = daysLeft <= URGENT_DAYS;
  if (!urgent && hiddenUntil !== null && hiddenUntil > now.getTime()) return null;
  return { pending, daysLeft, urgent, late: daysLeft <= 0, canHide: !urgent };
}

/** Lo que se guarda al pulsar «Recordármelo en 30 días». */
export function hideUntil(now: Date): number {
  return now.getTime() + HIDE_DAYS * DAY;
}

/** Lo guardado en el navegador, o null si no hay nada que valga. */
export function readHidden(raw: string | null): number | null {
  const n = Number(raw);
  return raw && Number.isFinite(n) && n > 0 ? n : null;
}

/** El Administrador de WhatsApp de esa cuenta, donde se aceptan las condiciones. */
export function managerUrl(wabaId: string): string {
  return `https://business.facebook.com/wa/manage/home/?waba_id=${encodeURIComponent(wabaId)}`;
}

/** «13 de octubre de 2027». */
export function deadlineText(deadline: string): string {
  const d = new Date(`${deadline}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return deadline;
  return new Intl.DateTimeFormat("es", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(d);
}

/** Cómo se nombra una cuenta: por sus números, como se ven en Driony. */
export function accountName(a: MarketingApiAccount): string {
  return a.numbers.length ? a.numbers.join(", ") : "tu cuenta de WhatsApp";
}

/** El título según lo cerca que esté la fecha. */
export function noticeTitle(n: Pick<MarketingNotice, "daysLeft" | "urgent" | "late">): string {
  if (n.late) return "Tus plantillas de marketing no se están enviando";
  if (n.urgent) return n.daysLeft === 1 ? "Queda 1 día para aceptar las condiciones nuevas de Meta" : `Quedan ${n.daysLeft} días para aceptar las condiciones nuevas de Meta`;
  return "Falta un paso para tus difusiones de marketing";
}
