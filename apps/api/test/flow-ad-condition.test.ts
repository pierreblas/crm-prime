/**
 * Condición «El anuncio por el que llegó». Con el disparador «Llega desde un
 * anuncio», cada anuncio va a su flujo sin depender del texto que trae (que
 * la persona puede editar). Meta manda el id y el título del anuncio; Driony
 * los guarda en la conversación. Sin base de datos.
 *
 *   npm run test:flowad --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { conditionFields } from "@crm/shared";
import { FlowService } from "../src/modules/ai/flow.service";
import { CONV, edge, node, setup, type Row } from "./flow-harness";

const AD = { sourceId: "120201", headline: "MUNA VITAL · Prueba gratis", body: "Agenda tu clase de prueba" };
const rule = (op: string, value = "") => [{ id: "r", field: "ad" as never, op: op as never, value }];
const adTrigger = (value: string) => [{ id: "t", type: "ad_click", keywords: [], config: {}, conditions: { match: "all", rules: rule("is", value) }, delayMin: 0, activeHours: null }];
const flow = (id: string, adId: string, text: string) => ({ id, name: id, triggers: adTrigger(adId), nodes: [node("start", "start"), node("m", "sendMessage", { text })], edges: [edge("start", "m")] });

test("existe el campo «ad» en las condiciones", () => {
  assert.ok((conditionFields as readonly string[]).includes("ad"));
});

test("«es» compara el anuncio; «contiene», su título y su texto (sin tildes ni signos)", async () => {
  const t = setup([], { referral: AD });
  assert.equal(await t.engine.rulesMatch(CONV, rule("is", "120201"), "all", ""), true);
  assert.equal(await t.engine.rulesMatch(CONV, rule("is", "999"), "all", ""), false);
  assert.equal(await t.engine.rulesMatch(CONV, rule("is_not", "999"), "all", ""), true);
  assert.equal(await t.engine.rulesMatch(CONV, rule("contains", "muna vital"), "all", ""), true);
  assert.equal(await t.engine.rulesMatch(CONV, rule("contains", "clase de prueba"), "all", ""), true, "también el texto del anuncio");
  assert.equal(await t.engine.rulesMatch(CONV, rule("not_contains", "muna"), "all", ""), false);
  assert.equal(await t.engine.rulesMatch(CONV, rule("not_empty"), "all", ""), true);
});

test("sin anuncio: «es» no se cumple, «no es» sí, y «no hay anuncio» también", async () => {
  const t = setup([]);
  assert.equal(await t.engine.rulesMatch(CONV, rule("is", "120201"), "all", ""), false);
  assert.equal(await t.engine.rulesMatch(CONV, rule("is_not", "120201"), "all", ""), true);
  assert.equal(await t.engine.rulesMatch(CONV, rule("empty"), "all", ""), true);
  assert.equal(await t.engine.rulesMatch(CONV, rule("contains", "muna"), "all", ""), false);
});

test("«Llega desde un anuncio» + «Anuncio es…»: cada anuncio arranca su flujo, escriba lo que escriba", async () => {
  const flows = [flow("muna", "120201", "Hola, te cuento de MUNA VITAL"), flow("otro", "555", "Hola, te cuento del otro curso")];
  const a = setup(flows, { referral: AD });
  assert.equal(await a.firstMessage("hola!! info porfa"), true);
  assert.deepEqual(a.sent, ["Hola, te cuento de MUNA VITAL"]);
  const b = setup(flows, { referral: { ...AD, sourceId: "555", headline: "Otro curso" } });
  await b.firstMessage("Quiero información");
  assert.deepEqual(b.sent, ["Hola, te cuento del otro curso"]);
});

test("los anuncios que trajeron chats, para elegirlos: por anuncio, cuántos chats y el último, sin repetir", async () => {
  const at = (d: number) => new Date(Date.UTC(2026, 11, d, 15));
  let asked: Row = {};
  const prisma = {
    conversation: {
      findMany: async (a: Row) => (
        (asked = a),
        [
          { referral: { sourceId: "120201", headline: "MUNA VITAL · Prueba gratis" }, createdAt: at(8) },
          { referral: { sourceId: "555", headline: "Otro curso" }, createdAt: at(7) },
          { referral: { sourceId: "120201", headline: "MUNA VITAL · Prueba gratis" }, createdAt: at(5) },
          { referral: { sourceId: null, headline: "Sin id" }, createdAt: at(4) },
          { referral: { sourceId: "777", headline: null, body: "Texto del anuncio sin título" }, createdAt: at(3) },
        ]
      ),
    },
  };
  const ads = await new FlowService(prisma as never, {} as never).ads();
  assert.deepEqual(asked.orderBy, { createdAt: "desc" }, "los más recientes primero");
  assert.ok(asked.where.createdAt.gte instanceof Date, "solo los de los últimos meses");
  assert.deepEqual(ads, [
    { id: "120201", headline: "MUNA VITAL · Prueba gratis", chats: 2, lastAt: at(8).toISOString() },
    { id: "555", headline: "Otro curso", chats: 1, lastAt: at(7).toISOString() },
    { id: "777", headline: "Texto del anuncio sin título", chats: 1, lastAt: at(3).toISOString() },
  ]);
});
