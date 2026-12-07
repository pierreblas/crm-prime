/**
 * Lo que queda de un chat cuando se cierra. Cerrar no borra nada: si el
 * cliente vuelve a escribir se abre otra conversación, y quien la atiende
 * tiene que seguir viendo lo que ya se habló y seguir siendo el mismo
 * vendedor. Sin base de datos.
 *
 * Reglas que se comprueban:
 *  - la conversación nueva hereda el vendedor de la última del cliente, si
 *    sigue activo; nunca pisa uno que se indique al abrirla;
 *  - «conversaciones anteriores» son las del mismo cliente abiertas antes que
 *    esta, de la más antigua a la más reciente, sin las vacías;
 *  - el resumen no trae mensajes (se pide en cada chat que se abre); con
 *    `full` vienen en orden y con un tope por conversación.
 *
 *   npm run test:convhistory --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { findOrOpenConversation } from "../src/infra/prisma/contact-lock";
import { EARLIER_MESSAGES, MessagingService } from "../src/modules/messaging/messaging.service";

type Args = { where?: Record<string, unknown>; data?: Record<string, unknown>; orderBy?: unknown; take?: number; select?: Record<string, unknown> };

/** Una base en memoria para abrir conversaciones: `last` es la última del cliente. */
function db(last: { assignedAgentId: string | null; assignedAgent: { isActive: boolean } | null } | null) {
  const created: Record<string, unknown>[] = [];
  const conversation = {
    findFirst: async (a: Args) => (a.where && "status" in a.where ? null : last),
    create: async ({ data }: { data: Record<string, unknown> }) => (created.push(data), { id: "nueva", ...data }),
  };
  const tx = { conversation, $executeRaw: async () => 1 };
  const prisma = { conversation, $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  return { prisma: prisma as never, created };
}

test("la conversación nueva hereda el vendedor de la última del cliente", async () => {
  const s = db({ assignedAgentId: "carla", assignedAgent: { isActive: true } });
  const r = await findOrOpenConversation(s.prisma, "ct1", { orgId: "org1", status: "OPEN" });
  assert.equal(r.created, true);
  assert.equal(s.created[0]!.assignedAgentId, "carla");
});

test("no hereda a un vendedor desactivado, ni si la última no tenía a nadie, ni si es la primera", async () => {
  const off = db({ assignedAgentId: "carla", assignedAgent: { isActive: false } });
  await findOrOpenConversation(off.prisma, "ct1", { orgId: "org1", status: "OPEN" });
  assert.equal("assignedAgentId" in off.created[0]!, false);
  const nobody = db({ assignedAgentId: null, assignedAgent: null });
  await findOrOpenConversation(nobody.prisma, "ct1", { orgId: "org1", status: "OPEN" });
  assert.equal("assignedAgentId" in nobody.created[0]!, false);
  const first = db(null);
  await findOrOpenConversation(first.prisma, "ct1", { orgId: "org1", status: "OPEN" });
  assert.equal("assignedAgentId" in first.created[0]!, false);
});

test("un vendedor indicado al abrirla manda sobre el heredado", async () => {
  const s = db({ assignedAgentId: "carla", assignedAgent: { isActive: true } });
  await findOrOpenConversation(s.prisma, "ct1", { orgId: "org1", status: "OPEN", assignedAgentId: "luis" });
  assert.equal(s.created[0]!.assignedAgentId, "luis");
});

// ── Conversaciones anteriores ────────────────────────────────
const T = (day: number, min = 0) => new Date(Date.UTC(2026, 10, day, 15, min));
const msg = (id: string, conversationId: string, at: Date, content: string) => ({
  id, conversationId, direction: "INBOUND", type: "TEXT", author: "CONTACT", content, mediaUrl: null, status: "DELIVERED", createdAt: at,
});

function history(convos: Record<string, unknown>[], messages: Record<string, unknown>[]) {
  const asked: { convos?: Args; messages?: Args } = {};
  const svc = Object.create(MessagingService.prototype) as Record<string, unknown>;
  svc.prisma = {
    conversation: {
      findUnique: async () => ({ contactId: "ct1", createdAt: T(20) }),
      findMany: async (a: Args) => ((asked.convos = a), convos),
    },
    message: { findMany: async (a: Args) => ((asked.messages = a), messages) },
  };
  return { svc: svc as unknown as MessagingService, asked };
}

const older = { id: "cv-a", status: "CLOSED", createdAt: T(2), lastMessageAt: T(3), assignedAgent: { name: "Carla Vega" }, _count: { messages: 2 } };
const newer = { id: "cv-b", status: "CLOSED", createdAt: T(10), lastMessageAt: T(11), assignedAgent: null, _count: { messages: 1 } };
const empty = { id: "cv-c", status: "CLOSED", createdAt: T(12), lastMessageAt: null, assignedAgent: null, _count: { messages: 0 } };

test("anteriores: las del mismo cliente abiertas antes que esta, de la más antigua a la más reciente", async () => {
  // La base las devuelve de la más reciente a la más antigua (para quedarse con las últimas).
  const h = history([empty, newer, older], []);
  const list = await h.svc.earlierConversations("cv-actual", false);
  assert.deepEqual(h.asked.convos?.where, { contactId: "ct1", id: { not: "cv-actual" }, createdAt: { lt: T(20) } });
  assert.deepEqual(list.map((c) => c.id), ["cv-a", "cv-b"], "sin la vacía, y en orden");
  assert.equal(list[0]!.agentName, "Carla Vega");
  assert.equal(list[0]!.messageCount, 2);
  assert.equal(list[1]!.agentName, null);
});

test("anteriores: el resumen no trae mensajes ni los pide", async () => {
  const h = history([newer, older], []);
  const list = await h.svc.earlierConversations("cv-actual", false);
  assert.equal(h.asked.messages, undefined);
  assert.deepEqual(list.map((c) => c.messages.length), [0, 0]);
});

test("anteriores completas: cada una con sus mensajes en orden, y un tope por conversación", async () => {
  // La base los da del más reciente al más antiguo.
  const many = Array.from({ length: EARLIER_MESSAGES + 5 }, (_, i) => msg(`a${i}`, "cv-a", T(3, EARLIER_MESSAGES + 5 - i), `mensaje ${i}`));
  const h = history([newer, older], [msg("b1", "cv-b", T(11), "¿Sigue la promo?"), ...many]);
  const list = await h.svc.earlierConversations("cv-actual", true);
  assert.deepEqual(h.asked.messages?.where, { conversationId: { in: ["cv-b", "cv-a"] } });
  assert.deepEqual(list[1]!.messages.map((m) => m.content), ["¿Sigue la promo?"]);
  const a = list[0]!.messages;
  assert.equal(a.length, EARLIER_MESSAGES, "solo los últimos");
  assert.equal(a[a.length - 1]!.id, "a0", "el último mensaje, al final");
  assert.ok(new Date(a[0]!.createdAt) < new Date(a[1]!.createdAt), "en orden de tiempo");
});

test("anteriores: un cliente sin conversaciones previas no tiene nada que enseñar", async () => {
  const h = history([], []);
  assert.deepEqual(await h.svc.earlierConversations("cv-actual", true), []);
  assert.equal(h.asked.messages, undefined);
});
