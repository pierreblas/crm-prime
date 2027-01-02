/**
 * Copia de los datos de la empresa: las listas por tramos. Sin base de datos:
 * se mira lo que el controlador le pide a Prisma y lo que devuelve.
 *
 * Reglas que se comprueban:
 *  - Todas las rutas son solo del administrador.
 *  - Mensajes e historial van por (fecha, id): en orden, sin repetir ni saltar
 *    aunque entren mensajes a mitad de la copia.
 *  - El total solo se cuenta en el primer tramo, y ahí queda registrado quién la pidió.
 *  - Las notas no llevan empresa propia: el filtro por empresa va a mano.
 *  - Nunca se pide a la base un token ni una clave.
 *
 *   npm run test:accountexport --workspace=apps/api
 */
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { BadRequestException } from "@nestjs/common";
import { ACCOUNT_EXPORT_DOCS_PAGE_SIZE, ACCOUNT_EXPORT_PAGE_SIZE, Role } from "@crm/shared";
import { ExportController } from "../src/modules/export/export.controller";
import { ROLES_KEY } from "../src/common/decorators/roles.decorator";
import { RolesGuard } from "../src/common/guards/roles.guard";

type Args = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const at = (i: number) => new Date(Date.UTC(2026, 10, 7, 15, 0, i));

const message = (i: number, over: Args = {}) => ({
  id: `m${String(i).padStart(5, "0")}`,
  conversationId: "cv1",
  createdAt: at(i),
  direction: "INBOUND",
  type: "TEXT",
  author: "CONTACT",
  content: `hola ${i}`,
  mediaUrl: null,
  mediaPurgedAt: null,
  transcript: null,
  note: null,
  status: "DELIVERED",
  conversation: {
    channelKind: "whatsapp",
    contact: { name: "Ana", phone: "+51987654321" },
    channel: { displayPhoneNumber: "+51 999 111 222", label: "Ventas" },
    metaPage: null,
    tiktokAccount: null,
  },
  ...over,
});

/** Un modelo de Prisma de mentira: apunta lo que se le pide y devuelve `rows` (recortado a `take`). */
function model(rows: Args[], total = rows.length) {
  const asked: { find: Args[]; count: Args[] } = { find: [], count: [] };
  return {
    asked,
    findMany: async (a: Args) => (asked.find.push(a), a.take ? rows.slice(0, a.take) : rows),
    count: async (a: Args) => (asked.count.push(a), total),
    findUnique: async (a: Args) => (asked.find.push(a), rows[0] ?? null),
  };
}

function controller(prisma: Args, pipeline: Args = {}) {
  const logged: string[] = [];
  const ctrl = Object.create(ExportController.prototype) as Record<string, unknown>;
  ctrl.prisma = prisma;
  ctrl.tenant = { orgId: () => "org1" };
  ctrl.pipeline = pipeline;
  ctrl.logger = { log: (m: string) => logged.push(m) };
  return { ctrl: ctrl as unknown as ExportController, logged };
}

const me = { sub: "yo" } as never;

test("todas las rutas de la copia son solo del administrador", () => {
  const routes = ["summary", "messages", "notes", "deals", "dealEvents", "knowledge"] as const;
  for (const name of routes) {
    const handler = ExportController.prototype[name];
    assert.deepEqual(Reflect.getMetadata(ROLES_KEY, handler), [Role.ADMIN], name);
    assert.ok((Reflect.getMetadata("__guards__", handler) as unknown[]).includes(RolesGuard), name);
  }
  assert.equal(Reflect.getMetadata("path", ExportController), "export");
  // Ninguna ruta pública de más: lo que hay son estas seis.
  const declared = Object.getOwnPropertyNames(ExportController.prototype).filter((n) => n !== "constructor" && Reflect.hasMetadata("path", ExportController.prototype[n as never]));
  assert.deepEqual(declared.sort(), [...routes].sort());
});

