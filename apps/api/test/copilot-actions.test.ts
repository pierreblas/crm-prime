/**
 * Lo que el copiloto puede HACER, que es proponerlo: mover y crear
 * oportunidades, asignar chats, etiquetar, dejar notas y borradores y agendar.
 *
 * Tres cosas que no pueden fallar: proponer no escribe nada; confirmar vuelve
 * a comprobarlo todo con los permisos de quien confirma (lo que manda el
 * navegador no es de fiar); y deshacer solo deshace lo que firmó el servidor.
 *
 *   npm run test:copilotactions --workspace=apps/api
 */
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { COPILOT_MAX_ACTIONS, DEFAULT_AGENT_PERMISSIONS, FULL_PERMISSIONS, type CopilotAction, type UserPermissions } from "@crm/shared";
import { AdminCopilotService } from "../src/modules/ai/admin-copilot.service";
import { AdminCopilotTools } from "../src/modules/ai/admin-copilot.tools";
import { CopilotActionsService, type ProposeContext } from "../src/modules/ai/copilot-actions.service";
import { choicesFromReply, claimsDone } from "../src/modules/ai/copilot-claims";
import { CopilotSalesTools } from "../src/modules/ai/copilot-sales.tools";
import { readUndo, signUndo } from "../src/modules/ai/copilot-undo";
import type { CopilotViewer } from "../src/modules/ai/copilot-viewer";
import { PermissionsService } from "../src/modules/permissions/permissions.service";
import type { LlmRequest, LlmResponse } from "../src/modules/ai/llm.types";

process.env.JWT_ACCESS_SECRET = "secreto-de-prueba-para-el-deshacer";

type Handler = (args: any) => unknown;
const HOUR = 3_600_000;

/** Prisma de mentira que apunta cada llamada: modelo, operación y argumentos. */
function db(over: Record<string, Record<string, Handler>> = {}) {
  const calls: { model: string; op: string; args: any }[] = [];
  const prisma = new Proxy(
    {},
    {
      get: (_, model: string) =>
        new Proxy(
          {},
          {
            get: (_, op: string) => async (args: any) => {
              calls.push({ model, op, args });
              const fn = over[model]?.[op];
              if (fn) return fn(args);
              if (op === "count") return 0;
              if (op === "findUnique" || op === "findFirst") return null;
              if (op === "deleteMany" || op === "updateMany") return { count: 0 };
              return [];
            },
          },
        ),
    },
  ) as any;
  const writes = () => calls.filter((c) => /^(create|update|upsert|delete)/.test(c.op));
  return { prisma, calls, writes };
}

const tenant = { orgId: () => "org-1" } as any;

/** Los servicios de la app, apuntando lo que se les pide. */
function deps(over: { slots?: any[]; confirmOnCreate?: boolean } = {}) {
  const done: { what: string; args: any[] }[] = [];
  const note = (what: string) => (...args: any[]) => {
    done.push({ what, args });
    if (what === "createDeal") return { id: "d-new", stageId: args[0].stageId ?? "st-1" };
    if (what === "addNote") return { id: "n-1" };
    return {};
  };
  const pipeline = { moveDeal: note("moveDeal"), createDeal: note("createDeal"), removeJustCreated: note("removeJustCreated") } as any;
  const messaging = { assignConversation: note("assignConversation"), addNote: note("addNote") } as any;
  const bookings = {
    settings: async () => ({ timezone: "America/Lima", confirmOnCreate: over.confirmOnCreate ?? false }),
    slots: async () => over.slots ?? [],
    create: note("book"),
  } as any;
  const emitted: { event: string; payload: any }[] = [];
  const events = { emit: (event: string, payload: any) => (emitted.push({ event, payload }), true) } as any;
  return { pipeline, messaging, bookings, events, done, emitted };
}

function actionsWith(prisma: any, d = deps()) {
  return { svc: new CopilotActionsService(prisma, tenant, d.pipeline, d.messaging, d.bookings, d.events), ...d };
}

const ADMIN: CopilotViewer = {
  userId: "u1",
  isAdmin: true,
  perms: FULL_PERMISSIONS,
  conversationWhere: null,
  contactWhere: null,
  timeZone: "America/Lima",
};
function seller(perms: Partial<UserPermissions> = {}): CopilotViewer {
  return {
    userId: "u2",
    isAdmin: false,
    perms: { ...DEFAULT_AGENT_PERMISSIONS, ...perms },
    conversationWhere: { contact: { sourceId: { in: ["s1"] } } },
    contactWhere: { sourceId: { in: ["s1"] } },
    timeZone: "America/Lima",
  };
}
const SCOPE = /"sourceId":\{"in":\["s1"\]\}/;
const ctx = (over: Partial<ProposeContext> = {}): ProposeContext => ({ readChats: new Set(), evidence: [], proposed: 0, ...over });

// ── Datos de ejemplo ───────────────────────────────────────────
const CARLOS = { id: "ct-1", name: "Carlos Ruiz", phone: "+51911111111", lastMessageAt: new Date(Date.now() - 72 * HOUR) };
const STAGES = [
  { id: "st-1", name: "Contactado", order: 0, isWon: false, isLost: false, pipelineId: "p1" },
  { id: "st-2", name: "Propuesta enviada", order: 1, isWon: false, isLost: false, pipelineId: "p1" },
  { id: "st-3", name: "Ganado", order: 2, isWon: true, isLost: false, pipelineId: "p1" },
  { id: "st-4", name: "Perdido", order: 3, isWon: false, isLost: true, pipelineId: "p1" },
];
const DEAL = { id: "d1", title: "Curso Excel", value: 300, currency: "USD", stageId: "st-1", stage: { name: "Contactado", isWon: false, isLost: false, pipelineId: "p1" } };

/** Carlos, encontrado por su chat c1, con una oportunidad en «Contactado». */
function carlosWorld(extra: Record<string, Record<string, Handler>> = {}) {
  return db({
    conversation: { findFirst: ({ where }) => (where.id === "c1" ? { id: "c1", contact: CARLOS } : null), ...(extra.conversation ?? {}) },
    deal: { findMany: () => [DEAL], ...(extra.deal ?? {}) },
    pipelineStage: { findMany: () => STAGES, findUnique: () => ({ conversionEvents: [] }), ...(extra.pipelineStage ?? {}) },
    ...Object.fromEntries(Object.entries(extra).filter(([k]) => !["conversation", "deal", "pipelineStage"].includes(k))),
  });
}

