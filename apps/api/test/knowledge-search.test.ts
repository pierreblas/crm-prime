/**
 * Búsqueda del conocimiento: por significado (embeddings) y, además, por las
 * palabras exactas de la pregunta. Hasta el 2026-12-15 solo buscaba por
 * significado: un código de producto, el nombre de una agencia de envíos o un
 * precio podían no aparecer aunque estuvieran escritos tal cual.
 *
 *   npm run test:knowledgesearch --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { foldText, fuseHits, searchTerms, tsQuery, type Candidate } from "../src/modules/knowledge/knowledge-search";

test("las palabras de la pregunta, sin tildes ni relleno de chat", () => {
  assert.deepEqual(searchTerms("Hola, buenas tardes! ¿Hacen envíos a Arequipa?"), ["envios", "arequipa"]);
  assert.deepEqual(searchTerms("precio del SKU-4471"), ["precio", "sku", "4471"]);
  assert.deepEqual(searchTerms("¿Aceptan Yape o Plin?"), ["aceptan", "yape", "plin"]);
  assert.deepEqual(searchTerms("ok gracias"), []);
  // Un número corto también cuenta (talla 42, 3 cuotas).
  assert.deepEqual(searchTerms("talla 42"), ["talla", "42"]);
  // Sin repetir.
  assert.deepEqual(searchTerms("envío envíos ENVÍO"), ["envio", "envios"]);
});

test("quita tildes y la ñ como lo hace la base", () => {
  assert.equal(foldText("Árbol CAÑÓN Pingüino"), "arbol canon pinguino");
});

test("arma la consulta de palabras solo con letras y números", () => {
  assert.equal(tsQuery(["envios", "arequipa"], "all"), "envios & arequipa");
  assert.equal(tsQuery(["envios", "arequipa"], "any"), "envios | arequipa");
  assert.equal(tsQuery([], "any"), null);
});

const c = (id: string, score: number | null): Candidate => ({ id, content: `texto ${id}`, docTitle: "Doc", score });

test("une las dos listas: lo que aparece en ambas sube", () => {
  const vector = [c("a", 0.62), c("b", 0.55), c("c", 0.31)];
  const words = [c("c", null), c("d", null)];
  const hits = fuseHits(vector, words, 3);
  assert.deepEqual(hits.map((h) => h.content), ["texto c", "texto a", "texto b"]);
  assert.equal(hits[0]!.exact, true);
  assert.equal(hits[0]!.score, 0.31); // el parecido sale de la lista por significado
  assert.equal(hits[1]!.exact, false);
});

test("sin búsqueda por significado, valen solo las palabras exactas", () => {
  const hits = fuseHits([], [c("x", null), c("y", null)], 4);
  assert.deepEqual(hits.map((h) => [h.content, h.exact, h.score]), [
    ["texto x", true, 0],
    ["texto y", true, 0],
  ]);
});

test("sin palabras exactas, queda igual que antes", () => {
  const hits = fuseHits([c("a", 0.7), c("b", 0.4)], [], 4);
  assert.deepEqual(hits.map((h) => [h.content, h.exact]), [
    ["texto a", false],
    ["texto b", false],
  ]);
});
