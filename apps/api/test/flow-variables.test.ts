/**
 * Variables en los textos de un flujo. Sin base de datos.
 *
 * «Hola {{nombre}}» salía vacío salvo que antes se lo preguntaras: ahora el
 * nombre, el teléfono y los campos del contacto están siempre. Y el bloque
 * «Guardar variable» crea una variable sin preguntar nada.
 *
 *   npm run test:flowvars --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { edge, keyword, node, setup } from "./flow-harness";

const flow = (nodes: ReturnType<typeof node>[], edges: ReturnType<typeof edge>[]) => [{ id: "f", name: "Variables", triggers: keyword("hola"), nodes: [node("start", "start"), ...nodes], edges }];

test("{{nombre}}, {{telefono}} y los campos del contacto salen sin haberlos preguntado", async () => {
  const t = setup(flow([node("m", "sendMessage", { text: "Hola {{nombre}}, te escribo al {{telefono}} por {{empresa}}." })], [edge("start", "m")]), {
    contact: { name: "Ana Paredes", metadata: { empresa: "Acme" } },
  });
  await t.says("hola");
  assert.deepEqual(t.sent, ["Hola Ana Paredes, te escribo al +51999999999 por Acme."]);
});

test("sin nombre en la ficha, {{nombre}} queda vacío (como cualquier variable sin valor)", async () => {
  const t = setup(flow([node("m", "sendMessage", { text: "Hola {{nombre}}!" })], [edge("start", "m")]), { contact: { name: null } });
  await t.says("hola");
  assert.deepEqual(t.sent, ["Hola !"]);
});

test("una variable del flujo con el mismo nombre manda sobre la del contacto", async () => {
  const t = setup(flow([node("q", "askQuestion", { text: "¿Cómo te llamas?", variable: "nombre" }), node("m", "sendMessage", { text: "Encantado, {{nombre}}" })], [edge("start", "q"), edge("q", "m")]), {
    contact: { name: "Ana" },
  });
  await t.says("hola");
  await t.says("Anita");
  assert.deepEqual(t.sent, ["¿Cómo te llamas?", "Encantado, Anita"]);
});

test("las del contacto no se guardan en la sesión: siempre se leen frescas de la ficha", async () => {
  const t = setup(flow([node("q", "askQuestion", { text: "¿Algo más?", variable: "extra" })], [edge("start", "q")]), { contact: { name: "Ana" } });
  await t.says("hola");
  assert.deepEqual(Object.keys(t.session()?.variables ?? {}), []);
});

test("«Guardar variable» crea una variable con un texto que admite otras variables", async () => {
  const t = setup(
    flow(
      [node("v", "setVar", { variable: "saludo", value: "Hola {{nombre}}" }), node("m", "sendMessage", { text: "{{saludo}}, ¿en qué te ayudo?" })],
      [edge("start", "v"), edge("v", "m")],
    ),
    { contact: { name: "Ana" } },
  );
  await t.says("hola");
  assert.deepEqual(t.sent, ["Hola Ana, ¿en qué te ayudo?"]);
});