// ══ Proponer ═══════════════════════════════════════════════════

test("mover: encuentra al cliente por su chat, su oportunidad y la etapa por nombre, y no escribe nada", async () => {
  const { prisma, writes } = carlosWorld();
  const { svc, done } = actionsWith(prisma);

  const out = await svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "propuesta enviada" }, ADMIN, ctx());

  assert.equal(out.proposals.length, 1);
  const p = out.proposals[0]!;
  assert.deepEqual(p.action, { type: "move_deal", dealId: "d1", stageId: "st-2" });
  assert.equal(p.subject, "Carlos Ruiz · Curso Excel");
  assert.equal(p.from, "Contactado");
  assert.equal(p.to, "Propuesta enviada");
  assert.equal(p.link, "/?c=c1");
  assert.equal(p.warning, undefined);
  assert.match(out.text, /falta que la persona lo confirme/);
  assert.equal(writes().length, 0, "proponer no escribe en la base");
  assert.equal(done.length, 0, "ni llama a ningún servicio que cambie algo");
});

test("mover: «ganada» y «perdida» van a la etapa de ganado o perdido del embudo, con su motivo", async () => {
  const { prisma } = carlosWorld();
  const { svc } = actionsWith(prisma);

  const won = await svc.propose("propose_move_deal", { clientes: ["c1abc234"], etapa: "ganada" }, ADMIN, ctx());
  // «c1abc234» no es un chat que exista: cae a buscarlo por nombre y no lo encuentra.
  assert.equal(won.proposals.length, 0);

  const ok = await svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "Ganada" }, ADMIN, ctx());
  assert.equal((ok.proposals[0]!.action as any).stageId, "st-3");

  const lost = await svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "perdida", motivo: "Le pareció caro" }, ADMIN, ctx());
  assert.deepEqual(lost.proposals[0]!.action, { type: "move_deal", dealId: "d1", stageId: "st-4", lostReason: "Le pareció caro" });
  assert.match(lost.proposals[0]!.detail!, /Le pareció caro/);
});

test("mover: con dos clientes del mismo nombre no elige: los devuelve para preguntar, con su chat", async () => {
  const { prisma } = db({
    contact: {
      findMany: () => [
        { id: "ct-1", name: "Carlos Ruiz", phone: "+51911111111", lastMessageAt: new Date(Date.now() - 72 * HOUR), conversations: [{ id: "c1" }] },
        { id: "ct-2", name: "Carlos Pérez", phone: "+51922222222", lastMessageAt: new Date(Date.now() - 2 * HOUR), conversations: [{ id: "c2" }] },
      ],
    },
  });
  const { svc } = actionsWith(prisma);

  const out = await svc.propose("propose_move_deal", { clientes: ["Carlos"], etapa: "Propuesta enviada" }, ADMIN, ctx());

  assert.equal(out.proposals.length, 0);
  assert.match(out.text, /Hay 2 clientes que coinciden con «Carlos»/);
  assert.match(out.text, /no elijas tú/);
  assert.deepEqual(
    out.choices.map((c) => c.send),
    ["Carlos Ruiz (chat /?c=c1)", "Carlos Pérez (chat /?c=c2)"],
  );
});

test("mover: un nombre exacto entre varios parecidos sí se resuelve", async () => {
  const { prisma } = db({
    contact: {
      findMany: () => [
        { id: "ct-1", name: "Ana", phone: "+51911111111", lastMessageAt: null, conversations: [{ id: "c1" }] },
        { id: "ct-2", name: "Ana María Soto", phone: "+51922222222", lastMessageAt: null, conversations: [{ id: "c2" }] },
      ],
    },
    deal: { findMany: ({ where }) => (where.contactId === "ct-1" ? [DEAL] : []) },
    pipelineStage: { findMany: () => STAGES, findUnique: () => ({ conversionEvents: [] }) },
  });
  const { svc } = actionsWith(prisma);

  const out = await svc.propose("propose_move_deal", { clientes: ["ana"], etapa: "Ganado" }, ADMIN, ctx());

  assert.equal(out.proposals.length, 1);
  assert.equal(out.proposals[0]!.subject, "Ana · Curso Excel");
});

test("mover: una etapa que no existe devuelve las que hay; una con varias oportunidades pregunta cuál", async () => {
  const one = carlosWorld();
  const a = await actionsWith(one.prisma).svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "Negociación" }, ADMIN, ctx());
  assert.equal(a.proposals.length, 0);
  assert.match(a.text, /no hay una etapa «Negociación»/);
  assert.match(a.text, /«Propuesta enviada»/);
  assert.deepEqual(
    a.choices.map((c) => c.label),
    ["Propuesta enviada", "Ganado", "Perdido"],
    "la etapa en la que ya está no se ofrece",
  );

  const two = carlosWorld({ deal: { findMany: () => [DEAL, { ...DEAL, id: "d2", title: "Curso Power BI" }] } });
  const b = await actionsWith(two.prisma).svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "Ganado" }, ADMIN, ctx());
  assert.equal(b.proposals.length, 0);
  assert.match(b.text, /tiene 2 oportunidades/);
  assert.equal(b.choices.length, 2);

  const named = await actionsWith(two.prisma).svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "Ganado", oportunidad: "power bi" }, ADMIN, ctx());
  assert.equal((named.proposals[0]!.action as any).dealId, "d2");
});

