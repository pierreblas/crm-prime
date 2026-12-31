import { normalizeReferralCode } from "@crm/shared";

/**
 * Aplicar un código de invitación escrito a mano: qué se le contesta a quien
 * lo escribió y, si vale, qué código se guarda en su cookie. Aparte de la ruta
 * para poder probarlo sin servidor: la ruta solo pone la dirección de quien
 * pregunta, la llamada a la API y la cookie.
 */

export type ApplyOutcome =
  | { status: 200; body: { ok: true; code: string; name: string; welcomeCents: number; currency: string }; cookie: string }
  | { status: 404 | 429 | 502; body: { ok: false; error: string }; cookie: null };

export const APPLY_MESSAGES = {
  unknown: "No encontramos ese código. Revísalo, o sigue sin él: tu cuenta se crea igual.",
  tooMany: "Probaste muchos códigos seguidos. Espera unos minutos y vuelve a intentarlo.",
  busy: "Hay muchas comprobaciones en este momento. Espera unos minutos.",
  down: "No pudimos comprobar el código ahora. Inténtalo de nuevo.",
} as const;

const fail = (status: 404 | 429 | 502, error: string): ApplyOutcome => ({ status, body: { ok: false, error }, cookie: null });

export async function applyReferralCode(
  raw: unknown,
  deps: {
    /** ¿Puede esta dirección probar otro código ahora? Apunta el intento. */
    allow: () => boolean;
    /** Pregunta a la API de quién es el código. */
    lookup: (code: string) => Promise<{ status: number; data: unknown }>;
  },
): Promise<ApplyOutcome> {
  if (!deps.allow()) return fail(429, APPLY_MESSAGES.tooMany);
  const code = normalizeReferralCode(raw);
  if (!code) return fail(404, APPLY_MESSAGES.unknown);
  let res: { status: number; data: unknown };
  try {
    res = await deps.lookup(code);
  } catch {
    return fail(502, APPLY_MESSAGES.down);
  }
  if (res.status === 429) return fail(429, APPLY_MESSAGES.busy);
  if (res.status < 200 || res.status >= 300) return fail(404, APPLY_MESSAGES.unknown);
  const d = res.data as { name?: unknown; welcomeCents?: unknown; currency?: unknown } | null;
  if (!d || typeof d.name !== "string" || !d.name || !Number.isInteger(d.welcomeCents) || (d.welcomeCents as number) <= 0 || typeof d.currency !== "string") {
    return fail(404, APPLY_MESSAGES.unknown);
  }
  return { status: 200, body: { ok: true, code, name: d.name, welcomeCents: d.welcomeCents as number, currency: d.currency }, cookie: code };
}
