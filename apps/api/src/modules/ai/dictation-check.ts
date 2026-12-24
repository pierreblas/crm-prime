/**
 * ¿Dicen lo mismo dos versiones de un dictado?
 *
 * Al dictado se le pasan los nombres propios de la cuenta (equipo, etapas,
 * etiquetas, clientes) para que los escriba bien. Con un audio poco claro esos
 * nombres se cuelan en el texto: el modelo devuelve uno de ellos, o arma con
 * ellos un pedido entero que nadie dijo. Medido el 23-12-2026 con un audio de
 * fondo de verdad: sin nombres, vacío 10 de 10 veces; con nombres, «Paula
 * Dueña.» 5 de 10, y con una pista de contexto además, «Paula, mueve la
 * oportunidad de Carlos Prueba a la etapa Propuesta enviada…» 5 de 10.
 *
 * Por eso el audio se pasa a texto dos veces, con y sin nombres, y la versión
 * con nombres solo vale si dice lo mismo que la otra: puede cambiar cómo se
 * escribe una palabra («ha ganado» por «a Ganado», «Yon» por «Jhon»), nunca
 * añadir una ni quitar medio pedido.
 */
export function sameSaying(plain: string, named: string): boolean {
  const said = wordsOf(plain);
  const fixed = wordsOf(named);
  if (!said.length || !fixed.length) return false;
  const a = said.join("");
  const b = fixed.join("");
  // De largo parecido: ni un pedido armado a partir de dos palabras, ni un nombre suelto en lugar de una frase.
  if (Math.min(a.length, b.length) / Math.max(a.length, b.length) < 0.7) return false;
  // Cada palabra con nombres tiene que haberse oído también sin ellos: tal cual
  // (aunque partida: «en viada») o escrita parecido. Las de una o dos letras no deciden.
  return fixed.every((w) => w.length < 3 || a.includes(w) || said.some((x) => alike(x, w)));
}

/** Las palabras de un texto, sin mayúsculas, tildes ni puntuación. */
function wordsOf(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/** Dos palabras que pueden ser la misma oída de dos maneras: cambia, como mucho, la mitad de sus letras. */
function alike(a: string, b: string): boolean {
  return 1 - distance(a, b) / Math.max(a.length, b.length) >= 0.5;
}

/** Cuántas letras hay que cambiar, poner o quitar para ir de una palabra a la otra. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}