test("mover: si la etapa dispara una automatización o avisa a Meta, la tarjeta lo dice", async () => {
  const withFlow = carlosWorld({ stageAutomation: { findMany: () => [{ flow: { name: "Seguimiento propuesta" } }] } });
  const a = await actionsWith(withFlow.prisma).svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "Propuesta enviada" }, ADMIN, ctx());
  assert.match(a.proposals[0]!.warning!, /Al entrar en «Propuesta enviada» arranca la automatización «Seguimiento propuesta»/);
  assert.match(a.proposals[0]!.warning!, /no se deshace/);
  assert.match(a.text, /Aviso que verá en la tarjeta/);

  // Un flujo con disparador «cambia de etapa» sin etapas elegidas vale para todas; con otras, no.
  const flows = (stageIds: string[]) =>
    carlosWorld({ flow: { findMany: ({ where }) => (JSON.stringify(where).includes("deal_stage") ? [{ name: "Bienvenida", triggers: [{ type: "deal_stage", config: { stageIds } }] }] : []) } });
  const all = await actionsWith(flows([]).prisma).svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "Ganado" }, ADMIN, ctx());
  assert.match(all.proposals[0]!.warning!, /«Bienvenida»/);
  const other = await actionsWith(flows(["st-2"]).prisma).svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "Ganado" }, ADMIN, ctx());
  assert.equal(other.proposals[0]!.warning, undefined);

  // Los eventos de Meta de la etapa solo cuentan si la empresa tiene las conversiones encendidas.
  const events = { pipelineStage: { findMany: () => STAGES, findUnique: () => ({ conversionEvents: [{ eventName: "Purchase" }] }) } };
  const off = await actionsWith(carlosWorld(events).prisma).svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "Ganado" }, ADMIN, ctx());
  assert.equal(off.proposals[0]!.warning, undefined);
  const on = carlosWorld({ ...events, whatsappConnection: { count: () => 1 } });
  const m = await actionsWith(on.prisma).svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "Ganado" }, ADMIN, ctx());
  assert.match(m.proposals[0]!.warning!, /si llegó por un anuncio, se avisa a Meta/);
});

test("un vendedor solo encuentra clientes y chats de su alcance", async () => {
  const { prisma, calls } = db();
  const { svc } = actionsWith(prisma);
  const me = seller();

  await svc.propose("propose_note", { cliente: "/?c=c9", texto: "Llamar el lunes" }, me, ctx());
  await svc.propose("propose_note", { cliente: "Carlos", texto: "Llamar el lunes" }, me, ctx());

  const conv = calls.find((c) => c.model === "conversation" && c.op === "findFirst")!;
  assert.match(JSON.stringify(conv.args.where), SCOPE);
  const contact = calls.find((c) => c.model === "contact" && c.op === "findMany")!;
  assert.match(JSON.stringify(contact.args.where), SCOPE);
  assert.match(JSON.stringify(contact.args.select.conversations.where), SCOPE, "y de ese contacto, solo los chats que puede abrir");
});

test("sin la sección del embudo no hay herramientas de oportunidades, y si el modelo las llama igual, se rechazan", async () => {
  const { prisma, calls } = carlosWorld();
  const { svc } = actionsWith(prisma);
  const noPipeline = seller({ sections: { ...DEFAULT_AGENT_PERMISSIONS.sections, pipeline: false } });

  const names = svc.definitions(noPipeline).map((t) => t.name);
  assert.ok(!names.includes("propose_move_deal") && !names.includes("propose_new_deal"));
  assert.ok(names.includes("propose_note") && names.includes("propose_draft"));
  assert.equal(svc.definitions(ADMIN).length, 7);

  const out = await svc.propose("propose_move_deal", { clientes: ["/?c=c1"], etapa: "Ganado" }, noPipeline, ctx());
  assert.equal(out.proposals.length, 0);
  assert.match(out.text, /no tiene acceso al embudo/);
  assert.equal(calls.length, 0, "ni siquiera consulta");
});

test("crear oportunidad: en la primera etapa del embudo principal, y avisa si ya tiene una abierta", async () => {
  const { prisma, writes } = carlosWorld({
    pipeline: { findFirst: () => ({ id: "p1", name: "Ventas" }) },
    contact: { findUnique: () => ({ currency: "PEN" }) },
    deal: { findFirst: () => ({ title: "Curso Excel", stage: { name: "Contactado" } }) },
  });
  const { svc } = actionsWith(prisma);

  const out = await svc.propose("propose_new_deal", { cliente: "/?c=c1", titulo: "Curso Power BI", valor: 450 }, ADMIN, ctx());

  const p = out.proposals[0]!;
  assert.deepEqual(p.action, { type: "create_deal", contactId: "ct-1", title: "Curso Power BI", value: 450, stageId: "st-1" });
  assert.equal(p.to, "Curso Power BI · 450 PEN · en «Contactado»");
  assert.match(p.detail!, /Ya tiene abierta «Curso Excel»/);
  assert.equal(writes().length, 0);
});

test("asignar: «yo» siempre se puede; a otra persona, solo con el permiso de reasignar", async () => {
  const world = () =>
    carlosWorld({
      user: {
        findMany: () => [
          { id: "u2", name: "Bruno Díaz", email: "bruno@acme.test" },
          { id: "u3", name: "Ana Soto", email: "ana@acme.test" },
        ],
      },
      conversation: {
        findFirst: () => ({ id: "c1", contact: CARLOS }),
        findUnique: () => ({ assignedAgentId: null, assignedAgent: null }),
      },
    });
  const noReassign = seller({ actions: { ...DEFAULT_AGENT_PERMISSIONS.actions, reassign: false } });

  const mine = await actionsWith(world().prisma).svc.propose("propose_assign", { clientes: ["/?c=c1"], vendedor: "yo" }, noReassign, ctx());
  assert.deepEqual(mine.proposals[0]!.action, { type: "assign_chat", conversationId: "c1", userId: "u2" });
  assert.equal(mine.proposals[0]!.from, null);
  assert.equal(mine.proposals[0]!.to, "Bruno Díaz");

  const other = await actionsWith(world().prisma).svc.propose("propose_assign", { clientes: ["/?c=c1"], vendedor: "Ana" }, noReassign, ctx());
  assert.equal(other.proposals.length, 0);
  assert.match(other.text, /no tiene permiso para asignar chats a otros/);

  const allowed = await actionsWith(world().prisma).svc.propose("propose_assign", { clientes: ["/?c=c1"], vendedor: "ana" }, seller(), ctx());
  assert.deepEqual(allowed.proposals[0]!.action, { type: "assign_chat", conversationId: "c1", userId: "u3" });

  const nobody = await actionsWith(world().prisma).svc.propose("propose_assign", { clientes: ["/?c=c1"], vendedor: "nadie" }, ADMIN, ctx());
  assert.equal(nobody.proposals.length, 0, "ya estaba sin asignar");
  assert.match(nobody.text, /ya está sin asignar/);
});

