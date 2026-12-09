/**
 * Lo que le pasó a un cliente con un flujo de anuncios: el disparador tenía la
 * frase del anuncio, la Condición otra frase, y «En otro caso» sin conectar.
 * El flujo arrancaba, no mandaba nada y no quedaba rastro. Sin base de datos:
 * el motor de verdad sobre una base y una mensajería de mentira.
 *
 * Reglas que se comprueban:
 *  - las palabras clave y «el mensaje contiene / es igual / empieza por» no
 *    miran signos («¡ ! ¿ ?», comas, puntos) además de tildes y mayúsculas;
 *    una palabra clave hecha solo de emojis sigue valiendo;
 *  - el título de un botón también se reconoce sin signos («Sí!» es «Sí»);
 *  - si el cliente escribe y el flujo termina en una salida sin conectar sin
 *    haberle respondido nada, queda una nota interna que dice dónde;
 *  - no hay nota si ya le respondió, ni en un flujo que arrancó por un evento.
 *
 *   npm run test:flowkeywords --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { FlowEngineService } from "../src/modules/ai/flow-engine.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CONV = "cv1";
const node = (id: string, type: string, data: Row = {}) => ({ id, type, position: { x: 0, y: 0 }, data });
const edge = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}-${sourceHandle}`, source, target, sourceHandle });
const keyword = (...keywords: string[]) => [{ id: "t1", type: "keyword", keywords, config: {}, conditions: { match: "all", rules: [] }, delayMin: 0, activeHours: null }];
const tagged = () => [{ id: "t1", type: "tag_added", keywords: [], config: { tags: [] }, conditions: { match: "all", rules: [] }, delayMin: 0, activeHours: null }];
const condition = (value: string) =>
  node("c", "condition", { branches: [{ id: "b1", label: "flujo 1", keywords: [], match: "all", rules: [{ id: "r1", field: "message", op: "contains", value }] }] });

function setup(flows: Row[]) {
  const FLOWS = flows.map((f) => ({ isActive: true, channelId: null, updatedAt: new Date(), ...f }));
  const messages: Row[] = [];
  const sessions = new Map<string, Row>();
  const sent: string[] = [];
  const notes: string[] = [];
  let seq = 0;
  const contact = { id: "ct1", orgId: "org1", phone: "+51999999999", name: "Ana", optIn: true, sourceId: null, metadata: null, tags: [] };
  const convo = { id: CONV, orgId: "org1", contactId: contact.id, channelId: null, status: "OPEN", referral: null, assignedAgentId: null, aiMode: "OFF", updatedAt: new Date() };
  const lastOf = (where: Row) => messages.filter((m) => m.conversationId === where.conversationId && (!where.direction || m.direction === where.direction)).at(-1) ?? null;
  const prisma = {
    conversation: { findUnique: async () => ({ ...convo, contact }), findFirst: async () => ({ id: convo.id, channelId: null }) },
    contact: { findUnique: async () => contact },
    deal: { findFirst: async () => null },
    user: { findFirst: async () => ({ id: "admin1" }) },
    message: {
      findFirst: async ({ where }: Row) => (where.id ? (messages.find((m) => m.id === where.id) ?? null) : lastOf(where)),
      count: async ({ where }: Row) => messages.filter((m) => m.conversationId === where.conversationId && (!where.direction || m.direction === where.direction)).length,
    },
    flow: {
      findMany: async ({ where }: Row) => FLOWS.filter((f) => f.isActive && f.triggers.some((t: Row) => t.type === where.triggers.array_contains[0].type)),
      findUnique: async ({ where }: Row) => FLOWS.find((f) => f.id === where.id) ?? null,
    },
    flowSession: {
      findUnique: async ({ where }: Row) => (sessions.has(where.conversationId) ? { ...sessions.get(where.conversationId) } : null),
      upsert: async ({ where, create, update }: Row) => {
        const prev = sessions.get(where.conversationId);
        const next = prev ? { ...prev, ...update, updatedAt: new Date() } : { id: `fs${++seq}`, currentNodeId: null, createdAt: new Date(), startedAt: null, ...create, updatedAt: new Date() };
        sessions.set(where.conversationId, next);
        return next;
      },
      update: async ({ where, data }: Row) => {
        const next = { ...sessions.get(where.conversationId), ...data, updatedAt: new Date() };
        sessions.set(where.conversationId, next);
        return next;
      },
    },
  };
  const messaging = {
    queueOutbound: async (d: Row) => void sent.push(d.text ?? d.caption ?? `[${d.type}]`),
    queueInteractive: async (d: Row) => void sent.push(d.body),
    setStatus: async () => undefined,
    setAiMode: async () => undefined,
    addNote: async (_c: string, _u: string, text: string) => void notes.push(text),
  };
  const engine = new FlowEngineService(prisma as never, {} as never, messaging as never, {} as never, { add: async () => undefined } as never, { emit: () => true } as never, {} as never);
  const push = (content: string, payload: string | null = null) => {
    const id = `m${++seq}`;
    messages.push({ id, conversationId: CONV, direction: "INBOUND", type: "TEXT", content, transcript: null, buttonPayload: payload, referral: null, createdAt: new Date() });
    return id;
  };
  const says = async (content: string, payload: string | null = null) => engine.onInbound(CONV, push(content, payload));
  return { engine, says, sent, notes, session: () => sessions.get(CONV) ?? null };
}

// ── Palabras clave y condiciones sin signos ───────────────────
test("la frase del anuncio como palabra clave vale aunque el cliente la escriba sin «¡ !» o con comas", async () => {
  const t = setup([{ id: "f", name: "Anuncio", triggers: keyword("¡Hola! Deseo información de MUNA VITAL"), nodes: [node("start", "start"), node("m", "sendMessage", { text: "Bienvenido" })], edges: [edge("start", "m")] }]);
  assert.equal(await t.says("Hola, deseo informacion de Muna Vital!!"), true);
  assert.deepEqual(t.sent, ["Bienvenido"]);
});

test("una palabra clave hecha solo de emojis sigue valiendo", async () => {
  const t = setup([{ id: "f", name: "Pulgar", triggers: keyword("👍"), nodes: [node("start", "start"), node("m", "sendMessage", { text: "Genial" })], edges: [edge("start", "m")] }]);
  assert.equal(await t.says("👍"), true);
  assert.deepEqual(t.sent, ["Genial"]);
});

test("«el mensaje contiene / es igual / empieza por» tampoco miran signos", async () => {
  const t = setup([]);
  const rule = (op: string, value: string) => [{ id: "r", field: "message" as const, op: op as "contains", value }];
  assert.equal(await t.engine.rulesMatch(CONV, rule("contains", "¡Hola! Quiero conocer"), "all", "hola quiero conocer mas"), true);
  assert.equal(await t.engine.rulesMatch(CONV, rule("equals", "sí"), "all", "Sí!"), true);
  assert.equal(await t.engine.rulesMatch(CONV, rule("starts_with", "hola"), "all", "¡Hola! ¿qué tal?"), true);
  assert.equal(await t.engine.rulesMatch(CONV, rule("not_contains", "precio"), "all", "¿Precio?"), false);
  assert.equal(await t.engine.rulesMatch(CONV, rule("contains", "información, catálogo"), "all", "¿me pasas el catálogo?"), true, "las comas siguen separando opciones");
});

test("el título de un botón se reconoce sin signos: «Sí!» es «Sí»", async () => {
  const t = setup([{
    id: "f", name: "Menú", triggers: keyword("menu"),
    nodes: [node("start", "start"), node("b", "buttons", { text: "¿Te interesa?", buttons: [{ id: "yes", title: "Sí" }, { id: "no", title: "No" }] }), node("y", "sendMessage", { text: "Perfecto" })],
    edges: [edge("start", "b"), edge("b", "y", "yes")],
  }]);
  await t.says("menu");
  await t.says("Sí!");
  assert.deepEqual(t.sent, ["¿Te interesa?", "Perfecto"]);
});

// ── Un flujo que termina sin responder deja rastro ──────────────
const customerFlow = {
  id: "f", name: "Anuncio MUNA", triggers: keyword("muna vital"),
  nodes: [node("start", "start"), condition("¡Hola! Quiero conocer"), node("m", "sendMessage", { text: "Bienvenido" })],
  edges: [edge("start", "c"), edge("c", "m", "b1")], // «En otro caso» sin conectar
};

test("el caso del cliente: la Condición no se cumple y «En otro caso» no tiene nada: queda una nota que lo dice", async () => {
  const t = setup([customerFlow]);
  assert.equal(await t.says("¡Hola! Deseo información de MUNA VITAL"), true);
  assert.deepEqual(t.sent, [], "al cliente no le llega nada");
  assert.equal(t.notes.length, 1);
  assert.match(t.notes[0]!, /Flujo «Anuncio MUNA».*terminó sin responder.*«en otro caso» de la condición no tiene nada conectado/i);
});

test("si la rama se cumple, responde y no hay nota", async () => {
  const t = setup([customerFlow]);
  await t.says("¡Hola! Quiero conocer MUNA VITAL");
  assert.deepEqual(t.sent, ["Bienvenido"]);
  assert.deepEqual(t.notes, []);
});

test("si ya le respondió algo antes de la salida sin conectar, no hay nota", async () => {
  const t = setup([{ ...customerFlow, nodes: [...customerFlow.nodes, node("hi", "sendMessage", { text: "Hola" })], edges: [edge("start", "hi"), edge("hi", "c"), edge("c", "m", "b1")] }]);
  await t.says("muna vital");
  assert.deepEqual(t.sent, ["Hola"]);
  assert.deepEqual(t.notes, []);
});

test("elegir un botón que no lleva a nada deja la nota con el nombre del botón", async () => {
  const t = setup([{
    id: "f", name: "Menú", triggers: keyword("menu"),
    nodes: [node("start", "start"), node("b", "buttons", { text: "¿Qué buscas?", buttons: [{ id: "p", title: "Precios" }, { id: "s", title: "Soporte" }] }), node("pp", "sendMessage", { text: "Lista de precios" })],
    edges: [edge("start", "b"), edge("b", "pp", "p")],
  }]);
  await t.says("menu");
  await t.says("Soporte", "s");
  assert.deepEqual(t.sent, ["¿Qué buscas?"]);
  assert.equal(t.notes.length, 1);
  assert.match(t.notes[0]!, /la opción «Soporte» no tiene nada conectado/);
});

test("un flujo que arrancó por un evento (no por un mensaje) no deja esa nota", async () => {
  const t = setup([{ ...customerFlow, triggers: tagged() }]);
  assert.equal(await t.engine.runFlowForContact("f", "ct1"), true);
  assert.deepEqual(t.sent, []);
  assert.deepEqual(t.notes, []);
});
