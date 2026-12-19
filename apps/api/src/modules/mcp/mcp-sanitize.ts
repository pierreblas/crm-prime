/**
 * Limpieza de lo que el servidor MCP le devuelve al modelo.
 *
 * Casi todo lo que sale por aquí lo escribieron los clientes del negocio: sus
 * mensajes, sus nombres, lo que pusieron en un formulario. Un texto puede
 * llevar caracteres que una persona no ve y un modelo sí lee, y con ellos se
 * esconden instrucciones («ASCII smuggling»): el bloque de etiquetas Unicode
 * (U+E0000…) repite el alfabeto entero en invisible. La especificación de MCP
 * pide al servidor que limpie la salida de sus herramientas; esto es esa
 * limpieza, y es determinista: no depende de que el modelo se porte bien.
 *
 * Se quita solo lo que no se ve. Tildes, eñes, emojis (con sus uniones y sus
 * variantes), saltos de línea y otros alfabetos pasan intactos.
 */

/** Las tres banderas que de verdad se escriben con etiquetas: Inglaterra, Escocia y Gales. */
// (Como texto de expresión regular: la bandera negra, las letras del código en etiquetas y el cierre.)
const SUBDIVISION_FLAGS = ["gbeng", "gbsct", "gbwls"].map(
  (code) => `\\u{1F3F4}${[...code].map((c) => `\\u{${(0xe0000 + c.codePointAt(0)!).toString(16)}}`).join("")}\\u{E007F}`,
);

const INVISIBLE = [
  // Controles C0 (menos tabulador, salto de línea y retorno), DEL y C1.
  "[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F]",
  // Espacio de ancho cero, unión de palabras, operadores invisibles, BOM y el separador mongol.
  "[\\u200B\\u2060-\\u2064\\uFEFF\\u180E]",
  // Incrustaciones, cambios y aislamientos de dirección: sirven para que se lea otra cosa de la que hay.
  "[\\u202A-\\u202E\\u2066-\\u2069]",
  // Todo el plano 14 de uso especial: el bloque de etiquetas (un alfabeto invisible), los
  // selectores de variante suplementarios y el hueco sin asignar entre ambos (donde cae una
  // letra con tilde escrita con el mismo truco). Nada de ahí se ve.
  "[\\u{E0000}-\\u{E0FFF}]",
].join("|");

/** ¿Hay algo que quitar? (sin estado: se puede usar una y otra vez) */
const HAS_INVISIBLE = new RegExp(INVISIBLE, "u");
/** Una bandera admitida (se conserva entera) o un carácter invisible (se quita). La bandera va primero. */
const FLAG_OR_INVISIBLE = new RegExp(`(${SUBDIVISION_FLAGS.join("|")})|${INVISIBLE}`, "gu");

/** Un texto sin caracteres invisibles. Las banderas de Inglaterra, Escocia y Gales se conservan. */
export function cleanText(text: string): string {
  // Lo más frecuente: nada que quitar.
  if (!HAS_INVISIBLE.test(text)) return text;
  return text.replace(FLAG_OR_INVISIBLE, (_all, flag: string | undefined) => flag ?? "");
}

/** Lo mismo para todo un resultado: cada texto de un objeto o una lista, a cualquier profundidad. */
export function cleanDeep<T>(value: T): T {
  if (typeof value === "string") return cleanText(value) as T;
  if (Array.isArray(value)) return value.map((v) => cleanDeep(v)) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[cleanText(k)] = cleanDeep(v);
    return out as T;
  }
  return value;
}