test("etiquetas: solo propone lo que cambia, con el nombre que ya existe, y marca las nuevas", async () => {
  const { prisma, writes } = carlosWorld({
    tag: { findMany: () => [{ name: "VIP" }, { name: "Frío" }] },
    contactTag: { findMany: () => [{ tag: { name: "Frío" } }] },
  });
  const { svc } = actionsWith(prisma);

  const out = await svc.propose("propose_tags", { clientes: ["/?c=c1"], poner: ["vip", "Retomar", "frío"], quitar: ["FRÍO", "Inexistente"] }, ADMIN, ctx());

  const p = out.proposals[0]!;
  assert.deepEqual(p.action, { type: "tag_contact", contactId: "ct-1", add: ["VIP", "Retomar"], remove: ["Frío"] });
  assert.equal(p.detail, "Etiqueta nueva: Retomar");
  assert.equal(writes().length, 0, "la etiqueta nueva no se crea hasta que confirme");
});

test("etiquetas: si hay un flujo que arranca con esa etiqueta, la tarjeta lo dice", async () => {
  const { prisma } = carlosWorld({
    flow: { findMany: ({ where }) => (JSON.stringify(where).includes("tag_added") ? [{ name: "Reactivar", triggers: [{ type: "tag_added", config: { tags: ["retomar"] } }] }] : []) },
  });
  const { svc } = actionsWith(prisma);

  const hit = await svc.propose("propose_tags", { clientes: ["/?c=c1"], poner: ["Retomar"] }, ADMIN, ctx());
  assert.match(hit.proposals[0]!.warning!, /arranca el flujo «Reactivar»/);

  const miss = await svc.propose("propose_tags", { clientes: ["/?c=c1"], poner: ["Otra"] }, ADMIN, ctx());
  assert.equal(miss.proposals[0]!.warning, undefined);
});

test("borrador: hay que haber leído el chat, la ventana tiene que estar abierta y las cifras tienen que salir de algo", async () => {
  const open = { channelKind: "whatsapp", windowExpiresAt: new Date(Date.now() + 5 * HOUR), replyDraft: null };
  const world = (conv: any) => carlosWorld({ conversation: { findFirst: () => ({ id: "c1", contact: CARLOS }), findUnique: () => conv } });
  const say = { cliente: "/?c=c1", texto: "Hola Carlos, el curso cuesta S/ 450 y empieza el lunes." };

  const unread = await actionsWith(world(open).prisma).svc.propose("propose_draft", say, ADMIN, ctx());
  assert.equal(unread.proposals.length, 0);
  assert.match(unread.text, /lee su chat con read_conversation \(conversationId "c1"\)/);

  const read = { readChats: new Set(["c1"]) };
  const invented = await actionsWith(world(open).prisma).svc.propose("propose_draft", say, ADMIN, ctx(read));
  assert.equal(invented.proposals.length, 0);
  assert.match(invented.text, /no salen de nada que hayas consultado: S\/ 450/);

  const grounded = await actionsWith(world(open).prisma).svc.propose("propose_draft", say, ADMIN, ctx({ ...read, evidence: ['{"precio":"450 PEN"}'] }));
  assert.deepEqual(grounded.proposals[0]!.action, { type: "save_draft", conversationId: "c1", text: say.texto });
  assert.equal(grounded.proposals[0]!.text, say.texto);

  const closed = { channelKind: "whatsapp", windowExpiresAt: new Date(Date.now() - 50 * HOUR), replyDraft: null };
  const late = await actionsWith(world(closed).prisma).svc.propose("propose_draft", { ...say, texto: "Hola Carlos" }, ADMIN, ctx(read));
  assert.equal(late.proposals.length, 0);
  assert.match(late.text, /no se le puede escribir un mensaje libre/);

  // Instagram deja responder como agente humano hasta 7 días después.
  const instagram = { channelKind: "instagram", windowExpiresAt: new Date(Date.now() - 50 * HOUR), replyDraft: { by: "claude-de-ana" } };
  const ig = await actionsWith(world(instagram).prisma).svc.propose("propose_draft", { ...say, texto: "Hola Carlos" }, ADMIN, ctx(read));
  assert.equal(ig.proposals.length, 1);
  assert.match(ig.proposals[0]!.detail!, /Reemplaza el borrador que dejó «claude-de-ana»/);
});

test("agendar: comprueba la hora; si no está libre devuelve las libres, y avisa si se confirma al cliente", async () => {
  const day = new Date(Date.now() + 5 * 24 * HOUR).toISOString().slice(0, 10);
  // 16:00 en Lima son las 21:00 UTC.
  const at = (time: string, utc: string) => ({ start: `${day}T${utc}:00.000Z`, end: "", date: day, time, staff: { id: "u3", name: "Ana Soto" } });
  const world = () => carlosWorld({ bookingService: { findMany: () => [{ id: "sv1", name: "Consulta inicial", durationMin: 30 }] } });

  const busy = actionsWith(world().prisma, deps({ slots: [at("10:00", "15:00"), at("11:30", "16:30")] }));
  const no = await busy.svc.propose("propose_booking", { cliente: "/?c=c1", fecha: day, hora: "16:00" }, ADMIN, ctx());
  assert.equal(no.proposals.length, 0);
  assert.match(no.text, /no está libre\. Libres ese día: 10:00, 11:30/);
  assert.deepEqual(no.choices.map((c) => c.send), ["A las 10:00", "A las 11:30"]);

  const free = actionsWith(world().prisma, deps({ slots: [at("16:00", "21:00")], confirmOnCreate: true }));
  const yes = await free.svc.propose("propose_booking", { cliente: "/?c=c1", servicio: "consulta", fecha: day, hora: "16:00" }, ADMIN, ctx());
  assert.deepEqual(yes.proposals[0]!.action, {
    type: "book",
    contactId: "ct-1",
    serviceId: "sv1",
    userId: null,
    startAt: `${day}T21:00:00.000Z`,
    conversationId: "c1",
  });
  assert.match(yes.proposals[0]!.to!, /Consulta inicial · .*16:00 · con Ana Soto/);
  assert.match(yes.proposals[0]!.warning!, /le envía la confirmación al cliente/);
  assert.equal(free.done.length, 0, "todavía no reserva");

  const past = await free.svc.propose("propose_booking", { cliente: "/?c=c1", fecha: "2020-01-01", hora: "10:00" }, ADMIN, ctx());
  assert.match(past.text, /ya pasó/);
});

