/**
 * Listas largas: Contactos por páginas y la bandeja por tandas. Sin base de
 * datos: se mira lo que cada parte le pide a Prisma.
 *
 * Reglas que se comprueban:
 *  - Contactos ya no se corta en 200: devuelve la página pedida, cuántos hay en
 *    total, y un orden con desempate (los importados no tienen mensajes).
 *  - Una página que ya no existe da la última; un tamaño raro, el de siempre.
 *  - La bandeja trae 100 chats por tanda; la siguiente sigue por fecha del
 *    último mensaje e id, también cuando los chats no tienen mensajes.
 *  - Sin «before», la consulta de la bandeja es la de siempre.
 *
 *   npm run test:listpages --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTACT_PAGE_SIZES,
  CONVERSATION_PAGE,
  conversationCursor,
  conversationsQuerySchema,
  parseConversationCursor,
  type ConversationsQuery,
} from "@crm/shared";
import { MessagingService, afterConversation } from "../src/modules/messaging/messaging.service";
import { ContactsController } from "../src/modules/contacts/contacts.controller";

type Args = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

// ── Contactos ───────────────────────────────────────────────
async function directory(total: number, page?: string, pageSize?: string) {
  let asked: Args = {};
  const ctrl = Object.create(ContactsController.prototype) as Record<string, unknown>;
  ctrl.prisma = {
    contact: {
      count: async () => total,
      findMany: async (a: Args) => ((asked = a), []),
    },
  };
  ctrl.perms = { contactWhere: async () => null, canSeePhone: async () => true };
  const res = await (ctrl as unknown as ContactsController).directory({ sub: "yo" } as never, undefined, page, pageSize);
  return { res, asked };
}

test("Contactos: la primera página trae 50 y dice cuántos hay en total", async () => {
  const { res, asked } = await directory(3214);
  assert.deepEqual({ total: res.total, page: res.page, pageSize: res.pageSize }, { total: 3214, page: 1, pageSize: 50 });
  assert.equal(asked.skip, 0);
  assert.equal(asked.take, 50);
});

test("Contactos: la página 3 de 100 salta las 200 primeras", async () => {
  const { res, asked } = await directory(3214, "3", "100");
  assert.equal(res.page, 3);
  assert.equal(asked.skip, 200);
  assert.equal(asked.take, 100);
});

test("Contactos: una página que ya no existe da la última", async () => {
  const { res, asked } = await directory(120, "9", "50");
  assert.equal(res.page, 3);
  assert.equal(asked.skip, 100);
});

test("Contactos: sin contactos, página 1; tamaños raros o páginas raras no rompen", async () => {
  assert.equal((await directory(0, "4")).res.page, 1);
  assert.equal((await directory(500, "x", "5000")).res.pageSize, CONTACT_PAGE_SIZES[0]);
  assert.equal((await directory(500, "-2")).res.page, 1);
  assert.equal((await directory(500, "2.7")).res.page, 2);
});

test("Contactos: el orden desempata (los importados sin mensajes no se repiten entre páginas)", async () => {
  const { asked } = await directory(10);
  assert.deepEqual(asked.orderBy, [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }]);
});

// ── Bandeja ─────────────────────────────────────────────────
async function inbox(opts: Partial<ConversationsQuery>) {
  let asked: Args = {};
  const svc = Object.create(MessagingService.prototype) as Record<string, unknown>;
  svc.prisma = { conversation: { findMany: async (a: Args) => ((asked = a), []) } };
  svc.perms = { forUser: async () => ({ perms: null, sourceIds: [] }) };
  await (svc as unknown as MessagingService).listConversations("yo", { filter: "all", reply: "all", ...opts } as ConversationsQuery, "ADMIN");
  return asked;
}

test("Bandeja: el punto de corte va y vuelve igual (con y sin fecha)", () => {
  const at = "2026-12-22T15:04:05.123Z";
  assert.deepEqual(parseConversationCursor(conversationCursor({ lastMessageAt: at, id: "ckabc123" })), { at: new Date(at), id: "ckabc123" });
  assert.deepEqual(parseConversationCursor(conversationCursor({ lastMessageAt: null, id: "ckabc123" })), { at: null, id: "ckabc123" });
});

test("Bandeja: un punto de corte mal formado es un filtro inválido", () => {
  for (const bad of ["sin-guion-bajo", "no-es-fecha_ck1", "2026-12-22T15:04:05.000Z_id con espacio", "2026-12-22T15:04:05.000Z_"]) {
    assert.equal(parseConversationCursor(bad), null, bad);
    assert.equal(conversationsQuerySchema.safeParse({ before: bad }).success, false, bad);
  }
  assert.equal(conversationsQuerySchema.safeParse({ before: "2026-12-22T15:04:05.000Z_ck1" }).success, true);
});

test("Bandeja: sin «before» la consulta es la de siempre, con tandas de 100", async () => {
  const asked = await inbox({});
  assert.equal(CONVERSATION_PAGE, 100);
  assert.equal(asked.take, 100);
  assert.equal("AND" in asked.where, false);
  assert.deepEqual(asked.where.status, { not: "CLOSED" });
});

test("Bandeja: con «before» se suman a los filtros los chats que van después", async () => {
  const at = "2026-12-20T10:00:00.000Z";
  const asked = await inbox({ before: `${at}_ck9`, reply: "pending" });
  const [base, after] = asked.where.AND;
  assert.equal(base.awaitingReply, true);
  assert.deepEqual(after, {
    OR: [{ lastMessageAt: { lt: new Date(at) } }, { lastMessageAt: new Date(at), id: { lt: "ck9" } }, { lastMessageAt: null }],
  });
  assert.deepEqual(asked.orderBy, [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { id: "desc" }]);
});

test("Bandeja: después de un chat sin mensajes solo quedan otros sin mensajes", () => {
  assert.deepEqual(afterConversation({ at: null, id: "ck5" }), { lastMessageAt: null, id: { lt: "ck5" } });
});
