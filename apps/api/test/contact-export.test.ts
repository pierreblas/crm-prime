/**
 * Exportar contactos: la lista entera por tramos. Sin base de datos: se mira
 * lo que el controlador le pide a Prisma y lo que devuelve.
 *
 * Reglas que se comprueban:
 *  - Solo un administrador (es la cartera completa de la empresa).
 *  - Va por id y no por número de página: si entra o se borra un contacto a
 *    mitad de la exportación, ninguno se repite ni se salta.
 *  - El total solo se cuenta en el primer tramo.
 *  - La búsqueda y el alcance de quien pide se respetan en todos los tramos.
 *  - La ruta «export» va antes que «:id»: si no, Nest la tomaría por un contacto.
 *
 *   npm run test:contactexport --workspace=apps/api
 */
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { CONTACT_EXPORT_PAGE_SIZE, Role } from "@crm/shared";
import { ContactsController } from "../src/modules/contacts/contacts.controller";
import { ROLES_KEY } from "../src/common/decorators/roles.decorator";
import { RolesGuard } from "../src/common/guards/roles.guard";

type Args = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const row = (i: number) => ({
  id: `c${String(i).padStart(5, "0")}`,
  orgId: "org1",
  phone: `+519${String(10000000 + i)}`,
  name: `Contacto ${i}`,
  waUsername: null,
  optIn: true,
  lastMessageAt: null,
  createdAt: new Date("2026-11-07T15:30:00.000Z"),
  metadata: { ciudad: "Lima", utm_source: "facebook" },
  currency: null,
  origin: "import",
  originDetail: null,
  sourceId: null,
  source: null,
  tags: [{ tag: { name: "cliente", color: null } }],
  conversations: [],
});

async function exportPage(stored: number, opts: { after?: string; search?: string; scope?: Args | null } = {}) {
  const asked: { find?: Args; count?: Args; counted: number; logged: string[] } = { counted: 0, logged: [] };
  const ctrl = Object.create(ContactsController.prototype) as Record<string, unknown>;
  ctrl.prisma = {
    contact: {
      count: async (a: Args) => ((asked.count = a), asked.counted++, stored),
      findMany: async (a: Args) => ((asked.find = a), Array.from({ length: Math.min(stored, a.take) }, (_, i) => row(i + 1))),
    },
  };
  ctrl.perms = { contactWhere: async () => opts.scope ?? null, canSeePhone: async () => true };
  ctrl.tenant = { orgId: () => "org1" };
  ctrl.logger = { log: (m: string) => asked.logged.push(m) };
  const res = await (ctrl as unknown as ContactsController).exportPage({ sub: "yo" } as never, opts.search, opts.after);
  return { res, asked };
}

test("solo un administrador puede exportar", () => {
  const handler = ContactsController.prototype.exportPage;
  assert.deepEqual(Reflect.getMetadata(ROLES_KEY, handler), [Role.ADMIN]);
  assert.ok((Reflect.getMetadata("__guards__", handler) as unknown[]).includes(RolesGuard));
});

test("la ruta «export» va antes que «:id»", () => {
  const names = Object.getOwnPropertyNames(ContactsController.prototype);
  assert.equal(Reflect.getMetadata("path", ContactsController.prototype.exportPage), "export");
  assert.equal(Reflect.getMetadata("path", ContactsController.prototype.one), ":id");
  assert.ok(names.indexOf("exportPage") < names.indexOf("one"));
});

test("primer tramo: 500 contactos, el total y por dónde seguir", async () => {
  const { res, asked } = await exportPage(1234);
  assert.equal(res.items.length, CONTACT_EXPORT_PAGE_SIZE);
  assert.equal(res.total, 1234);
  assert.equal(res.next, res.items.at(-1)!.id);
  // Pide uno de más para saber si quedan, y no lo devuelve.
  assert.equal(asked.find!.take, CONTACT_EXPORT_PAGE_SIZE + 1);
  assert.deepEqual(asked.find!.orderBy, { id: "asc" });
  assert.equal(JSON.stringify(asked.find!.where).includes('"gt"'), false);
  assert.equal(asked.logged.length, 1, "queda en el registro quién exportó");
  assert.match(asked.logged[0]!, /usuario yo, empresa org1, 1234 contactos/);
});

test("cada contacto sale con lo mismo que una fila de la lista", async () => {
  const { res } = await exportPage(1);
  const c = res.items[0]!;
  assert.equal(c.phone, "+51910000001");
  assert.deepEqual(c.tags, [{ name: "cliente", color: null }]);
  assert.deepEqual(c.fields, { ciudad: "Lima" });
  assert.deepEqual(c.attribution.utms, { utm_source: "facebook" });
  assert.equal(c.createdAt, "2026-11-07T15:30:00.000Z");
});

test("tramos siguientes: desde el último id, sin volver a contar ni a registrar", async () => {
  const { res, asked } = await exportPage(1234, { after: "c00500" });
  assert.equal(res.total, null);
  assert.equal(asked.counted, 0);
  assert.equal(asked.logged.length, 0);
  assert.deepEqual(asked.find!.where.AND[1], { id: { gt: "c00500" } });
});

test("último tramo: no hay más", async () => {
  assert.equal((await exportPage(500)).res.next, null);
  assert.equal((await exportPage(37)).res.next, null);
  const vacio = await exportPage(0);
  assert.deepEqual({ items: vacio.res.items, next: vacio.res.next, total: vacio.res.total }, { items: [], next: null, total: 0 });
});

test("la búsqueda y el alcance valen para la lista y para el total", async () => {
  const scope = { sourceId: { in: ["s1"] } };
  const { asked } = await exportPage(10, { search: "ana", scope });
  const where = asked.find!.where;
  assert.equal(where.AND[1], scope);
  assert.ok(JSON.stringify(where.AND[0]).includes('"contains":"ana"'));
  assert.deepEqual(asked.count!.where, where);
  const after = await exportPage(10, { search: "ana", scope, after: "c00003" });
  assert.equal(after.asked.find!.where.AND[0].AND[1], scope);
});

test("un «after» desmedido se recorta", async () => {
  const { asked } = await exportPage(10, { after: "x".repeat(500) });
  assert.equal(asked.find!.where.AND[1].id.gt.length, 64);
});