test("una pregunta no prepara más acciones que el máximo", async () => {
  const { prisma } = carlosWorld({ contactTag: { findMany: () => [] } });
  const { svc } = actionsWith(prisma);

  const full = await svc.propose("propose_tags", { clientes: ["/?c=c1"], poner: ["VIP"] }, ADMIN, ctx({ proposed: COPILOT_MAX_ACTIONS }));
  assert.equal(full.proposals.length, 0);
  assert.match(full.text, /es el máximo de una vez/);

  const tight = await svc.propose("propose_tags", { clientes: ["/?c=c1", "/?c=c1", "/?c=c1"], poner: ["VIP"] }, ADMIN, ctx({ proposed: COPILOT_MAX_ACTIONS - 1 }));
  assert.equal(tight.proposals.length, 1);
  assert.match(tight.text, /2 quedaron fuera/);
});

// ══ Hacer ══════════════════════════════════════════════════════

test("confirmar mover: busca la oportunidad con el alcance de quien confirma y la mueve por el servicio de la app", async () => {
  const { prisma, calls } = db({
    deal: { findFirst: () => ({ id: "d1", stageId: "st-1", lostReason: null }) },
    pipelineStage: { findUnique: () => ({ id: "st-2", name: "Propuesta enviada", conversionEvents: [] }) },
  });
  const { svc, done } = actionsWith(prisma);
  const me = seller();

  const res = await svc.run({ type: "move_deal", dealId: "d1", stageId: "st-2" }, me);

  const find = calls.find((c) => c.model === "deal" && c.op === "findFirst")!;
  assert.match(JSON.stringify(find.args.where), SCOPE, "una oportunidad fuera de su alcance no se toca");
  assert.deepEqual(done, [{ what: "moveDeal", args: ["d1", { stageId: "st-2" }] }]);
  assert.ok(res.undo && res.undoUntil);
  assert.deepEqual(readUndo(res.undo!, "org-1", "u2"), { t: "move_deal", dealId: "d1", to: "st-2", back: "st-1", lostReason: null });
});

test("confirmar: lo que manda el navegador no salta permisos ni alcance", async () => {
  const none = db();
  const a = actionsWith(none.prisma);
  await assert.rejects(a.svc.run({ type: "move_deal", dealId: "d-de-otro", stageId: "st-2" }, seller()), /no está en tu alcance/);
  await assert.rejects(a.svc.run({ type: "add_note", conversationId: "c-de-otro", body: "x" }, seller()), /no está en tu alcance/);
  await assert.rejects(a.svc.run({ type: "tag_contact", contactId: "ct-de-otro", add: ["VIP"], remove: [] }, seller()), /no está en tu alcance/);
  assert.equal(a.done.length, 0);

  const noPipeline = seller({ sections: { ...DEFAULT_AGENT_PERMISSIONS.sections, pipeline: false } });
  await assert.rejects(a.svc.run({ type: "move_deal", dealId: "d1", stageId: "st-2" }, noPipeline), /No tienes acceso al embudo/);
  await assert.rejects(a.svc.run({ type: "create_deal", contactId: "ct-1", title: "X" }, noPipeline), /No tienes acceso al embudo/);

  const mine = db({ conversation: { findFirst: () => ({ id: "c1", orgId: "org-1", assignedAgentId: null }) } });
  const b = actionsWith(mine.prisma);
  const noReassign = seller({ actions: { ...DEFAULT_AGENT_PERMISSIONS.actions, reassign: false } });
  await assert.rejects(b.svc.run({ type: "assign_chat", conversationId: "c1", userId: "u3" }, noReassign), /No tienes permiso para asignar/);
  assert.equal(b.done.length, 0);
});

test("confirmar mover a una etapa con automatización: se hace, pero sin «Deshacer»", async () => {
  const { prisma } = db({
    deal: { findFirst: () => ({ id: "d1", stageId: "st-1", lostReason: null }) },
    pipelineStage: { findUnique: () => ({ id: "st-2", name: "Propuesta enviada", conversionEvents: [] }) },
    stageAutomation: { findMany: () => [{ flow: { name: "Seguimiento" } }] },
  });
  const { svc, done } = actionsWith(prisma);

  const res = await svc.run({ type: "move_deal", dealId: "d1", stageId: "st-2" }, ADMIN);

  assert.equal(done.length, 1);
  assert.equal(res.undo, null, "lo que la automatización ya envió no vuelve");
});

test("deshacer mover: vuelve en silencio (sin disparar la etapa anterior) y solo si nadie la movió después", async () => {
  const state = { stageId: "st-2" };
  const { prisma } = db({ deal: { findUnique: () => ({ stageId: state.stageId, discardedAt: null }) } });
  const { svc, done } = actionsWith(prisma);
  const { token } = signUndo("org-1", "u1", { t: "move_deal", dealId: "d1", to: "st-2", back: "st-1", lostReason: null });

  await svc.undo(token, ADMIN);
  assert.deepEqual(done, [{ what: "moveDeal", args: ["d1", { stageId: "st-1", lostReason: null }, { silent: true }] }]);

  state.stageId = "st-3";
  await assert.rejects(svc.undo(token, ADMIN), /cambió después: no se deshizo/);
  assert.equal(done.length, 1);
});

