/**
 * «Probar el flujo»: el simulador del editor recorre el flujo (también sin
 * guardar) sin mandar nada por WhatsApp ni tocar datos. Decide con las mismas
 * reglas que el motor (@crm/shared) y avisa de lo que en un chat real no
 * pasaría (que el mensaje no arranque el flujo, que termine sin responder).
 *
 *   npm run test:flowsim --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Edge, Node } from "@xyflow/react";
import type { FlowTrigger } from "@crm/shared";
import { simChooseBranch, simNoReply, simReply, simStart, type SimGraph } from "../src/features/flows/flowSimulator";

const node = (id: string, type: string, data: Record<string, unknown> = {}): Node => ({ id, type, position: { x: 0, y: 0 }, data });
const edge = (source: string, target: string, sourceHandle: string | null = null): Edge => ({ id: `${source}-${target}-${sourceHandle}`, source, target, sourceHandle });
const keyword = (...keywords: string[]): FlowTrigger[] => [{ id: "t", type: "keyword", keywords, config: {} as never, conditions: { match: "all", rules: [] }, delayMin: 0, activeHours: null }];
const graph = (nodes: Node[], edges: Edge[], triggers = keyword("hola")): SimGraph => ({ name: "Prueba", nodes: [node("start", "start"), ...nodes], edges, triggers });
const contact = { name: "Ana", phone: "+51999111222" };
const texts = (lines: { from: string; text: string }[], from: string) => lines.filter((l) => l.from === from).map((l) => l.text);

test("el caso del cliente: avisa que arranca y que termina sin responder, y dónde", () => {
  const g = graph(
    [node("c", "condition", { branches: [{ id: "b1", label: "flujo 1", keywords: [], match: "all", rules: [{ id: "r", field: "message", op: "contains", value: "¡Hola! Quiero conocer" }] }] }), node("m", "sendMessage", { text: "Bienvenido" })],
    [edge("start", "c"), edge("c", "m", "b1")],
    keyword("¡Hola! Deseo información de MUNA VITAL"),
  );
  const s = simStart(g, contact, "¡Hola! Deseo información de MUNA VITAL");
  const info = texts(s.lines, "info").join("\n");
  assert.match(info, /Arranca: coincide con la palabra clave «¡Hola! Deseo información de MUNA VITAL»/);
  assert.match(info, /Terminó sin responder al cliente: «en otro caso» de la condición no tiene nada conectado/);
  assert.deepEqual(texts(s.lines, "bot"), []);
  assert.equal(s.done, true);
});

test("si el mensaje no coincide con ninguna palabra clave, lo dice (y prueba igual)", () => {
  const s = simStart(graph([node("m", "sendMessage", { text: "Hola {{nombre}}" })], [edge("start", "m")], keyword("promo", "muna vital")), contact, "quiero información");
  assert.match(texts(s.lines, "info").join("\n"), /no coincide con ninguna palabra clave del flujo \(«promo», «muna vital»\)/);
  assert.deepEqual(texts(s.lines, "bot"), ["Hola Ana"], "las variables del contacto también");
});

test("botones: enseña las opciones y sigue por la elegida (por título, sin signos, o por número)", () => {
  const g = graph(
    [node("b", "buttons", { text: "¿Qué buscas?", buttons: [{ id: "p", title: "Precios" }, { id: "s", title: "Soporte" }] }), node("pp", "sendMessage", { text: "Lista de precios" }), node("ss", "sendMessage", { text: "Te ayudo" })],
    [edge("start", "b"), edge("b", "pp", "p"), edge("b", "ss", "s")],
  );
  const s = simStart(g, contact, "hola");
  const menu = s.lines.at(-1) as { options?: { title: string }[] };
  assert.deepEqual(menu.options?.map((o) => o.title), ["Precios", "Soporte"]);
  assert.deepEqual(texts(simReply(g, s, "precios!").lines, "bot").at(-1), "Lista de precios");
  assert.deepEqual(texts(simReply(g, s, "2").lines, "bot").at(-1), "Te ayudo");
});

test("un texto que no es opción, sin «otra respuesta», no avanza y lo explica", () => {
  const g = graph([node("b", "buttons", { text: "¿Qué buscas?", buttons: [{ id: "p", title: "Precios" }] }), node("pp", "sendMessage", { text: "Lista" })], [edge("start", "b"), edge("b", "pp", "p")]);
  const s = simReply(g, simStart(g, contact, "hola"), "¿hacen envíos?");
  assert.equal(s.wait?.nodeId, "b");
  assert.match(texts(s.lines, "info").at(-1)!, /no es una opción/);
});

test("preguntar con validación: repite si no vale y guarda la variable cuando vale", () => {
  const g = graph(
    [node("q", "askQuestion", { text: "¿Tu correo?", variable: "correo", validate: "email", maxRetries: 2 }), node("m", "sendMessage", { text: "Gracias, {{correo}}" })],
    [edge("start", "q"), edge("q", "m")],
  );
  let s = simStart(g, contact, "hola");
  s = simReply(g, s, "no sé");
  assert.equal(texts(s.lines, "bot").at(-1), "Ese correo no parece válido. ¿Me lo escribes de nuevo?");
  s = simReply(g, s, "ANA@acme.com");
  assert.equal(texts(s.lines, "bot").at(-1), "Gracias, ana@acme.com");
  assert.equal(s.done, true);
});

test("una condición sobre datos que la prueba no tiene (etiqueta, etapa…) pregunta qué rama seguir", () => {
  const g = graph(
    [node("c", "condition", { branches: [{ id: "vip", label: "VIP", keywords: [], match: "all", rules: [{ id: "r", field: "tag", op: "is", value: "VIP" }] }] }), node("v", "sendMessage", { text: "Hola VIP" }), node("o", "sendMessage", { text: "Hola" })],
    [edge("start", "c"), edge("c", "v", "vip"), edge("c", "o", "else")],
  );
  const s = simStart(g, contact, "hola");
  assert.equal(s.wait?.kind, "branch");
  assert.deepEqual(s.wait?.branches?.map((b) => b.label), ["VIP", "En otro caso"]);
  assert.equal(texts(simChooseBranch(g, s, "else").lines, "bot").at(-1), "Hola");
});

test("acciones, esperas y llamadas se cuentan sin hacerse; pasar a una persona termina la prueba", () => {
  const g = graph(
    [node("t", "action", { action: "tag", tag: "Interesado" }), node("d", "delay", { delayValue: 5, delayUnit: "minutes" }), node("h", "http", { method: "GET", url: "https://api.x.com" }), node("p", "action", { action: "handoff" })],
    [edge("start", "t"), edge("t", "d"), edge("d", "h"), edge("h", "p")],
  );
  const s = simStart(g, contact, "hola");
  const info = texts(s.lines, "info").join("\n");
  assert.match(info, /Pondría la etiqueta «Interesado»/);
  assert.match(info, /Esperaría 5 min/);
  assert.match(info, /Llamaría a GET https:\/\/api\.x\.com/);
  assert.match(info, /Pasaría a una persona del equipo/);
  assert.equal(s.done, true);
});

test("«si no responde»: un botón para simularlo, que sigue por esa salida", () => {
  const g = graph(
    [node("b", "buttons", { text: "¿Te interesa?", buttons: [{ id: "y", title: "Sí" }], noReplyValue: 2, noReplyUnit: "hours" }), node("n", "sendMessage", { text: "¿Sigues ahí?" })],
    [edge("start", "b"), edge("b", "n", "timeout")],
  );
  const s = simStart(g, contact, "hola");
  assert.equal(s.wait?.noReply, "2 h");
  assert.equal(texts(simNoReply(g, s).lines, "bot").at(-1), "¿Sigues ahí?");
});

test("«Agendar cita»: horarios de ejemplo (la prueba no mira la agenda) y, al elegir, sigue por «reservó» con {{cita}}", () => {
  const g = graph(
    [node("b", "booking", { serviceId: "svc", text: "¿Qué horario te queda mejor?" }), node("ok", "sendMessage", { text: "Listo: {{cita}}" }), node("no", "sendMessage", { text: "Sin horarios" })],
    [edge("start", "b"), edge("b", "ok"), edge("b", "no", "none")],
  );
  const s = simStart(g, contact, "hola", { serviceName: () => "Limpieza dental" });
  assert.match(texts(s.lines, "info").join("\n"), /Ofrecería los próximos horarios libres de «Limpieza dental»/);
  const menu = s.lines.at(-1) as { options?: { title: string }[] };
  assert.equal(menu.options?.length, 3);
  const after = simReply(g, s, "1");
  assert.match(texts(after.lines, "info").join("\n"), /Reservaría/);
  assert.match(texts(after.lines, "bot").at(-1)!, /^Listo: .*ejemplo/);
});
