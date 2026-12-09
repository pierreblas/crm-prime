/**
 * Sin tildes, en minúsculas, espacios colapsados. Para comparar lo que escribe
 * el cliente con lo que configuró la empresa: «Información», «informacion» e
 * «INFORMACIÓN » son lo mismo.
 */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Como `fold`, y además sin signos ni emojis: solo letras y números separados
 * por un espacio. «¡Hola! Deseo información, por favor» y «Hola deseo
 * informacion por favor» son lo mismo. Para las palabras clave y las
 * condiciones sobre el mensaje: el cliente no escribe los signos igual que la
 * empresa (o edita el texto del anuncio).
 */
export function foldWords(s: string): string {
  return fold(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** ¿`text` contiene `keyword`, sin mirar tildes, mayúsculas ni signos? Una palabra clave hecha solo de emojis o signos se busca tal cual. */
export function containsLoosely(text: string, keyword: string): boolean {
  const k = foldWords(keyword);
  if (k) return foldWords(text).includes(k);
  const raw = fold(keyword);
  return !!raw && fold(text).includes(raw);
}

/** ¿Empieza `text` por `prefix`, sin mirar tildes, mayúsculas ni signos? */
export function startsLoosely(text: string, prefix: string): boolean {
  const k = foldWords(prefix);
  if (k) return foldWords(text).startsWith(k);
  const raw = fold(prefix);
  return !!raw && fold(text).startsWith(raw);
}

/** ¿Son el mismo texto, sin mirar tildes, mayúsculas ni signos? («Sí!» y «sí»). */
export function equalsLoosely(a: string, b: string): boolean {
  const x = foldWords(a);
  const y = foldWords(b);
  return x || y ? x === y : fold(a) === fold(b);
}

/**
 * Pone los valores en «Hola {{nombre}}». Primero las variables del flujo y,
 * si no hay, las de reserva (las del contacto). Lo que no existe queda vacío.
 */
export function interpolateVars(text: string | undefined, vars: Record<string, string>, fallback: Record<string, string> = {}): string {
  if (!text) return "";
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => vars[k] ?? fallback[k] ?? "");
}

/** Lo que «Preguntar y guardar» puede exigir de la respuesta. */
export type AnswerKind = "any" | "phone" | "email" | "number" | "regex";

/** ¿La respuesta pasa la validación? Devuelve el valor normalizado (el correo en minúsculas, el número en cifras…). */
export function validateFlowAnswer(kind: AnswerKind | undefined, pattern: string | undefined, text: string): { ok: boolean; value: string } {
  const k = kind ?? "any";
  const t = text.trim();
  if (k === "any") return { ok: true, value: t };
  if (!t) return { ok: false, value: t };
  if (k === "phone") {
    const digits = t.replace(/[^\d+]/g, "");
    return { ok: digits.replace(/\D/g, "").length >= 7, value: digits };
  }
  if (k === "email") {
    const m = t.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/);
    return { ok: !!m, value: m ? m[0].toLowerCase() : t };
  }
  if (k === "number") {
    const m = t.replace(/\s/g, "").replace(",", ".").match(/-?\d+(\.\d+)?/);
    return { ok: !!m, value: m ? m[0] : t };
  }
  try {
    return { ok: new RegExp(pattern ?? "", "i").test(t), value: t };
  } catch {
    return { ok: true, value: t };
  }
}

/** Qué se le dice al cliente cuando su respuesta no pasa la validación (si el bloque no trae su propio texto). */
export const FLOW_RETRY_TEXT: Record<AnswerKind, string> = {
  phone: "No reconocí un número de teléfono. ¿Me lo escribes con código de país? (ej. +51 999 999 999)",
  email: "Ese correo no parece válido. ¿Me lo escribes de nuevo?",
  number: "Necesito un número. ¿Me lo escribes en cifras?",
  regex: "No entendí tu respuesta. ¿Me la repites?",
  any: "No entendí tu respuesta. ¿Me la repites?",
};
