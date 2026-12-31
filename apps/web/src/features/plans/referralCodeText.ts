import { REFERRAL_CODE_MAX, REFERRAL_CODE_MIN, cleanReferralCode, referralCodeProblem, type ReferralCodeCheckDto } from "@crm/shared";

/**
 * Lo que se le dice a quien elige su código de referido en Ajustes › Plan,
 * mientras lo escribe. Sin pantalla, para poder probarlo.
 */

export interface CodeDraft {
  /** idle: aún no escribe · same: es el suyo · bad: no vale · checking: se está mirando · ok: libre. */
  tone: "idle" | "same" | "bad" | "checking" | "ok";
  text: string;
  canSave: boolean;
}

/**
 * `check`: lo último que dijo el servidor (de cualquier código); solo cuenta
 * si es del que está escrito ahora. `checking`: hay una comprobación en curso.
 * `own`: sus códigos anteriores; uno de los reservados vale si ya es suyo
 * (se lo dio Driony), así que a esos no se les mira la lista de reservados.
 */
export function codeDraft(raw: string, current: string | null, check: ReferralCodeCheckDto | null, checking: boolean, own: readonly string[] = []): CodeDraft {
  const code = cleanReferralCode(raw);
  if (!raw.trim()) return { tone: "idle", text: `De ${REFERRAL_CODE_MIN} a ${REFERRAL_CODE_MAX} letras o números. Se guarda en mayúsculas y sin espacios.`, canSave: false };
  if (code && code === current) return { tone: "same", text: "Ese es tu código de ahora.", canSave: false };
  const problem = referralCodeProblem(raw, { reserved: !own.includes(code) });
  if (problem) return { tone: "bad", text: problem, canSave: false };
  if (checking || !check || check.code !== code) return { tone: "checking", text: "Comprobando si está libre…", canSave: false };
  if (!check.available) return { tone: "bad", text: check.problem ?? "Ese código no se puede usar.", canSave: false };
  return { tone: "ok", text: `«${code}» está libre.`, canSave: true };
}

/** Cuántos códigos nuevos puede elegir todavía. */
export function codesLeftText(left: number): string {
  if (left <= 0) return "Ya no puedes elegir códigos nuevos, pero sí volver a cualquiera de los anteriores.";
  return left === 1 ? "Puedes elegir 1 código nuevo más." : `Puedes elegir ${left} códigos nuevos más.`;
}

/** Lo que se le dice de los códigos que Driony le retiró, o "" si no hay ninguno. */
export function retiredCodesText(retired: readonly string[]): string {
  if (retired.length === 0) return "";
  return retired.length === 1 ? `Driony retiró el código ${retired[0]}: ya no vale ni se puede volver a elegir.` : `Driony retiró los códigos ${retired.join(", ")}: ya no valen ni se pueden volver a elegir.`;
}

/** La frase lista para decir en un video. `url`: su enlace, de donde sale el dominio. */
export function videoLine(code: string, url: string | null): string {
  let host = "driony.com";
  try {
    if (url) host = new URL(url).host;
  } catch {
    /* un enlace raro: se queda el dominio de siempre */
  }
  return `«Usa el código ${code} al crear tu cuenta en ${host}».`;
}