test("el deshacer solo vale para quien lo hizo, en su empresa, sin tocar y durante un par de minutos", () => {
  const op = { t: "add_note", noteId: "n-1" } as const;
  const now = Date.now();
  const { token } = signUndo("org-1", "u1", op, now);

  assert.deepEqual(readUndo(token, "org-1", "u1", now), op);
  assert.equal(readUndo(token, "org-1", "u2", now), null, "otra persona");
  assert.equal(readUndo(token, "org-2", "u1", now), null, "otra empresa");
  assert.equal(readUndo(token, "org-1", "u1", now + 121_000), null, "caducado");

  const [body, sig] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ v: 1, org: "org-1", user: "u1", exp: now + 60_000, op: { t: "create_deal", dealId: "d-ajena", stageId: "st-1" } })).toString("base64url");
  assert.equal(readUndo(`${forged}.${sig}`, "org-1", "u1", now), null, "con otro contenido la firma no vale");
  assert.equal(readUndo(`${body}.${"A".repeat(sig!.length)}`, "org-1", "u1", now), null);
  assert.equal(readUndo("basura", "org-1", "u1", now), null);
});

test("deshacer con una firma que no vale no toca nada", async () => {
  const { prisma, writes } = db();
  const { svc, done } = actionsWith(prisma);
  await assert.rejects(svc.undo("x".repeat(40), ADMIN), /Ya no se puede deshacer/);
  const { token } = signUndo("org-1", "u9", { t: "add_note", noteId: "n-1" });
  await assert.rejects(svc.undo(token, ADMIN), /Ya no se puede deshacer/);
  assert.equal(writes().length + done.length, 0);
});

test("confirmar etiquetas: crea la nueva, avisa a los flujos y devuelve solo lo que cambió; deshacer lo revierte", async () => {
  const tags = new Map([["frío", { id: "t1", name: "Frío" }]]);
  const { prisma, calls } = db({
    contact: { findFirst: () => ({ id: "ct-1" }), findUnique: () => ({ id: "ct-1" }) },
    contactTag: { findMany: () => [...tags.values()].map((tag) => ({ tag })) },
    tag: { findFirst: () => null, create: ({ data }) => ({ id: "t2", name: data.name }) },
  });
  const { svc, emitted } = actionsWith(prisma);

  const res = await svc.run({ type: "tag_contact", contactId: "ct-1", add: ["Retomar", "frío"], remove: ["Frío"] }, ADMIN);

  assert.deepEqual(
    emitted.map((e) => [e.event, e.payload.tag]),
    [
      ["contact.tagged", "Retomar"],
      ["contact.untagged", "Frío"],
    ],
  );
  assert.deepEqual(readUndo(res.undo!, "org-1", "u1"), { t: "tag_contact", contactId: "ct-1", added: ["Retomar"], removed: ["Frío"] });
  assert.equal(calls.filter((c) => c.model === "tag" && c.op === "create").length, 1);

  tags.clear();
  tags.set("retomar", { id: "t2", name: "Retomar" });
  emitted.length = 0;
  await svc.undo(res.undo!, ADMIN);
  assert.deepEqual(
    emitted.map((e) => [e.event, e.payload.tag]),
    [
      ["contact.tagged", "Frío"],
      ["contact.untagged", "Retomar"],
    ],
  );
});

test("confirmar nota y borrador: quedan firmados y se pueden deshacer; el borrador recupera el que había", async () => {
  const draft: { text: string; by: string } | { text?: undefined } = { text: "El de antes", by: "claude-de-ana" };
  const { prisma, calls } = db({
    conversation: { findFirst: () => ({ id: "c1", orgId: "org-1", assignedAgentId: null }) },
    replyDraft: { findUnique: () => (draft.text ? draft : null) },
  });
  const { svc, done, emitted } = actionsWith(prisma);

  const note = await svc.run({ type: "add_note", conversationId: "c1", body: "Llamar el lunes" }, ADMIN);
  assert.deepEqual(done[0], { what: "addNote", args: ["c1", "u1", "Llamar el lunes"] });
  await svc.undo(note.undo!, ADMIN);
  const del = calls.find((c) => c.model === "note" && c.op === "deleteMany")!;
  assert.deepEqual(del.args.where, { id: "n-1", authorId: "u1" }, "solo borra la nota que acaba de dejar esa persona");

  const saved = await svc.run({ type: "save_draft", conversationId: "c1", text: "Hola Carlos" }, ADMIN);
  const upsert = calls.find((c) => c.model === "replyDraft" && c.op === "upsert")!;
  assert.equal(upsert.args.create.by, "Copiloto");
  assert.equal(upsert.args.create.orgId, "org-1");
  assert.ok(emitted.some((e) => e.event === "inbox.changed" && e.payload.conversationId === "c1"), "la bandeja lo enseña al momento");

  // Mientras tanto alguien lo usó o lo cambió: no se pisa.
  await assert.rejects(svc.undo(saved.undo!, ADMIN), /ya se usó o se cambió/);
  (draft as any).text = "Hola Carlos";
  await svc.undo(saved.undo!, ADMIN);
  const back = calls.find((c) => c.model === "replyDraft" && c.op === "update")!;
  assert.deepEqual(back.args.data, { text: "El de antes", by: "claude-de-ana" });
});

test("confirmar una cita: se reserva como hecha a mano por esa persona y no ofrece deshacer", async () => {
  const { prisma } = db({
    contact: { findFirst: () => ({ id: "ct-1" }) },
    conversation: { findFirst: () => ({ id: "c1", orgId: "org-1", assignedAgentId: null }) },
  });
  const { svc, done } = actionsWith(prisma);
  const action: CopilotAction = { type: "book", contactId: "ct-1", serviceId: "sv1", userId: null, startAt: "2027-01-10T21:00:00.000Z", conversationId: "c1" };

  const res = await svc.run(action, ADMIN);

  assert.equal(done[0]!.what, "book");
  assert.deepEqual(done[0]!.args.slice(1), ["manual", "u1"]);
  assert.equal(res.undo, null);
});