test("mensajes, primer tramo: mil, el total, por dónde seguir y constancia de quién lo pidió", async () => {
  const rows = Array.from({ length: ACCOUNT_EXPORT_PAGE_SIZE + 5 }, (_, i) => message(i + 1));
  const messages = model(rows, 2345);
  const { ctrl, logged } = controller({ message: messages });
  const res = await ctrl.messages(me);
  assert.equal(res.items.length, ACCOUNT_EXPORT_PAGE_SIZE);
  assert.equal(res.total, 2345);
  const last = rows[ACCOUNT_EXPORT_PAGE_SIZE - 1]!;
  assert.equal(res.next, `${last.createdAt.toISOString()}_${last.id}`);
  const find = messages.asked.find[0]!;
  assert.equal(find.take, ACCOUNT_EXPORT_PAGE_SIZE + 1, "pide uno de más para saber si quedan");
  assert.deepEqual(find.orderBy, [{ createdAt: "asc" }, { id: "asc" }]);
  assert.deepEqual(find.where, {});
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /mensajes\): usuario yo, empresa org1, 2345 filas/);
});

test("mensajes, tramos siguientes: desde ese instante, menos lo ya entregado; sin contar ni registrar otra vez", async () => {
  const messages = model([message(7)]);
  const { ctrl, logged } = controller({ message: messages });
  const res = await ctrl.messages(me, "2026-11-07T15:00:06.000Z_m00006");
  assert.deepEqual(messages.asked.find[0]!.where, {
    createdAt: { gte: new Date("2026-11-07T15:00:06.000Z") },
    NOT: { createdAt: new Date("2026-11-07T15:00:06.000Z"), id: { lte: "m00006" } },
  });
  assert.equal(res.total, null);
  assert.equal(res.next, null, "era el último tramo");
  assert.equal(messages.asked.count.length, 0);
  assert.equal(logged.length, 0);
});

test("un «desde dónde seguir» que no se entiende se rechaza, no se ignora", async () => {
  const { ctrl } = controller({ message: model([]) });
  for (const bad of ["m00006", "no-es-fecha_m1", "2026-11-07T15:00:06.000Z_", "_m1"]) {
    await assert.rejects(() => ctrl.messages(me, bad), BadRequestException, bad);
  }
});

test("cada mensaje sale con palabras: quién, tipo, adjunto y estado", async () => {
  const rows = [
    message(1),
    message(2, { direction: "OUTBOUND", author: "AI", status: "READ" }),
    message(3, { direction: "OUTBOUND", author: "HUMAN", type: "DOCUMENT", content: null, mediaUrl: null, mediaPurgedAt: new Date(), status: "FAILED" }),
    message(4, { type: "AUDIO", content: null, mediaUrl: "storage://abc", transcript: "Llego mañana", note: "" }),
    message(5, {
      conversation: { channelKind: "instagram", contact: { name: null, phone: "IG.99" }, channel: null, metaPage: { name: "Tienda Ana" }, tiktokAccount: null },
    }),
  ];
  const { ctrl } = controller({ message: model(rows) });
  const { items } = await ctrl.messages(me);
  assert.deepEqual(items[0], {
    id: "m00001", conversationId: "cv1", at: "2026-11-07T15:00:01.000Z", contactName: "Ana", contactPhone: "+51987654321",
    channel: "whatsapp", line: "+51 999 111 222", author: "contact", type: "text", text: "hola 1", attachment: "none",
    transcript: null, detail: null, status: null,
  });
  assert.deepEqual([items[1]!.author, items[1]!.status], ["ai", "read"]);
  assert.deepEqual([items[2]!.author, items[2]!.type, items[2]!.attachment, items[2]!.status], ["human", "document", "purged", "failed"]);
  assert.deepEqual([items[3]!.attachment, items[3]!.transcript, items[3]!.detail], ["stored", "Llego mañana", null]);
  assert.deepEqual([items[4]!.channel, items[4]!.line, items[4]!.contactName], ["instagram", "Tienda Ana", null]);
});

