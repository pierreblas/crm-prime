import { cleanReferralCode, isReservedReferralCode, referralCodeProblem, REFERRAL_CODE_MAX, REFERRAL_CODE_MIN, type PlatformReferralCodeDto } from "@crm/shared";
import { date } from "./platformFormat";

/**
 * Ficha de una empresa › sus códigos de referido: cómo se lee cada uno y lo
 * que se le pregunta al operador antes de cambiar, retirar o devolver.
 * Aparte del componente para poder probarlo sin pantalla.
 */

type Code = PlatformReferralCodeDto;

/** El estado de un código, en una etiqueta. */
export function codeTag(c: Pick<Code, "current" | "retiredAt">): { label: string; tone: "now" | "old" | "off" } {
  if (c.retiredAt) return { label: `retirado el ${date(c.retiredAt)}`, tone: "off" };
  return c.current ? { label: "el de ahora", tone: "now" } : { label: "anterior · sigue valiendo", tone: "old" };
}

/** De dónde salió, cuántas altas trajo y, si está retirado, quién lo retiró. */
export function codeMeta(c: Pick<Code, "custom" | "signups" | "retiredBy">): string {
  const signups = c.signups === 0 ? "sin altas" : c.signups === 1 ? "1 alta con él" : `${c.signups.toLocaleString("es")} altas con él`;
  return [c.custom ? "elegido" : "al azar", signups, c.retiredBy ? `lo retiró ${c.retiredBy}` : ""].filter(Boolean).join(" · ");
}

/**
 * A qué código pasa la empresa si se le retira el de ahora: su último código
 * al azar que siga valiendo. null = se le dará uno nuevo al azar.
 */
export function retireFallback(codes: Code[], code: string): string | null {
  return codes.filter((c) => c.code !== code && !c.custom && !c.retiredAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.code ?? null;
}

/** Lo que se confirma antes de retirar un código: qué deja de pasar y qué no cambia. */
export function retireMessage(c: Code, codes: Code[]): string {
  const parts = [
    `¿Retirar el código ${c.code}? Dejará de valer: quien llegue con un enlace que lo lleve o lo escriba al registrarse ya no contará como referido de esta empresa, y nadie más podrá elegirlo.`,
  ];
  if (c.current) parts.push(`Es su código de ahora: pasará a usar ${retireFallback(codes, c.code) ?? "uno nuevo al azar"}.`);
  if (c.signups > 0) {
    parts.push(c.signups === 1 ? "La empresa que ya se registró con él sigue siendo su referida." : `Las ${c.signups.toLocaleString("es")} empresas que ya se registraron con él siguen siendo sus referidas.`);
  }
  parts.push("Queda en el diario y se puede devolver.");
  return parts.join(" ");
}

export const restoreMessage = (c: Pick<Code, "code">): string =>
  `¿Devolver el código ${c.code}? Volverá a valer como código anterior de esta empresa; no pasa a ser el de ahora.`;

export function setMessage(code: string, current: string | null): string {
  return `¿Poner ${code} como código de esta empresa? Su enlace pasará a llevarlo.${current ? ` El de ahora (${current}) seguirá valiendo.` : ""}`;
}

export interface AdminCodeDraft {
  /** El código ya en su forma («JOSE10»). */
  code: string;
  /** idle: aún no escribe · bad: no vale · note: vale, con un aviso. */
  tone: "idle" | "bad" | "note";
  text: string;
  canSave: boolean;
}

/**
 * Lo que se le dice al operador mientras escribe el código nuevo. Que no sea
 * de otra empresa lo decide el servidor al guardar: aquí solo se mira la forma
 * y si es uno de los que esta empresa ya tuvo.
 */
export function adminCodeDraft(raw: string, codes: Code[]): AdminCodeDraft {
  const code = cleanReferralCode(raw);
  if (!raw.trim()) {
    return { code, tone: "idle", text: `De ${REFERRAL_CODE_MIN} a ${REFERRAL_CODE_MAX} letras o números. Puedes dar uno de los reservados (por ejemplo DRIONY10).`, canSave: false };
  }
  const problem = referralCodeProblem(raw, { reserved: false });
  if (problem) return { code, tone: "bad", text: problem, canSave: false };
  const own = codes.find((c) => c.code === code);
  if (own?.current) return { code, tone: "bad", text: "Ese es su código de ahora.", canSave: false };
  if (own?.retiredAt) return { code, tone: "note", text: `${code} era suyo y está retirado: al guardarlo vuelve a valer y pasa a ser el de ahora.`, canSave: true };
  if (own) return { code, tone: "note", text: `${code} es uno de sus anteriores: pasa a ser el de ahora.`, canSave: true };
  if (isReservedReferralCode(code)) return { code, tone: "note", text: `${code} es de los reservados: la empresa no podría elegirlo por su cuenta, tú sí.`, canSave: true };
  return { code, tone: "note", text: `Quedará como ${code}.`, canSave: true };
}
