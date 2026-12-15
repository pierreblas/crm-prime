/**
 * Eliminar contactos y oportunidades, como en Kommo (15-12-2026).
 * Antes: los contactos no se podían eliminar de ninguna forma, y una
 * oportunidad la podía eliminar cualquiera, de una en una.
 * Ahora: permiso «Eliminar contactos y oportunidades» (administradores sí;
 * vendedores solo si se lo activan), varios a la vez, solo lo que esa
 * persona ve, y un aviso con lo que se va antes de confirmar.
 * Sin base de datos: dobles.
 *
 *   npm run test:contactdelete --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import {
  ACTION_LABELS,
  DEFAULT_AGENT_PERMISSIONS,
  FULL_PERMISSIONS,
  PERMISSION_PRESETS,
  bulkDealsSchema,
  deleteContactsSchema,
  describeContactDeletion,
  effectivePermissions,
} from "@crm/shared";
import { PermissionsService } from "../src/modules/permissions/permissions.service";
import { ContactDeleteService } from "../src/modules/contacts/contact-delete.service";
import { PipelineService } from "../src/modules/pipeline/pipeline.service";

type User = { role: string; permissions?: unknown; sources?: string[] };
type Row = { id: string; sourceId: string; assignedTo?: string; conversations: number; messages: number; deals: number; bookings: number; emails: number };

const ROWS: Row[] = [
  { id: "ana", sourceId: "s1", conversations: 1, messages: 12, deals: 1, bookings: 1, emails: 0 },
  { id: "beto", sourceId: "s2", conversations: 2, messages: 30, deals: 2, bookings: 0, emails: 1 },
  { id: "caro", sourceId: "s1", conversations: 0, messages: 0, deals: 0, bookings: 0, emails: 0 },
];

/** Base simulada: contactos con sus chats, oportunidades… y el usuario que pide. */
function world(user: User, userId = "u1") {
  const deleted: string[][] = [];
  const emitted: Array<{ name: string; payload: Record<string, unknown> }> = [];
  type Where = { id?: { in: string[] }; sourceId?: { in: string[] }; conversations?: { some: { assignedAgentId: string } } };
  const visible = (where: Where) =>
    ROWS.filter(
      (r) =>
        (!where.id || where.id.in.includes(r.id)) &&
        (!where.sourceId || where.sourceId.in.includes(r.sourceId)) &&
        (!where.conversations || r.assignedTo === where.conversations.some.assignedAgentId),
    );
  const sum = (ids: string[], k: "conversations" | "messages" | "deals" | "bookings" | "emails") =>
    ROWS.filter((r) => ids.includes(r.id)).reduce((n, r) => n + r[k], 0);
  const prisma = {
    user: {
      findUnique: async () => ({ role: user.role, permissions: user.permissions ?? null, sources: (user.sources ?? []).map((sourceId) => ({ sourceId })) }),
    },
    contact: {
      findMany: async ({ where }: { where: Where }) => visible(where).map((r) => ({ id: r.id })),
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        deleted.push(where.id.in);
        return { count: where.id.in.length };
      },
    },
    conversation: { count: async ({ where }: { where: { contactId: { in: string[] } } }) => sum(where.contactId.in, "conversations") },
    message: { count: async ({ where }: { where: { conversation: { contactId: { in: string[] } } } }) => sum(where.conversation.contactId.in, "messages") },
    deal: { count: async ({ where }: { where: { contactId: { in: string[] } } }) => sum(where.contactId.in, "deals") },
    booking: { count: async ({ where }: { where: { contactId: { in: string[] } } }) => sum(where.contactId.in, "bookings") },
    email: { count: async ({ where }: { where: { contactId: { in: string[] } } }) => sum(where.contactId.in, "emails") },
  };
  const events = { emit: (name: string, payload: Record<string, unknown>) => emitted.push({ name, payload }) };
  const tenant = { orgId: () => "org1" };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const perms = new PermissionsService(prisma as any);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const svc = new ContactDeleteService(prisma as any, tenant as any, events as any, perms);
  return { svc, userId, deleted, emitted };
}

const SELLER_WITH_DELETE = { role: "AGENT", sources: ["s1"], permissions: { ...DEFAULT_AGENT_PERMISSIONS, actions: { ...DEFAULT_AGENT_PERMISSIONS.actions, delete: true } } };

