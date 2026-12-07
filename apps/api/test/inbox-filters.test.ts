/**
 * Filtros de la bandeja para un equipo. Sin base de datos: se mira la
 * condición que el servicio le pide a Prisma.
 *
 * Reglas que se comprueban:
 *  - «Etapa del embudo»: los chats cuyo contacto tiene una oportunidad en
 *    curso en esa etapa (las descartadas no cuentan); «sin oportunidad» es el
 *    que no tiene ninguna en curso. Se suma al alcance del vendedor.
 *  - Quien solo ve los chats que tiene asignados no recibe nada al pedir
 *    «Sin asignar» o los de otra persona (antes recibía los suyos, como si el
 *    filtro no existiera).
 *
 *   npm run test:inboxfilters --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { FILTER_NONE, conversationsQuerySchema, type ConversationsQuery } from "@crm/shared";
import { MessagingService } from "../src/modules/messaging/messaging.service";

type Where = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Lo que el servicio le pide a la base para ese usuario y esos filtros. */
async function whereFor(opts: Partial<ConversationsQuery>, who: { role?: string; scope?: string; sourceIds?: string[] } = {}): Promise<Where> {
  let asked: Where = {};
  const svc = Object.create(MessagingService.prototype) as Record<string, unknown>;
  svc.prisma = { conversation: { findMany: async (a: { where: Where }) => ((asked = a.where), []) } };
  svc.perms = { forUser: async () => ({ perms: who.scope ? { scope: who.scope } : null, sourceIds: who.sourceIds ?? [] }) };
  await (svc as unknown as MessagingService).listConversations("yo", { filter: "all", reply: "all", ...opts } as ConversationsQuery, who.role ?? "AGENT");
  return asked;
}

test("el filtro por etapa llega en la consulta de la bandeja", () => {
  const parsed = conversationsQuerySchema.safeParse({ stageId: "st_propuesta" });
  assert.equal(parsed.success, true);
  assert.equal(parsed.success && parsed.data.stageId, "st_propuesta");
});

test("por etapa: chats cuyo contacto tiene una oportunidad en curso en esa etapa", async () => {
  const where = await whereFor({ stageId: "st_propuesta" }, { role: "ADMIN" });
  assert.deepEqual(where.contact, { deals: { some: { stageId: "st_propuesta", discardedAt: null } } });
});

test("«sin oportunidad»: el contacto no tiene ninguna en curso (las descartadas no cuentan)", async () => {
  const where = await whereFor({ stageId: FILTER_NONE }, { role: "ADMIN" });
  assert.deepEqual(where.contact, { deals: { none: { discardedAt: null } } });
});

test("la etapa se suma a lo demás: fuentes del vendedor, etiquetas y sin responder", async () => {
  const where = await whereFor({ stageId: "st1", tags: ["VIP"], reply: "pending" }, { scope: "sources", sourceIds: ["src1"] });
  assert.deepEqual(where.contact.deals, { some: { stageId: "st1", discardedAt: null } });
  assert.deepEqual(where.contact.sourceId, { in: ["src1"] });
  assert.equal(where.contact.AND.length, 1);
  assert.equal(where.awaitingReply, true);
});

test("sin filtro de etapa no se toca la consulta del contacto", async () => {
  const where = await whereFor({}, { role: "ADMIN" });
  assert.equal("contact" in where, false);
});

test("quien solo ve lo asignado: su lista y «Mías» son sus chats", async () => {
  assert.equal((await whereFor({}, { scope: "assigned" })).assignedAgentId, "yo");
  assert.equal((await whereFor({ filter: "mine" }, { scope: "assigned" })).assignedAgentId, "yo");
  assert.equal((await whereFor({ agentId: "yo" }, { scope: "assigned" })).assignedAgentId, "yo");
});

test("quien solo ve lo asignado no recibe nada al pedir «Sin asignar» o los chats de otra persona", async () => {
  assert.deepEqual((await whereFor({ filter: "unassigned" }, { scope: "assigned" })).assignedAgentId, { in: [] });
  assert.deepEqual((await whereFor({ agentId: FILTER_NONE }, { scope: "assigned" })).assignedAgentId, { in: [] });
  assert.deepEqual((await whereFor({ agentId: "otra" }, { scope: "assigned" })).assignedAgentId, { in: [] });
});

test("un administrador o quien ve todo sí puede pedir «Sin asignar» y los de cualquiera", async () => {
  assert.equal((await whereFor({ filter: "unassigned" }, { role: "ADMIN" })).assignedAgentId, null);
  assert.equal((await whereFor({ agentId: "otra" }, { scope: "all" })).assignedAgentId, "otra");
});
