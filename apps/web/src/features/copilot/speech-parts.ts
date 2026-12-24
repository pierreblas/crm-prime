/**
 * Lo que el Copiloto dice en voz alta, en partes, para que empiece a sonar
 * antes. La voz tarda en llegar según lo largo que sea lo que tiene que decir,
 * así que la primera parte se pide corta (llega enseguida) y, mientras suena,
 * llega la siguiente. Cada parte se comprueba igual que una respuesta entera.
 *
 * Se corta donde al hablar hay una pausa: al acabar una frase, en dos puntos o
 * punto y coma y, solo si no hay otra, en una coma. Nunca a media abreviatura,
 * cifra o paréntesis. Lo corto se dice entero.
 */

/** Lo mínimo de la primera parte: unos tres segundos de voz, lo que tarda en llegar la siguiente. */
const FIRST_MIN = 40;
/** Hasta aquí se busca dónde cortar la primera parte: más larga, ya tarda en empezar a sonar. */
const FIRST_MAX = 110;
/** Lo mínimo de las demás: por menos no merece pedirlas aparte. */
const REST_MIN = 24;
/** Partes como mucho, por larga que sea la respuesta. */
const MAX_PARTS = 4;

/** Un punto que no acaba la frase: «Sr. Pérez», «p. ej.», «aprox. 20», «S.A.C.». */
const ABBREVIATION =
  /(?:^|[\s(¿¡])(?:sr|sra|srta|dr|dra|ing|lic|av|avda|núm|num|nro|no|tel|art|aprox|etc|ej|p|pág|pag|vs|mr|mrs|ms|st|inc|ltd|co|corp|e\.?g|i\.?e|a\.?m|p\.?m|ee|uu|s\.?a|s\.?a\.?c|s\.?r\.?l)\.$/i;

/** Dónde se puede cortar `text`: `at` es donde empezaría la parte siguiente; `strong`, si la pausa es clara. */
function cuts(text: string): { at: number; strong: boolean }[] {
  const out: { at: number; strong: boolean }[] = [];
  // Un final de frase (su signo, un espacio y algo que empieza otra), o dos puntos, punto y coma o coma con su espacio.
  const pause = /([.!?…]+["»”)]?\s+(?=[\p{Lu}\d¿¡"«“(]))|([:;]\s+)|(,\s+)/gu;
  for (let m = pause.exec(text); m; m = pause.exec(text)) {
    const at = m.index + m[0].length;
    const before = text.slice(0, at).trimEnd();
    // Dentro de un paréntesis no se corta.
    if ((before.match(/\(/g) ?? []).length > (before.match(/\)/g) ?? []).length) continue;
    if (m[1]) {
      if (ABBREVIATION.test(before)) continue;
      // «el 3. 5 de ellos…» puede ser una lista o un número mal escrito.
      if (/\d\.$/.test(before) && /^\d/.test(text.slice(at))) continue;
    }
    out.push({ at, strong: !m[3] });
  }
  return out;
}

const head = (text: string, at: number) => text.slice(0, at).trimEnd();

export function speechParts(text: string): string[] {
  const said = text.replace(/\s+/g, " ").trim();
  if (!said) return [];

  // La primera parte: lo más corta que dé tiempo a que llegue la siguiente.
  const fits = cuts(said).filter((c) => head(said, c.at).length >= FIRST_MIN && said.length - c.at >= REST_MIN);
  const clear = fits.find((c) => c.strong);
  let first = clear;
  // Una coma solo vale si, sin ella, lo primero que suena sería largo.
  if ((clear ? head(said, clear.at).length : said.length) > FIRST_MAX) {
    first = fits.find((c) => !c.strong && head(said, c.at).length <= FIRST_MAX) ?? clear;
  }
  if (!first) return [said];
  const parts = [head(said, first.at)];
  let rest = said.slice(first.at);

  // Las siguientes, lo más largas que quepan en lo que dura la anterior sonando: la voz llega
  // varias veces más rápido de lo que se dice, así que da tiempo a unas tres veces su largo.
  while (parts.length < MAX_PARTS - 1) {
    const room = 3 * parts[parts.length - 1].length - 30;
    if (rest.length <= room) break;
    const ok = cuts(rest).filter((c) => head(rest, c.at).length >= REST_MIN && rest.length - c.at >= REST_MIN);
    const inRoom = ok.filter((c) => head(rest, c.at).length <= room);
    // La última pausa clara que quepa; si no, la última coma; y si nada cabe, la primera que haya.
    const cut = inRoom.filter((c) => c.strong).pop() ?? inRoom.pop() ?? ok[0];
    if (!cut) break;
    parts.push(head(rest, cut.at));
    rest = rest.slice(cut.at);
  }
  parts.push(rest);
  return parts;
}