test("notas: el filtro por empresa va a mano, en la lista y en la cuenta", async () => {
  const notes = model([
    { id: "n1", conversationId: "cv1", body: "Llamar el lunes", createdAt: at(1), author: { name: null, email: "luis@x.test" }, conversation: { contact: { name: "Ana", phone: "+51987654321" } } },
  ]);
  const { ctrl } = controller({ note: notes });
  const first = await ctrl.notes(me);
  assert.deepEqual(notes.asked.find[0]!.where, { conversation: { orgId: "org1" } });
  assert.deepEqual(notes.asked.count[0]!.where, { conversation: { orgId: "org1" } });
  assert.deepEqual(first.items[0], { id: "n1", conversationId: "cv1", at: at(1).toISOString(), contactName: "Ana", contactPhone: "+51987654321", author: "luis@x.test", body: "Llamar el lunes" });
  await ctrl.notes(me, "n1");
  assert.deepEqual(notes.asked.find[1]!.where, { AND: [{ conversation: { orgId: "org1" } }, { id: { gt: "n1" } }] });
  assert.equal(notes.asked.count.length, 1, "el total solo se cuenta una vez");
});

test("oportunidades: situación, valor como número y campos del lead como texto", async () => {
  const base = {
    title: "Ventana", value: null, currency: "USD", discardedAt: null, closedAt: null, createdAt: at(1), lostReason: null, fields: null,
    contact: { name: "Ana", phone: "+51987654321" }, stage: { name: "Nuevo", isWon: false, isLost: false, pipeline: { name: "Ventas" } }, owner: null,
  };
  const deals = model([
    { ...base, id: "d1" },
    { ...base, id: "d2", value: "1250.50", stage: { ...base.stage, name: "Ganado", isWon: true }, closedAt: at(9), owner: { name: "Luis", email: "l@x.test" }, fields: { curso: "Excel", vacio: "", n: 3 } },
    { ...base, id: "d3", stage: { ...base.stage, name: "Perdido", isLost: true }, lostReason: "Precio" },
    // Descartada manda sobre la etapa: no era una venta.
    { ...base, id: "d4", discardedAt: at(5), stage: { ...base.stage, isWon: true } },
  ]);
  const { ctrl } = controller({ deal: deals });
  const { items, next, total } = await ctrl.deals(me);
  assert.deepEqual(items.map((d) => d.state), ["open", "won", "lost", "discarded"]);
  assert.deepEqual([items[1]!.value, items[1]!.owner, items[1]!.closedAt, items[1]!.pipeline], [1250.5, "Luis", at(9).toISOString(), "Ventas"]);
  assert.deepEqual(items[1]!.fields, { curso: "Excel", n: "3" });
  assert.deepEqual(items[0]!.fields, {});
  assert.equal(items[2]!.lostReason, "Precio");
  assert.deepEqual([next, total], [null, 4]);
  assert.deepEqual(deals.asked.find[0]!.orderBy, { id: "asc" });
  await ctrl.deals(me, "d4");
  assert.deepEqual(deals.asked.find[1]!.where, { id: { gt: "d4" } });
});

test("historial: con nombres en vez de códigos y el título de su oportunidad", async () => {
  const events = model([
    { id: "e1", orgId: "org1", dealId: "d1", kind: "stage", fromStageId: "s1", toStageId: "s2", meta: null, actor: "ai", createdAt: at(1) },
    { id: "e2", orgId: "org1", dealId: "d2", kind: "lost_reason", fromStageId: null, toStageId: null, meta: { reason: "Precio" }, actor: "user:u1", createdAt: at(2) },
  ]);
  const deals = model([{ id: "d1", title: "Ventana" }]);
  const described: Args[] = [];
  const pipeline = {
    describeDealEvents: async (rows: Args[]) => {
      described.push(rows);
      return rows.map((r) => ({ id: r.id, kind: r.kind, fromStage: r.fromStageId ? "Nuevo" : null, toStage: r.toStageId ? "Cotizado" : null, actor: { kind: "ai", label: "Agente de IA" }, detail: r.kind === "lost_reason" ? "Precio" : null, createdAt: "" }));
    },
  };
  const { ctrl } = controller({ dealEvent: events, deal: deals }, pipeline);
  const { items, total } = await ctrl.dealEvents(me);
  assert.equal(total, 2);
  assert.deepEqual(items[0], { id: "e1", dealId: "d1", dealTitle: "Ventana", at: at(1).toISOString(), kind: "stage", fromStage: "Nuevo", toStage: "Cotizado", actor: "Agente de IA", detail: null });
  // La oportunidad ya no existe: el movimiento sale igual, sin título.
  assert.deepEqual([items[1]!.dealTitle, items[1]!.detail], ["", "Precio"]);
  assert.deepEqual(deals.asked.find[0]!.where, { id: { in: ["d1", "d2"] } });
  assert.deepEqual(events.asked.find[0]!.orderBy, [{ createdAt: "asc" }, { id: "asc" }]);
  assert.equal(described[0]!.length, 2);
});

