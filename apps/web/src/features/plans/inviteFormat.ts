import { REFERRAL_INVITE_MAX_PER_SEND, parseInviteEmails, type ReferralInviteResultDto, type ReferralInviteSkip } from "@crm/shared";

// «Invitar»: los textos de la ventana, sin React, para poder probarlos.

/**
 * Lo que se puede mandar con lo escrito: los correos, o por qué todavía no.
 * Vacío no es un error; con un solo trozo que no sea un correo no se manda
 * nada, para que nadie crea que salió una invitación que no salió.
 */
export function inviteDraft(raw: string, leftToday: number): { emails: string[]; error: string | null } {
  const { valid, invalid } = parseInviteEmails(raw);
  const no = (error: string) => ({ emails: [], error });
  if (invalid.length) return no(`${invalid.length === 1 ? "No parece un correo" : "No parecen correos"}: ${invalid.join(", ")}`);
  if (!valid.length) return { emails: [], error: null };
  if (leftToday <= 0) return no("Hoy ya mandaste todas tus invitaciones por correo. Mañana puedes mandar más; mientras, comparte tu enlace.");
  if (valid.length > REFERRAL_INVITE_MAX_PER_SEND) return no(`Como mucho ${REFERRAL_INVITE_MAX_PER_SEND} correos por envío: quita ${valid.length - REFERRAL_INVITE_MAX_PER_SEND}.`);
  if (valid.length > leftToday) {
    return no(`Hoy ${leftToday === 1 ? "te queda 1 invitación" : `te quedan ${leftToday} invitaciones`} por correo: quita ${valid.length - leftToday}.`);
  }
  return { emails: valid, error: null };
}

const SKIP_NOTE: Record<ReferralInviteSkip, (emails: string[]) => string> = {
  already: (e) => `${e.length === 1 ? "Ya la habías invitado" : "Ya las habías invitado"}: ${e.join(", ")}`,
  team: (e) => `${e.length === 1 ? "Es" : "Son"} de tu equipo: ${e.join(", ")}`,
  recent: (e) => `Hace poco ya ${e.length === 1 ? "le" : "les"} llegó una invitación a Driony: ${e.join(", ")}. Mejor ${e.length === 1 ? "pásale" : "pásales"} tu enlace.`,
  limit: (e) => `Se acabó el cupo de hoy, ${e.length === 1 ? "quedó" : "quedaron"} sin enviar: ${e.join(", ")}`,
  failed: (e) => `No se pudo enviar a ${e.join(", ")}. Revisa ${e.length === 1 ? "la dirección" : "las direcciones"} o inténtalo más tarde.`,
};

/** El resultado de un envío: lo que salió y, de lo que no, por qué. */
export function inviteResultLines(r: ReferralInviteResultDto): { ok: string | null; notes: string[] } {
  const ok = r.sent.length === 0 ? null : r.sent.length === 1 ? `Invitación enviada a ${r.sent[0]}` : `${r.sent.length} invitaciones enviadas`;
  const notes = (Object.keys(SKIP_NOTE) as ReferralInviteSkip[])
    .map((reason) => [reason, r.skipped.filter((s) => s.reason === reason).map((s) => s.email)] as const)
    .filter(([, emails]) => emails.length > 0)
    .map(([reason, emails]) => SKIP_NOTE[reason](emails));
  return { ok, notes };
}

/** El mensaje que se abre en WhatsApp con el enlace de la empresa. */
export function inviteShareText(url: string, welcome: string): string {
  return `Te recomiendo Driony para atender tu WhatsApp con IA. Con este enlace pagas ${welcome} menos en tu primer pago: ${url}`;
}
