/**
 * Las partes de la búsqueda del conocimiento que no tocan la base.
 *
 * Se busca de dos formas y se juntan los resultados:
 * - Por significado (embeddings): «¿llegan a provincia?» encuentra el texto de
 *   «envíos a todo el Perú» aunque no compartan palabras.
 * - Por las palabras exactas: un código de producto, el nombre de una agencia
 *   o un precio, que la búsqueda por significado a veces pasa por alto.
 */

export interface Candidate {
  id: string;
  content: string;
  docTitle: string;
  /** Parecido por significado (0 a 1); null si solo vino por las palabras. */
  score: number | null;
}

export interface FusedHit {
  content: string;
  docTitle: string;
  /** Parecido por significado; 0 si no se pudo medir. */
  score: number;
  /** Comparte palabras exactas con la pregunta. */
  exact: boolean;
}

// Saludos, relleno de chat y palabras vacías: no ayudan a encontrar nada.
const FILLER = new Set(
  (
    "hola holi buenas buenos buen dia dias tardes noches gracias favor porfa porfavor saludos alo hello hi " +
    "por para con sin que como cual cuales cuanto cuanta cuantos cuantas donde cuando quien quienes " +
    "del los las una uno unos unas este esta esto estos estas eso esa ese esos esas son hay sus mis tus " +
    "tiene tienen tienes tengo hacen hace haces hago quiero quisiera queria necesito puedo pueden puede podria podrian " +
    "saber info informacion mas muy pero porque tambien ustedes usted vos ok okey listo bueno dale " +
    "the and you"
  ).split(" "),
);

/** Minúsculas y sin tildes; la ñ queda como n. La consulta SQL hace lo mismo con translate(). */
export function foldText(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Lo que la base reemplaza en el texto guardado para que coincida con foldText. */
export const SQL_FOLD_FROM = "áéíóúüàèìòùâêîôûäëïöñ";
export const SQL_FOLD_TO = "aeiouuaeiouaeiouaeion";

/** Las palabras de la pregunta que vale la pena buscar tal cual, en orden y sin repetir. */
export function searchTerms(query: string): string[] {
  const out: string[] = [];
  for (const word of foldText(query).split(/[^a-z0-9]+/)) {
    if (!word || out.includes(word) || FILLER.has(word)) continue;
    const hasDigit = /\d/.test(word);
    if (word.length < (hasDigit ? 1 : 3)) continue;
    out.push(word);
    if (out.length === 12) break;
  }
  return out;
}

/** La consulta de palabras para Postgres: todas (`all`) o cualquiera (`any`). Null si no hay qué buscar. */
export function tsQuery(terms: string[], mode: "all" | "any"): string | null {
  const safe = terms.filter((t) => /^[a-z0-9]+$/.test(t));
  return safe.length ? safe.join(mode === "all" ? " & " : " | ") : null;
}

/**
 * Junta las dos listas (fusión por posición, «reciprocal rank fusion»): lo que
 * aparece arriba en las dos sube; lo que solo está en una conserva su orden.
 */
export function fuseHits(vector: Candidate[], words: Candidate[], topK: number): FusedHit[] {
  const K = 60;
  const byId = new Map<string, { c: Candidate; fused: number; exact: boolean; order: number }>();
  let order = 0;
  const add = (list: Candidate[], exact: boolean) =>
    list.forEach((c, i) => {
      const prev = byId.get(c.id);
      const part = 1 / (K + i + 1);
      if (prev) {
        prev.fused += part;
        prev.exact ||= exact;
        if (prev.c.score === null && c.score !== null) prev.c = { ...prev.c, score: c.score };
      } else {
        byId.set(c.id, { c, fused: part, exact, order: order++ });
      }
    });
  add(vector, false);
  add(words, true);
  return [...byId.values()]
    .sort((a, b) => b.fused - a.fused || (b.c.score ?? -1) - (a.c.score ?? -1) || a.order - b.order)
    .slice(0, topK)
    .map(({ c, exact }) => ({ content: c.content, docTitle: c.docTitle, score: c.score ?? 0, exact }));
}