test("confirmar crear oportunidad y deshacerla: se quita solo si sigue donde nació", async () => {
  const state = { stageId: "st-1" };
  const { prisma } = db({
    contact: { findFirst: () => ({ id: "ct-1" }) },
    pipelineStage: { findUnique: () => ({ id: "st-1", name: "Contactado", conversionEvents: [] }) },
    deal: { findUnique: () => ({ stageId: state.stageId, discardedAt: null }) },
  });
  const { svc, done } = actionsWith(prisma);

  const res = await svc.run({ type: "create_deal", contactId: "ct-1", title: "Curso Power BI", value: 450, stageId: "st-1" }, ADMIN);
  assert.deepEqual(done[0], { what: "createDeal", args: [{ contactId: "ct-1", title: "Curso Power BI", value: 450, stageId: "st-1" }] });

  // Una etapa que no es de esta empresa (el id lo manda el navegador) no crea nada.
  const foreign = db({ contact: { findFirst: () => ({ id: "ct-1" }) } });
  const f = actionsWith(foreign.prisma);
  await assert.rejects(f.svc.run({ type: "create_deal", contactId: "ct-1", title: "X", stageId: "st-de-otra-empresa" }, ADMIN), /Esa etapa ya no existe/);
  assert.equal(f.done.length, 0);

  state.stageId = "st-2";
  await assert.rejects(svc.undo(res.undo!, ADMIN), /cambió después/);
  state.stageId = "st-1";
  await svc.undo(res.undo!, ADMIN);
  assert.deepEqual(done[1], { what: "removeJustCreated", args: ["d-new"] });
});

// ══ En la conversación con el modelo ═══════════════════════════

function fakeLlm(script: (req: LlmRequest, n: number) => LlmResponse["content"]) {
  const calls: LlmRequest[] = [];
  const llm = {
    name: "fake",
    generate: async (req: LlmRequest): Promise<LlmResponse> => {
      calls.push(structuredClone({ ...req, tools: req.tools }));
      return { content: script(req, calls.length), model: "gpt-test", usage: { inputTokens: 0, outputTokens: 0 } } as LlmResponse;
    },
  };
  return { llm, calls };
}
const say = (text: string): LlmResponse["content"] => [{ type: "text", text }];
const use = (id: string, name: string, input: Record<string, unknown>): LlmResponse["content"] => [{ type: "tool_use", id, name, input }];
const settings = { status: async () => ({ ready: true, provider: "openai", model: "gpt-test", source: "own", saas: true, included: null }) } as any;
const knowledge = { search: async () => [] } as any;

function copilotWith(prisma: any, llm: any, d = deps()) {
  const tools = new AdminCopilotTools(prisma, settings, tenant, new CopilotSalesTools(prisma, knowledge));
  const actions = new CopilotActionsService(prisma, tenant, d.pipeline, d.messaging, d.bookings, d.events);
  return new AdminCopilotService(prisma, settings, tenant, tools, actions, {} as any, new PermissionsService(prisma), llm);
}
const adminUser = { user: { findUnique: () => ({ name: "Pierre", email: "p@acme.test", role: "ADMIN", permissions: null, sources: [] }) } };
const lastToolResult = (req: LlmRequest) => {
  const last = req.messages[req.messages.length - 1]!.content as any[];
  return last.find((b) => b.type === "tool_result").content as string;
};

test("lo que propone llega en la respuesta como acciones; no cuenta como consulta ni respalda cifras", async () => {
  const { prisma, writes } = carlosWorld({ ...adminUser });
  const { llm, calls } = fakeLlm((_, n) =>
    n === 1 ? use("t1", "propose_note", { cliente: "/?c=c1", texto: "Llamar el lunes a las 10" }) : say("Lo dejé preparado: confírmalo en la tarjeta."),
  );

  const out = await copilotWith(prisma, llm).ask({ messages: [{ role: "user", content: "Anota en el chat de Carlos que lo llamo el lunes a las 10" }] }, "u1");

  assert.equal(out.actions?.length, 1);
  assert.deepEqual(out.actions![0]!.action, { type: "add_note", conversationId: "c1", body: "Llamar el lunes a las 10" });
  assert.deepEqual(out.consulted, [], "proponer no es consultar");
  assert.equal(out.choices, undefined);
  assert.match(lastToolResult(calls[1]!), /falta que la persona lo confirme/);
  assert.equal(writes().length, 0, "sin confirmar, nada cambia");
  const names = calls[0]!.tools!.map((t) => t.name);
  for (const t of ["propose_move_deal", "propose_new_deal", "propose_assign", "propose_tags", "propose_note", "propose_draft", "propose_booking"]) {
    assert.ok(names.includes(t), `falta ${t}`);
  }
});

test("si dice que ya lo hizo, vuelve una vez: no está hecho hasta que la persona confirme", async () => {
  const { prisma } = carlosWorld({ ...adminUser });
  const { llm, calls } = fakeLlm((_, n) =>
    n === 1
      ? use("t1", "propose_note", { cliente: "/?c=c1", texto: "Llamar el lunes" })
      : n === 2
        ? say("Listo, anoté en el chat de Carlos que lo llamas el lunes.")
        : say("Dejé preparada la nota: confírmala en la tarjeta."),
  );

  const out = await copilotWith(prisma, llm).ask({ messages: [{ role: "user", content: "Anota que lo llamo el lunes" }] }, "u1");

  assert.equal(calls.length, 3);
  const fix = calls[2]!.messages[calls[2]!.messages.length - 1]!.content as string;
  assert.match(fix, /quedó PREPARADO/);
  assert.equal(out.reply, "Dejé preparada la nota: confírmala en la tarjeta.");
  assert.equal(out.actions?.length, 1);
});

test("si dice que hizo un cambio sin haber preparado nada, también vuelve", async () => {
  const { prisma } = carlosWorld({ ...adminUser });
  const { llm, calls } = fakeLlm((_, n) => (n === 1 ? say("Ya moví la oportunidad de Carlos a Ganado.") : say("Eso no puedo hacerlo yo: se mueve en [Pipeline](/pipeline).")));

  const out = await copilotWith(prisma, llm).ask({ messages: [{ role: "user", content: "Mueve a Carlos a ganado" }] }, "u1");

  assert.equal(calls.length, 2);
  assert.match(calls[1]!.messages[calls[1]!.messages.length - 1]!.content as string, /no has hecho ni preparado ninguno/);
  assert.equal(out.actions, undefined);
});

