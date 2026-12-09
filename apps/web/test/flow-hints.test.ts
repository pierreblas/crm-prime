/**
 * Sugerencias del editor de flujos: salidas sin conectar que terminan el flujo
 * sin responder. No son avisos (esos impiden activar el flujo): dejar «en otro
 * caso» sin conectar puede ser a propósito, pero hay que verlo. Un cliente
 * tenía la Condición con otra frase y «en otro caso» suelto: su flujo no
 * mandaba nada y no sabía por qué.
 *
 *   npm run test:flowhints --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Edge, Node } from "@xyflow/react";
import { computeHints, computeIssues } from "../src/features/flows/flowGraph";

const node = (id: string, type: string, data: Record<string, unknown> = {}): Node => ({ id, type, position: { x: 0, y: 0 }, data });
const edge = (source: string, target: string, sourceHandle: string | null = null): Edge => ({ id: `${source}-${target}-${sourceHandle}`, source, target, sourceHandle });
const condition = node("c", "condition", {
  branches: [{ id: "b1", label: "flujo 1", keywords: [], match: "all", rules: [{ id: "r", field: "message", op: "contains", value: "hola" }] }],
});

test("«en otro caso» sin conectar: sugerencia en la Condición, sin bloquear el flujo", () => {
  const nodes = [node("start", "start"), condition, node("m", "sendMessage", { text: "Hola" })];
  const edges = [edge("start", "c"), edge("c", "m", "b1")];
  const hints = computeHints(nodes, edges).get("c") ?? [];
  assert.equal(hints.length, 1);
  assert.match(hints[0]!, /«En otro caso» no tiene nada conectado/);
  assert.equal(computeIssues(nodes, edges).has("c"), false, "no es un aviso: el flujo se puede activar");
});

test("con «en otro caso» conectado, nada que sugerir", () => {
  const nodes = [node("start", "start"), condition, node("m", "sendMessage", { text: "Hola" }), node("o", "sendMessage", { text: "Otro" })];
  assert.equal(computeHints(nodes, [edge("start", "c"), edge("c", "m", "b1"), edge("c", "o", "else")]).has("c"), false);
});

test("botones que no llevan a nada (y sin «otra respuesta»): la sugerencia los nombra", () => {
  const b = node("b", "buttons", { text: "¿Qué buscas?", buttons: [{ id: "p", title: "Precios" }, { id: "s", title: "Soporte" }, { id: "h", title: "Horario" }] });
  const nodes = [node("start", "start"), b, node("pp", "sendMessage", { text: "Lista" })];
  const hints = computeHints(nodes, [edge("start", "b"), edge("b", "pp", "p")]).get("b") ?? [];
  assert.equal(hints.length, 1);
  assert.match(hints[0]!, /«Soporte» y «Horario»/);
  // Con «otra respuesta» conectada, los botones sueltos van por ahí: no terminan el flujo.
  const withElse = computeHints([...nodes, node("e", "sendMessage", { text: "?" })], [edge("start", "b"), edge("b", "pp", "p"), edge("b", "e", "else")]);
  assert.equal(withElse.has("b"), false);
});

test("una variante de «Dividir al azar» sin conectar también se sugiere", () => {
  const s = node("s", "split", { splits: [{ id: "a", label: "A", weight: 50 }, { id: "bb", label: "B", weight: 50 }] });
  const hints = computeHints([node("start", "start"), s, node("m", "sendMessage", { text: "A" })], [edge("start", "s"), edge("s", "m", "a")]).get("s") ?? [];
  assert.match(hints[0] ?? "", /variante «B»/);
});

test("un bloque al que no se llega desde Inicio no suma sugerencias (ya tiene su aviso)", () => {
  assert.equal(computeHints([node("start", "start"), condition], []).has("c"), false);
});

test("«si no responde» con tiempo pero sin conectar: sugerencia; conectado, nada", () => {
  const q = node("q", "askQuestion", { text: "¿Tu correo?", variable: "correo", noReplyValue: 2, noReplyUnit: "hours" });
  const m = node("m", "sendMessage", { text: "Gracias" });
  const loose = computeHints([node("start", "start"), q, m], [edge("start", "q"), edge("q", "m")]).get("q") ?? [];
  assert.match(loose.join(" "), /«Si no responde» no tiene nada conectado/);
  const n = node("n", "sendMessage", { text: "¿Sigues ahí?" });
  assert.equal(computeHints([node("start", "start"), q, m, n], [edge("start", "q"), edge("q", "m"), edge("q", "n", "timeout")]).has("q"), false);
});
