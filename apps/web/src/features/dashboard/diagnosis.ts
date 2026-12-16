/**
 * Invitación a la sesión de diagnóstico gratis en el Panel (pedido del
 * 2026-12-16): lleva al WhatsApp de Driony con un mensaje ya escrito que dice
 * de qué empresa viene, para saber a quién se atiende.
 */
export const DRIONY_WHATSAPP = "51986698835";

/** Cuántos días se oculta al cerrarla. */
export const DIAGNOSIS_HIDE_DAYS = 30;
export const DIAGNOSIS_HIDE_KEY = "driony.diagnostico.ocultoHasta";

export function diagnosisMessage(orgSlug?: string | null): string {
  const base = "Hola, quiero agendar mi sesión de diagnóstico gratis.";
  return orgSlug ? `${base} Mi empresa en Driony: ${orgSlug}` : base;
}

export function diagnosisLink(orgSlug?: string | null): string {
  return `https://wa.me/${DRIONY_WHATSAPP}?text=${encodeURIComponent(diagnosisMessage(orgSlug))}`;
}

/** Sigue oculta si se cerró hace menos de DIAGNOSIS_HIDE_DAYS. */
export function diagnosisHidden(storedUntil: string | null, now = Date.now()): boolean {
  const until = Number(storedUntil);
  return Number.isFinite(until) && until > now;
}

export function diagnosisHideUntil(now = Date.now()): string {
  return String(now + DIAGNOSIS_HIDE_DAYS * 86_400_000);
}
