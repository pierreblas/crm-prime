/**
 * Salida «si no responde» en preguntas, botones, listas y carruseles. Sin
 * base de datos: el trabajo programado se corre a mano.
 *
 * Antes una pregunta sin contestar no tenía camino propio: a las 24 h se daba
 * por abandonada. Ahora se puede decir «si no contesta en 1 hora, escríbele».
 *
 *   npm run test:flownoanswer --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { edge, keyword, node, setup } from "./flow-harness";

const menu = (withExit = true, extra: Record<string, unknown> = {}) => [{
  id: "f", name: "Menú", triggers: keyword("hola"),
  nodes: [
    node("start", "start"),
    node("b", "buttons", { text: "¿Qué buscas?", buttons: [{ id: "p", title: "Precios" }], noReplyValue: 2, noReplyUnit: "hours", ...extra }),
    node("pp", "sendMessage", { text: "Lista de precios" }),
    node("nudge", "sendMessage", { text: "¿Sigues ahí, {{nombre}}?" }),
  ],
  edges: [edge("start", "b"), edge("b", "pp", "p"), ...(withExit ? [edge("b", "nudge", "timeout")] : [])],
}];

test("al ponerse a esperar, programa «si no responde» para ese tiempo", async () => {
  const t = setup(menu());
  await t.says("hola");
  const job = t.jobs.find((j) => j.name === "answer_timeout");
  assert.ok(job, "queda programado");
  assert.equal(job!.opts.delay, 2 * 3_600_000);
  assert.equal(job!.data.nodeId, "b");
});

test("si no contestó, al vencer sigue por «si no responde»", async () => {
  const t = setup(menu(), { contact: { name: "Ana" } });
  await t.says("hola");
  const job = t.jobs.find((j) => j.name === "answer_timeout")!;
  await t.engine.answerTimeout(job.data as never);
  assert.deepEqual(t.sent, ["¿Qué buscas?", "¿Sigues ahí, Ana?"]);
});

test("si contestó antes, al vencer no hace nada", async () => {
  const t = setup(menu());
  await t.says("hola");
  const job = t.jobs.find((j) => j.name === "answer_timeout")!;
  await t.says("Precios", "p");
  await t.engine.answerTimeout(job.data as never);
  assert.deepEqual(t.sent, ["¿Qué buscas?", "Lista de precios"]);
});

test("sin la salida conectada, o sin tiempo, no se programa nada", async () => {
  const t = setup(menu(false));
  await t.says("hola");
  assert.equal(t.jobs.some((j) => j.name === "answer_timeout"), false);
  const u = setup(menu(true, { noReplyValue: undefined }));
  await u.says("hola");
  assert.equal(u.jobs.some((j) => j.name === "answer_timeout"), false);
});

test("en «Preguntar y guardar», cada vez que repite la pregunta el plazo vuelve a empezar", async () => {
  const t = setup([{
    id: "f", name: "Correo", triggers: keyword("hola"),
    nodes: [node("start", "start"), node("q", "askQuestion", { text: "¿Tu correo?", variable: "correo", validate: "email", maxRetries: 2, noReplyValue: 30, noReplyUnit: "minutes" }), node("n", "sendMessage", { text: "¿Me lo pasas?" })],
    edges: [edge("start", "q"), edge("q", "n", "timeout")],
  }]);
  await t.says("hola");
  const first = t.jobs.filter((j) => j.name === "answer_timeout")[0]!;
  await new Promise((r) => setTimeout(r, 5));
  await t.says("no tengo");
  const timers = t.jobs.filter((j) => j.name === "answer_timeout");
  assert.equal(timers.length, 2, "uno nuevo al repetir la pregunta");
  await t.engine.answerTimeout(first.data as never);
  assert.equal(t.sent.includes("¿Me lo pasas?"), false, "el primero ya no vale: el cliente contestó");
  await t.engine.answerTimeout(timers[1]!.data as never);
  assert.equal(t.sent.at(-1), "¿Me lo pasas?");
});

test("si escribió otra cosa (la contestó la IA), al vencer no le pregunta si sigue ahí", async () => {
  const t = setup(menu());
  await t.says("hola");
  const job = t.jobs.find((j) => j.name === "answer_timeout")!;
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await t.says("¿hacen envíos a Arequipa?"), false, "no es una opción: sigue a la IA");
  await t.engine.answerTimeout(job.data as never);
  assert.deepEqual(t.sent, ["¿Qué buscas?"]);
});
