/**
 * Organizar el Panel: mover un bloque antes o después, ocultarlo y volver a
 * mostrarlo, y que lo guardado en el navegador no rompa nada.
 *
 *   npm run test:panellayout --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { BLOCKS, DEFAULT_LAYOUT, hiddenBlocks, isDefaultLayout, moveBlock, readLayout, toggleBlock, visibleBlocks } from "../src/features/dashboard/panel-layout";

test("de fábrica: los nueve bloques a la vista, anuncios el segundo", () => {
  assert.equal(BLOCKS.length, 9);
  assert.deepEqual(visibleBlocks(DEFAULT_LAYOUT).slice(0, 2), ["activity", "ads"]);
  assert.equal(isDefaultLayout(DEFAULT_LAYOUT), true);
});

test("mover un bloque lo cambia de puesto con su vecino; en los extremos no pasa nada", () => {
  const up = moveBlock(DEFAULT_LAYOUT, "ads", -1);
  assert.deepEqual(visibleBlocks(up).slice(0, 3), ["ads", "activity", "responders"]);
  assert.equal(moveBlock(up, "ads", -1), up, "ya es el primero");
  assert.equal(moveBlock(DEFAULT_LAYOUT, "team", 1), DEFAULT_LAYOUT, "ya es el último");
  assert.deepEqual(DEFAULT_LAYOUT.order[0], "activity", "no toca el orden de fábrica");
  assert.equal(isDefaultLayout(up), false);
  assert.equal(isDefaultLayout(moveBlock(up, "ads", 1)), true);
});

test("los ocultos no cuentan como puesto al mover", () => {
  const l = toggleBlock(toggleBlock(DEFAULT_LAYOUT, "ads"), "responders"); // quedan: activity, sources, …
  assert.deepEqual(visibleBlocks(l).slice(0, 2), ["activity", "sources"]);
  const moved = moveBlock(l, "sources", -1);
  assert.deepEqual(visibleBlocks(moved).slice(0, 2), ["sources", "activity"], "una pulsación, un puesto");
  assert.deepEqual(hiddenBlocks(moved), ["ads", "responders"]);
});

test("ocultar y volver a mostrar: el bloque recupera su sitio; el último no se puede ocultar", () => {
  const hidden = toggleBlock(DEFAULT_LAYOUT, "funnel");
  assert.equal(visibleBlocks(hidden).includes("funnel"), false);
  assert.deepEqual(visibleBlocks(toggleBlock(hidden, "funnel")), visibleBlocks(DEFAULT_LAYOUT));
  let l = DEFAULT_LAYOUT;
  for (const b of BLOCKS.slice(1)) l = toggleBlock(l, b.id);
  assert.deepEqual(visibleBlocks(l), ["activity"]);
  assert.equal(toggleBlock(l, "activity"), l, "siempre queda uno");
});

test("lo guardado se sanea: sobra lo desconocido y lo nuevo aparece al final", () => {
  assert.deepEqual(readLayout(null), DEFAULT_LAYOUT);
  assert.deepEqual(readLayout("{mal json"), DEFAULT_LAYOUT);
  assert.deepEqual(readLayout(JSON.stringify({ order: "team" })), DEFAULT_LAYOUT);
  const l = readLayout(JSON.stringify({ order: ["team", "bloqueViejo", "ads", "team"], hidden: ["ads", "otro", "ads"] }));
  assert.deepEqual(l.order.slice(0, 2), ["team", "ads"], "lo guardado primero, sin repetidos ni desconocidos");
  assert.equal(l.order.length, 9, "los que no estaban al guardar no se pierden");
  assert.deepEqual(l.order.slice(2, 4), ["activity", "responders"], "y entran en su orden de fábrica");
  assert.deepEqual(l.hidden, ["ads"]);
});
