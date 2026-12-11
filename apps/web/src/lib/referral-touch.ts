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
/** La forma de un código: 6 a 8 letras y números de REFERRAL_CODE_ALPHABET (sin 0, O, 1, I ni L). */
const CODE_SHAPE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6,8}$/;

function normalize(raw: string | null | undefined): string | null {
  const code = raw?.trim().toUpperCase();
  return code && CODE_SHAPE.test(code) ? code : null;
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
