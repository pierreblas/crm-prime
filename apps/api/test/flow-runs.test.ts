/**
 * Registro de cada arranque de un flujo: quién entró, cómo terminó y dónde se
 * quedó. De ahí salen sus números. Sin base de datos.
 *
 *   npm run test:flowruns --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { edge, keyword, node, setup, tagged } from "./flow-harness";

const menu = [{
  id: "f", name: "Menú", triggers: keyword("hola"),
  nodes: [node("start", "start"), node("b", "buttons", { text: "¿Qué buscas?", buttons: [{ id: "p", title: "Precios" }, { id: "h", title: "Hablar con alguien" }] }), node("pp", "sendMessage", { text: "Lista" }), node("hh", "action", { action: "handoff" })],
  edges: [edge("start", "b"), edge("b", "pp", "p"), edge("b", "hh", "h")],
}];

test("arranca: queda registrado esperando en el bloque; al contestar, terminado donde terminó", async () => {
  const t = setup(menu);
  await t.says("hola");
  assert.equal(t.runs.length, 1);
  assert.equal(t.runs[0]!.flowId, "f");
  assert.equal(t.runs[0]!.conversationId, "cv1");
  assert.equal(t.runs[0]!.origin, "customer");
  assert.equal(t.runs[0]!.status, "waiting");
  assert.equal(t.runs[0]!.lastNodeId, "b");
  assert.equal(t.runs[0]!.endedAt, null);
  await t.says("Precios", "p");
  assert.equal(t.runs[0]!.status, "completed");
  assert.equal(t.runs[0]!.lastNodeId, "pp");
  assert.ok(t.runs[0]!.endedAt instanceof Date);
});

test("pasar a una persona o a la IA cuenta aparte, con el motivo", async () => {
  const t = setup(menu);
  await t.says("hola");
  await t.says("Hablar con alguien", "h");
  assert.equal(t.runs[0]!.status, "handed_off");
  assert.equal(t.runs[0]!.lastNodeId, "hh");
  assert.match(t.runs[0]!.note, /pasó a una persona/);
});

test("terminar sin responder al cliente queda como tal, con dónde", async () => {
  const t = setup([{
    id: "f", name: "Anuncio", triggers: keyword("muna"),
    nodes: [node("start", "start"), node("c", "condition", { branches: [{ id: "b1", label: "x", keywords: [], match: "all", rules: [{ id: "r", field: "message", op: "contains", value: "otra" }] }] }), node("m", "sendMessage", { text: "Hola" })],
    edges: [edge("start", "c"), edge("c", "m", "b1")],
  }]);
  await t.says("muna");
  assert.equal(t.runs[0]!.status, "silent");
  assert.equal(t.runs[0]!.lastNodeId, "c");
  assert.match(t.runs[0]!.note, /«en otro caso» de la condición no tiene nada conectado/);
});

test("si un bloque falla, queda detenido con el motivo", async () => {
  const t = setup([{ id: "f", name: "Hola", triggers: keyword("hola"), nodes: [node("start", "start"), node("m", "sendMessage", { text: "Hola" })], edges: [edge("start", "m")] }], {
    sendError: "Fuera de la ventana de 24h",
  });
  await t.says("hola");
  assert.equal(t.runs[0]!.status, "stopped");
  assert.match(t.runs[0]!.note, /Fuera de la ventana de 24h/);
});

test("un esperar queda «esperando» en ese bloque", async () => {
  const t = setup([{
    id: "f", name: "Pausa", triggers: keyword("hola"),
    nodes: [node("start", "start"), node("d", "delay", { delayValue: 5, delayUnit: "minutes" }), node("m", "sendMessage", { text: "Ya" })],
    edges: [edge("start", "d"), edge("d", "m")],
  }]);
  await t.says("hola");
  assert.equal(t.runs[0]!.status, "waiting");
  assert.equal(t.runs[0]!.lastNodeId, "d");
});

test("el que arranca un evento se registra como tal", async () => {
  const t = setup([{ ...menu[0]!, triggers: tagged() }]);
  await t.engine.runFlowForContact("f", "ct1");
  assert.equal(t.runs[0]!.origin, "event");
});
