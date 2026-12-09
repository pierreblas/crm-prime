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
