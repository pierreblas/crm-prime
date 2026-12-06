/**
 * «Esperan persona» en la bandeja: los chats que la IA pasó a una persona y
 * que nadie atendió todavía. Y el seguimiento activado a mano se apaga al
 * cancelarlo. Sin base de datos.
 *
 * Por qué un filtro propio: al pasar el chat, la IA le manda al cliente el
 * aviso de que lo atenderá una persona, y ese aviso cuenta como respuesta. El
 * chat sale de «Sin responder» aunque nadie lo haya atendido.
 *
 *   npm run test:inboxhandoff --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { MessagingService } from "../src/modules/messaging/messaging.service";

type Args = { where?: Record<string, unknown>; data?: Record<string, unknown> };

const convo = (o: Record<string, unknown> = {}) => ({
  id: "cv1", status: "OPEN", aiMode: "COPILOT", aiPausedUntil: null, awaitingReply: false, windowExpiresAt: null,
  lastMessageAt: new Date(), lastInboundAt: new Date(), contact: { id: "c1", phone: "+51987654321", name: "Ana" }, assignedAgent: null, ...o,
});

function service(prisma: Record<string, unknown>, scope: string | null = null) {
  const svc = Object.create(MessagingService.prototype) as Record<string, unknown>;
  svc.prisma = prisma;
  svc.perms = { forUser: async () => ({ perms: scope ? { scope } : null, sourceIds: [] }) };
  svc.events = { emit: () => true };
  return svc as unknown as MessagingService;
}

test("«Esperan persona»: solo los chats que la IA pasó y nadie atendió, sin los cerrados", async () => {
  let asked: Args = {};
  const svc = service({ conversation: { findMany: async (a: Args) => ((asked = a), [convo({ handoffAt: new Date() })]) } });
  await svc.listConversations("u1", { filter: "handoff", reply: "all" }, "ADMIN");
  assert.deepEqual(asked.where?.handoffAt, { not: null });
  assert.deepEqual(asked.where?.status, { not: "CLOSED" });
  assert.equal("assignedAgentId" in (asked.where ?? {}), false, "no se limita a los de nadie ni a los míos");
});

test("el contador cuenta lo mismo que el filtro, dentro del alcance de quien mira", async () => {
  let counted: Args = {};
  const svc = service({ conversation: { count: async (a: Args) => ((counted = a), 3) } }, "assigned");
  assert.equal(await svc.handoffCount("u2", "AGENT"), 3);
  assert.deepEqual(counted.where?.handoffAt, { not: null });
  assert.deepEqual(counted.where?.status, { not: "CLOSED" });
  // Un vendedor que solo ve lo suyo no cuenta los chats de los demás.
  assert.equal(counted.where?.assignedAgentId, "u2");
});

test("cancelar el seguimiento también lo apaga si se había activado a mano", async () => {
  let saved: Args = {};
  const svc = service({ conversation: { update: async (a: Args) => ((saved = a), convo()) } });
  await svc.cancelFollowUp("cv1");
  assert.equal(saved.data?.followUpManual, false);
  assert.equal(saved.data?.followUpDueAt, null);
});