test("el aviso dice lo que se va con el contacto, y solo lo que hay", () => {
  assert.equal(
    describeContactDeletion({ contacts: 1, conversations: 2, messages: 15, deals: 1, bookings: 1, emails: 0 }),
    "Se eliminará el contacto junto con 2 chats (15 mensajes), 1 oportunidad y 1 cita. No se puede deshacer. Si vuelve a escribir, llegará como contacto nuevo.",
  );
  assert.equal(
    describeContactDeletion({ contacts: 3, conversations: 0, messages: 0, deals: 0, bookings: 0, emails: 0 }),
    "Se eliminarán 3 contactos. No tienen chats ni oportunidades. No se puede deshacer. Si alguno vuelve a escribir, llegará como contacto nuevo.",
  );
  assert.equal(
    describeContactDeletion({ contacts: 200, conversations: 1, messages: 12345, deals: 0, bookings: 0, emails: 2 }),
    "Se eliminarán 200 contactos junto con 1 chat (12.345 mensajes) y 2 correos. No se puede deshacer. Si alguno vuelve a escribir, llegará como contacto nuevo.",
  );
  assert.match(describeContactDeletion({ contacts: 1, conversations: 0, messages: 0, deals: 0, bookings: 0, emails: 0 }), /^Se eliminará el contacto\. No tiene chats ni oportunidades\./);
});

test("el permiso nuevo: administradores sí; vendedores no, salvo que se lo activen", () => {
  assert.equal(ACTION_LABELS.delete, "Eliminar contactos y oportunidades");
  assert.equal(FULL_PERMISSIONS.actions.delete, true);
  assert.equal(effectivePermissions("ADMIN", null).actions.delete, true);
  assert.equal(DEFAULT_AGENT_PERMISSIONS.actions.delete, false);
  assert.equal(PERMISSION_PRESETS.seller.permissions.actions.delete, false);
  assert.equal(PERMISSION_PRESETS.supervisor.permissions.actions.delete, false);
  // Un vendedor guardado antes de existir el permiso: no puede eliminar.
  const before = { scope: "all", sections: DEFAULT_AGENT_PERMISSIONS.sections, actions: { seePhone: true, reassign: true } };
  const p = effectivePermissions("AGENT", before);
  assert.equal(p.actions.delete, false);
  assert.equal(p.actions.reassign, true, "lo demás sigue igual");
  assert.equal(p.scope, "all");
});

test("sin el permiso, un vendedor no cuenta ni elimina nada", async () => {
  const w = world({ role: "AGENT", sources: ["s1"] });
  await assert.rejects(w.svc.impact(w.userId, ["ana"]), (e: unknown) => e instanceof ForbiddenException && /eliminar contactos y oportunidades/.test((e as Error).message));
  await assert.rejects(w.svc.delete(w.userId, ["ana"]), ForbiddenException);
  assert.deepEqual(w.deleted, []);
  assert.deepEqual(w.emitted, []);
});

test("un administrador ve cuánto se va, elimina y avisa a las pantallas del equipo", async () => {
  const w = world({ role: "ADMIN" });
  assert.deepEqual(await w.svc.impact(w.userId, ["ana", "beto"]), { contacts: 2, conversations: 3, messages: 42, deals: 3, bookings: 1, emails: 1 });
  assert.deepEqual(await w.svc.delete(w.userId, ["ana", "beto"]), { deleted: 2 });
  assert.deepEqual(w.deleted, [["ana", "beto"]]);
  assert.deepEqual(
    w.emitted.map((e) => [e.name, e.payload.orgId]),
    [["inbox.changed", "org1"], ["pipeline.changed", "org1"], ["bookings.changed", "org1"]],
  );
});

test("un vendedor con permiso solo cuenta y elimina los contactos que ve (sus fuentes)", async () => {
  const w = world(SELLER_WITH_DELETE);
  const impact = await w.svc.impact(w.userId, ["ana", "beto", "caro"]);
  assert.equal(impact.contacts, 2, "beto es de otra fuente: ni se cuenta");
  assert.equal(impact.conversations, 1);
  assert.deepEqual(await w.svc.delete(w.userId, ["ana", "beto", "caro"]), { deleted: 2 });
  assert.deepEqual(w.deleted, [["ana", "caro"]]);
});