test("cuando duda entre varios, la respuesta trae las opciones para elegir con un toque", async () => {
  const { prisma } = db({
    ...adminUser,
    contact: {
      findMany: () => [
        { id: "ct-1", name: "Carlos Ruiz", phone: "+51911111111", lastMessageAt: null, conversations: [{ id: "c1" }] },
        { id: "ct-2", name: "Carlos Pérez", phone: "+51922222222", lastMessageAt: null, conversations: [{ id: "c2" }] },
      ],
    },
  });
  const { llm } = fakeLlm((_, n) => (n === 1 ? use("t1", "propose_tags", { clientes: ["Carlos"], poner: ["VIP"] }) : say("Hay dos Carlos. ¿Cuál?")));

  const out = await copilotWith(prisma, llm).ask({ messages: [{ role: "user", content: "Ponle VIP a Carlos" }] }, "u1");

  assert.equal(out.actions, undefined);
  assert.deepEqual(out.choices?.map((c) => c.label), ["Carlos Ruiz", "Carlos Pérez"]);
});

test("un borrador que no se pudo preparar por no leer el chat se puede reintentar igual después de leerlo", async () => {
  const conv = {
    id: "c1",
    status: "OPEN",
    channelKind: "whatsapp",
    aiMode: "OFF",
    awaitingReply: true,
    windowExpiresAt: new Date(Date.now() + 5 * HOUR),
    handoffReason: null,
    assignedAgent: null,
    replyDraft: null,
    contact: { ...CARLOS, aiMemory: null, source: null, tags: [], deals: [] },
    notes: [],
    bookings: [],
    messages: [{ direction: "INBOUND", author: "CONTACT", type: "TEXT", content: "¿Sigue disponible?", transcript: null, note: null, createdAt: new Date() }],
  };
  const { prisma } = db({ ...adminUser, conversation: { findFirst: () => conv, findUnique: () => conv } });
  const draft = { cliente: "/?c=c1", texto: "Hola Carlos, sí sigue disponible." };
  const { llm, calls } = fakeLlm((_, n) =>
    n === 1 ? use("t1", "propose_draft", draft) : n === 2 ? use("t2", "read_conversation", { conversationId: "c1" }) : n === 3 ? use("t3", "propose_draft", draft) : say("Te dejé preparado el borrador."),
  );

  const out = await copilotWith(prisma, llm).ask({ messages: [{ role: "user", content: "Déjale un borrador a Carlos" }] }, "u1");

  assert.match(lastToolResult(calls[1]!), /lee su chat con read_conversation/);
  assert.match(lastToolResult(calls[3]!), /falta que la persona lo confirme/, "el mismo pedido, ya con el chat leído, sí entra");
  assert.equal(out.actions?.length, 1);
  assert.deepEqual(out.consulted, ["El chat con el cliente"]);
});

test("decir que algo ya está hecho se reconoce; prepararlo, recomendar o citar al cliente, no", () => {
  for (const s of [
    "Listo, moví la oportunidad a Ganado.",
    "Ya asigné el chat a Ana.",
    "He etiquetado a los tres clientes.",
    "La cita ya quedó agendada para el lunes.",
    "Dejé una nota en su chat.",
    "I've moved the deal to Won.",
  ]) {
    assert.ok(claimsDone(s), s);
  }
  for (const s of [
    "Lo dejé preparado: confírmalo en la tarjeta.",
    "Dejé listo el borrador para que lo confirmes.",
    "Te recomiendo que asigne el chat quien lo atendió.",
    "Para moverla, ve a Pipeline y arrástrala a Ganado.",
    "Prepara la nota y marque la casilla.",
    "```mensaje\nHola Carlos, ya agendé tu cita.\n```",
  ]) {
    assert.ok(!claimsDone(s), s);
  }
});

test("si pregunta «¿cuál?» nombrando a los clientes con su chat, esos son los botones para elegir", () => {
  const asked =
    "Encontré dos contactos llamados Carlos:\n1. [Carlos Medina](/?c=c2) — +51 900 111 004\n2. [**Carlos Prueba**](https://app.driony.com/?c=c1) — +51 900 111 001\n\n¿Cuál quieres etiquetar como **VIP**?";
  assert.deepEqual(choicesFromReply(asked), [
    { label: "Carlos Medina", send: "Carlos Medina (chat /?c=c2)" },
    { label: "Carlos Prueba", send: "Carlos Prueba (chat /?c=c1)" },
  ]);
  // Un listado que no pregunta, un solo cliente o una lista larga no son una elección.
  assert.deepEqual(choicesFromReply("Te esperan [Ana](/?c=a) y [Luis](/?c=b). Empieza por Ana."), []);
  assert.deepEqual(choicesFromReply("¿Le escribo a [Ana](/?c=a)?"), []);
  const many = Array.from({ length: 7 }, (_, i) => `[Cliente ${i}](/?c=c${i})`).join(", ");
  assert.deepEqual(choicesFromReply(`${many}. ¿Cuál?`), []);
});

test("las opciones de una duda no salen si al final la respuesta no pregunta", async () => {
  const { prisma } = db({
    ...adminUser,
    contact: {
      findMany: () => [
        { id: "ct-1", name: "Carlos Ruiz", phone: "+51911111111", lastMessageAt: null, conversations: [{ id: "c1" }] },
        { id: "ct-2", name: "Carlos Pérez", phone: "+51922222222", lastMessageAt: null, conversations: [{ id: "c2" }] },
      ],
    },
  });
  const { llm } = fakeLlm((_, n) => (n === 1 ? use("t1", "propose_tags", { clientes: ["Carlos"], poner: ["VIP"] }) : say("Hay dos Carlos; dime el teléfono del que es y lo preparo.")));
  const out = await copilotWith(prisma, llm).ask({ messages: [{ role: "user", content: "Ponle VIP a Carlos" }] }, "u1");
  assert.equal(out.choices, undefined);
});