test("documentos de conocimiento: de pocos en pocos, con su texto", async () => {
  const rows = Array.from({ length: ACCOUNT_EXPORT_DOCS_PAGE_SIZE + 1 }, (_, i) => ({ id: `k${String(i).padStart(3, "0")}`, title: `Doc ${i}`, source: null, isActive: i !== 1, createdAt: at(i), content: "texto" }));
  const docs = model(rows, 40);
  const { ctrl } = controller({ knowledgeDoc: docs });
  const res = await ctrl.knowledge(me);
  assert.equal(res.items.length, ACCOUNT_EXPORT_DOCS_PAGE_SIZE);
  assert.equal(res.next, rows[ACCOUNT_EXPORT_DOCS_PAGE_SIZE - 1]!.id);
  assert.equal(res.total, 40);
  assert.deepEqual(res.items[1], { id: "k001", title: "Doc 1", source: null, active: false, createdAt: at(1).toISOString(), content: "texto" });
});

test("resumen: cuánto hay de cada cosa y el nombre de la empresa", async () => {
  const counted = (n: number) => model([], n);
  const prisma = {
    organization: model([{ name: "Inmobiliaria Andes" }]),
    contact: counted(36), conversation: counted(30), message: counted(139), note: counted(2),
    deal: counted(12), dealEvent: counted(61), knowledgeDoc: counted(3), flow: counted(4),
  };
  const { ctrl } = controller(prisma);
  assert.deepEqual(await ctrl.summary(), {
    company: "Inmobiliaria Andes", contacts: 36, conversations: 30, messages: 139, notes: 2, deals: 12, dealEvents: 61, knowledgeDocs: 3, flows: 4,
  });
  assert.deepEqual(prisma.organization.asked.find[0]!.where, { id: "org1" });
  assert.deepEqual(prisma.note.asked.count[0]!.where, { conversation: { orgId: "org1" } });
});

test("nunca se pide a la base un token ni una clave", async () => {
  const prisma = {
    message: model([message(1)]), note: model([]), deal: model([]), dealEvent: model([]), knowledgeDoc: model([]),
  };
  const { ctrl } = controller(prisma, { describeDealEvents: async () => [] });
  await ctrl.messages(me);
  await ctrl.notes(me);
  await ctrl.deals(me);
  await ctrl.knowledge(me);
  const asked = JSON.stringify([prisma.message.asked, prisma.note.asked, prisma.deal.asked, prisma.knowledgeDoc.asked]);
  for (const secret of ["accessToken", "refreshToken", "password", "secret", "apiKey"]) {
    assert.equal(asked.toLowerCase().includes(secret.toLowerCase()), false, secret);
  }
  // Los mensajes y las oportunidades se piden campo a campo (`select`), no la fila entera.
  assert.ok(prisma.message.asked.find[0]!.select && !prisma.message.asked.find[0]!.include);
  assert.ok(prisma.deal.asked.find[0]!.select && !prisma.deal.asked.find[0]!.include);
  assert.deepEqual(Object.keys(prisma.message.asked.find[0]!.select.conversation.select.channel.select).sort(), ["displayPhoneNumber", "label"]);
});