test("con alcance «solo sus chats», solo los contactos de chats asignados a esa persona", async () => {
  ROWS[1]!.assignedTo = "u1";
  try {
    const w = world({ ...SELLER_WITH_DELETE, permissions: { ...SELLER_WITH_DELETE.permissions, scope: "assigned" } });
    assert.deepEqual(await w.svc.delete(w.userId, ["ana", "beto"]), { deleted: 1 });
    assert.deepEqual(w.deleted, [["beto"]]);
  } finally {
    delete ROWS[1]!.assignedTo;
  }
});

test("repetidos cuentan una vez; si no queda ninguno visible, no se borra ni se avisa", async () => {
  const w = world({ role: "ADMIN" });
  assert.equal((await w.svc.impact(w.userId, ["ana", "ana", "no-existe"])).contacts, 1);
  const none = world(SELLER_WITH_DELETE);
  assert.deepEqual(await none.svc.impact(none.userId, ["beto"]), { contacts: 0, conversations: 0, messages: 0, deals: 0, bookings: 0, emails: 0 });
  assert.deepEqual(await none.svc.delete(none.userId, ["beto"]), { deleted: 0 });
  assert.deepEqual(none.deleted, []);
  assert.deepEqual(none.emitted, []);
});

test("los esquemas: de 1 a 500 contactos; «delete» es una acción del tablero", () => {
  assert.equal(deleteContactsSchema.safeParse({ ids: [] }).success, false);
  assert.equal(deleteContactsSchema.safeParse({ ids: Array.from({ length: 501 }, (_, i) => `c${i}`) }).success, false);
  assert.equal(deleteContactsSchema.safeParse({ ids: ["a"] }).success, true);
  assert.equal(bulkDealsSchema.safeParse({ ids: ["d1"], action: "delete" }).success, true);
});

// ── Oportunidades ───────────────────────────────────────────
function board(user: User, existing: string[] = ["d1", "d2"]) {
  const wheres: unknown[] = [];
  const emitted: string[] = [];
  const prisma = {
    user: {
      findUnique: async () => ({ role: user.role, permissions: user.permissions ?? null, sources: (user.sources ?? []).map((sourceId) => ({ sourceId })) }),
    },
    deal: {
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        wheres.push(where);
        return { count: where.id.in.filter((id) => existing.includes(id)).length };
      },
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const perms = new PermissionsService(prisma as any);
  const events = { emit: (name: string) => emitted.push(name) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const svc = new PipelineService(prisma as any, { orgId: () => "org1" } as any, events as any, {} as any, perms);
  return { svc, wheres, emitted };
}

test("oportunidades: sin permiso no se elimina ni una (antes podía cualquiera)", async () => {
  const b = board({ role: "AGENT", sources: ["s1"] });
  await assert.rejects(b.svc.deleteDeal("d1", "u1"), ForbiddenException);
  await assert.rejects(b.svc.bulk({ ids: ["d1"], action: "delete" }, "u1"), ForbiddenException);
  await assert.rejects(b.svc.bulk({ ids: ["d1"], action: "delete" }), ForbiddenException, "sin saber quién, no");
  assert.deepEqual(b.wheres, []);
});

test("oportunidades: varias a la vez; las que no están cuentan como saltadas", async () => {
  const b = board({ role: "ADMIN" }, ["d1"]);
  assert.deepEqual(await b.svc.bulk({ ids: ["d1", "d2", "d2"], action: "delete" }, "u1"), { updated: 1, skipped: 1 });
  assert.deepEqual(b.wheres, [{ id: { in: ["d1", "d2"] } }]);
  assert.deepEqual(b.emitted, ["pipeline.changed"]);
  await assert.rejects(b.svc.deleteDeal("d9", "u1"), NotFoundException);
});

test("oportunidades: un vendedor con permiso solo elimina las de contactos que ve", async () => {
  const b = board(SELLER_WITH_DELETE);
  assert.deepEqual(await b.svc.deleteDeal("d1", "u1"), { ok: true });
  assert.deepEqual(b.wheres, [{ id: { in: ["d1"] }, contact: { sourceId: { in: ["s1"] } } }]);
});
