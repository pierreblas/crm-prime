/**
 * «Esperar» en días y «hasta una hora», y la salida «si falla» de la
 * Petición HTTP. Sin base de datos ni red.
 *
 *   npm run test:flowwaithttp --workspace=apps/api
 */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { delayLabel, delayToMs, nextLocalTime, untilLabel } from "@crm/shared";
import { edge, keyword, node, setup } from "./flow-harness";

// ── Esperar ───────────────────────────────────────────────────
test("esperar días: 2 días son 48 horas", () => {
  assert.equal(delayToMs(2, "days"), 2 * 24 * 3_600_000);
  assert.equal(delayLabel(2, "days"), "2 d");
});

test("esperar hasta una hora: la próxima vez que sean esas horas en la zona horaria", () => {
  // Martes 8 de diciembre de 2026, 22:55 en Lima (UTC−5) = miércoles 03:55 UTC.
  const now = new Date("2026-12-09T03:55:00Z");
  assert.equal(nextLocalTime("09:00", "America/Lima", false, now).toISOString(), "2026-12-09T14:00:00.000Z", "mañana a las 9:00");
  assert.equal(nextLocalTime("23:30", "America/Lima", false, now).toISOString(), "2026-12-09T04:30:00.000Z", "hoy mismo, más tarde");
  assert.equal(nextLocalTime("22:55", "America/Lima", false, now).toISOString(), "2026-12-10T03:55:00.000Z", "si es justo ahora, al día siguiente");
});

test("hasta una hora, solo de lunes a viernes: del viernes por la noche pasa al lunes", () => {
  // Viernes 11 de diciembre de 2026, 20:00 en Lima = sábado 01:00 UTC.
  const friday = new Date("2026-12-12T01:00:00Z");
  assert.equal(nextLocalTime("09:00", "America/Lima", true, friday).toISOString(), "2026-12-14T14:00:00.000Z");
  assert.equal(nextLocalTime("09:00", "America/Lima", false, friday).toISOString(), "2026-12-12T14:00:00.000Z", "sin la casilla, el sábado");
});

test("la etiqueta del bloque: «hasta las 09:00» y «hasta las 09:00 (lun–vie)»", () => {
  assert.equal(untilLabel("09:00", false), "hasta las 09:00");
  assert.equal(untilLabel("09:00", true), "hasta las 09:00 (lun–vie)");
});

test("el motor programa la reanudación para esa hora", async () => {
  const t = setup([{
    id: "f", name: "Hasta mañana", triggers: keyword("hola"),
    nodes: [node("start", "start"), node("a", "sendMessage", { text: "Te escribo mañana" }), node("d", "delay", { delayMode: "until", untilTime: "09:00", timezone: "America/Lima" }), node("b", "sendMessage", { text: "Buenos días" })],
    edges: [edge("start", "a"), edge("a", "d"), edge("d", "b")],
  }]);
  const before = Date.now();
  await t.says("hola");
  const job = t.jobs.find((j) => j.name === "resume");
  assert.ok(job, "queda programada la reanudación");
  const expected = nextLocalTime("09:00", "America/Lima", false, new Date(before)).getTime() - before;
  assert.ok(Math.abs((job!.opts.delay as number) - expected) < 5_000, `espera ${job!.opts.delay} ms, se esperaban unos ${expected}`);
  assert.equal(t.session()?.status, "waiting_timer");
});

// ── Petición HTTP ─────────────────────────────────────────────
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const httpFlow = (withError: boolean) => [{
  id: "f", name: "Consulta", triggers: keyword("pedido"),
  nodes: [node("start", "start"), node("h", "http", { method: "GET", url: "https://api.ejemplo.com/pedido", saveAs: "pedido" }), node("ok", "sendMessage", { text: "Tu pedido: {{pedido}}" }), node("ko", "sendMessage", { text: "No pude consultar tu pedido" })],
  edges: [edge("start", "h"), edge("h", "ok"), ...(withError ? [edge("h", "ko", "error")] : [])],
}];

test("si la API responde bien, sigue por la salida normal con la respuesta guardada", async () => {
  globalThis.fetch = (async () => new Response("en camino", { status: 200 })) as typeof fetch;
  const t = setup(httpFlow(true));
  await t.says("pedido");
  assert.deepEqual(t.sent, ["Tu pedido: en camino"]);
});

test("si responde con error (500) o no responde, sigue por «si falla»", async () => {
  globalThis.fetch = (async () => new Response("caído", { status: 500 })) as typeof fetch;
  const t = setup(httpFlow(true));
  await t.says("pedido");
  assert.deepEqual(t.sent, ["No pude consultar tu pedido"]);

  globalThis.fetch = (async () => {
    throw new Error("connect ECONNREFUSED");
  }) as typeof fetch;
  const u = setup(httpFlow(true));
  await u.says("pedido");
  assert.deepEqual(u.sent, ["No pude consultar tu pedido"]);
});

test("sin «si falla» conectada, sigue por la normal como antes y deja una nota con el motivo", async () => {
  globalThis.fetch = (async () => new Response("caído", { status: 503 })) as typeof fetch;
  const t = setup(httpFlow(false));
  await t.says("pedido");
  assert.deepEqual(t.sent, ["Tu pedido: caído"]);
  assert.equal(t.notes.length, 1);
  assert.match(t.notes[0]!, /la petición HTTP falló: respondió 503/);
});

// ── La salida normal no se confunde con una especial ───────────
test("«Preguntar y guardar»: una respuesta válida va por la salida normal aunque «no válida» se conectara antes", async () => {
  const t = setup([{
    id: "f", name: "Correo", triggers: keyword("hola"),
    nodes: [node("start", "start"), node("q", "askQuestion", { text: "¿Tu correo?", variable: "correo", validate: "email", maxRetries: 0 }), node("ok", "sendMessage", { text: "Gracias, {{correo}}" }), node("ko", "sendMessage", { text: "Ese correo no vale" })],
    // El orden de las conexiones es el de creación: aquí «no válida» va primero.
    edges: [edge("start", "q"), edge("q", "ko", "invalid"), edge("q", "ok")],
  }]);
  await t.says("hola");
  await t.says("ana@acme.com");
  assert.deepEqual(t.sent, ["¿Tu correo?", "Gracias, ana@acme.com"]);
});
