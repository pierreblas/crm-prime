/*
 * El enlace de referido con el que llega una visita a la web pública
 * (`?ref=CÓDIGO`). Lo usa el middleware, que corre antes de cada página: por eso
 * no importa @crm/shared en ejecución y repite sus constantes. Una prueba
 * comprueba que siguen siendo iguales.
 */

export const REF_COOKIE = "drn_ref";
/** Igual que REFERRAL_COOKIE_DAYS de @crm/shared. */
export const REF_COOKIE_DAYS = 30;
/** Igual que REFERRAL_PARAM de @crm/shared. */
export const REF_PARAM = "ref";
/**
 * La forma de un código: de 4 a 20 letras o números (REFERRAL_CODE_MIN y
 * REFERRAL_CODE_MAX). Caben los que da Driony al azar y los que elige cada
 * empresa («PIERRE»).
 */
const CODE_SHAPE = /^[A-Z0-9]{4,20}$/;

/** Igual que normalizeReferralCode de @crm/shared: sin tildes, espacios, guiones ni puntos, en mayúsculas. */
function normalize(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 64) return null;
  const code = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\s\-_.·]/g, "")
    .toUpperCase();
  return CODE_SHAPE.test(code) ? code : null;
}

/**
 * El código que hay que guardar tras esta visita, o null si la cookie no se
 * toca. Gana el último enlace con forma válida; una dirección sin enlace, o con
 * uno raro, no borra el que ya había.
 */
export function nextReferral(url: URL, current: string | null): string | null {
  const code = normalize(url.searchParams.get(REF_PARAM));
  return code && code !== current ? code : null;
}

/** El código de la cookie; vacía o con algo que no tiene forma de código, no hay referido. */
export function readRefCookie(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return normalize(decodeURIComponent(raw));
  } catch {
    return null;
  }
}
