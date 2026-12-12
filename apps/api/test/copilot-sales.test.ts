/**
 * Consultas de ventas del copiloto: qué atender hoy, leer un chat, las
 * oportunidades abiertas, los resultados, el catálogo y el conocimiento.
 * Todas leen, y ninguna se sale del alcance de quien pregunta.
 *
 *   npm run test:copilotsales --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_AGENT_PERMISSIONS, FULL_PERMISSIONS, type UserPermissions } from "@crm/shared";
import { CopilotSalesTools } from "../src/modules/ai/copilot-sales.tools";
import { clientDayWords, type CopilotViewer } from "../src/modules/ai/copilot-viewer";

type Handler = (args: any) => unknown;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Prisma de mentira que apunta cada consulta: modelo, operación y argumentos. */
function recPrisma(over: Record<string, Record<string, Handler>> = {}) {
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
              return [];
            },
          },
        ),
    },
  ) as any;
  return { prisma, calls };
}

const ADMIN: CopilotViewer = {
  userId: "u1",
  isAdmin: true,
  perms: FULL_PERMISSIONS,
  conversationWhere: null,
  contactWhere: null,
  timeZone: "America/Lima",
};
function seller(over: Partial<CopilotViewer> = {}, perms: Partial<UserPermissions> = {}): CopilotViewer {
  return {
    userId: "u2",
    isAdmin: false,
    perms: { ...DEFAULT_AGENT_PERMISSIONS, ...perms },
    conversationWhere: { contact: { sourceId: { in: ["s1"] } } },
    contactWhere: { sourceId: { in: ["s1"] } },
    timeZone: "America/Lima",
    ...over,
  };
}
const SCOPE = /"sourceId":\{"in":\["s1"\]\}/;
const noKnowledge = { search: async () => [] } as any;
const has = (args: any, text: string) => JSON.stringify(args.where).includes(text);

// ── Qué atender hoy ────────────────────────────────────────────

test("qué atender hoy: quien espera respuesta, con cuánto lleva esperando, su último mensaje y el enlace al chat", async () => {
  const now = Date.now();
  const { prisma, calls } = recPrisma({
    conversation: {
      findMany: (a) =>
        has(a, '"awaitingReply":true')
          ? [
              {
                id: "c1",
                channelKind: "whatsapp",
                aiMode: "COPILOT",
                lastInboundAt: new Date(now - 3 * HOUR),
                windowExpiresAt: new Date(now + 21 * HOUR),
                assignedAgent: null,
                contact: {
                  name: "Ana Ruiz",
                  phone: "+51911111111",
                  deals: [{ title: "Curso Excel", value: 300, currency: "USD", stage: { name: "Propuesta" } }],
                },
                messages: [{ type: "TEXT", content: "¿Cuánto cuesta el curso?", transcript: null, note: null }],
              },
            ]
          : [],
      count: (a) => (has(a, '"awaitingReply":true') ? 7 : 0),
    },
  });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("my_day", {}, ADMIN);

  assert.equal(out.esperanRespuesta.total, 7);
  const first = out.esperanRespuesta.lista[0];
  assert.equal(first.contacto, "Ana Ruiz");
  assert.equal(first.enlace, "/?c=c1");
  assert.match(first.espera, /3 h/);
  assert.equal(first.ultimoMensaje, "¿Cuánto cuesta el curso?");
  assert.match(first.oportunidad, /Curso Excel.*Propuesta.*300 USD/);
  assert.equal(first.asignadoA, null);
  const waiting = calls.find((c) => c.model === "conversation" && c.op === "findMany" && has(c.args, '"awaitingReply":true'))!;
  assert.deepEqual(waiting.args.orderBy, { lastInboundAt: "asc" }, "lo que más lleva esperando va primero");
  assert.ok(has(waiting.args, '"CLOSED"') || has(waiting.args, '"OPEN"'), "los chats cerrados no se cuentan");
});

test("qué atender hoy, para un vendedor: todo lleva su alcance y «lo mío» son sus chats y los sin asignar", async () => {
  const { prisma, calls } = recPrisma();
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  await sales.run("my_day", {}, seller());

  const data = calls.filter((c) => ["conversation", "deal", "booking"].includes(c.model));
  assert.ok(data.length >= 5, "espera, ventanas, pases de la IA, oportunidades y citas");
  for (const c of data) assert.match(JSON.stringify(c.args.where), SCOPE, `${c.model}.${c.op} sin alcance`);
  const convs = data.filter((c) => c.model === "conversation");
  for (const c of convs) {
    assert.ok(has(c.args, '"assignedAgentId":"u2"'), "sus chats");
    assert.ok(has(c.args, '"assignedAgentId":null'), "y los que nadie tiene");
  }

  calls.length = 0;
  await sales.run("my_day", { alcance: "equipo" }, seller());
  for (const c of calls.filter((x) => ["conversation", "deal", "booking"].includes(x.model))) {
    assert.match(JSON.stringify(c.args.where), SCOPE, "el equipo también se queda en su alcance");
    assert.ok(!has(c.args, '"assignedAgentId":"u2"') && !has(c.args, '"ownerId":"u2"'), "sin filtrar por persona");
  }
});

test("qué atender hoy: las oportunidades sin movimiento y las citas, con la hora de quien pregunta", async () => {
  const now = Date.now();
  const { prisma } = recPrisma({
    deal: {
      findMany: () => [
        {
          title: "Plan anual",
          value: 1200,
          currency: "USD",
          stageEnteredAt: new Date(now - 10 * DAY),
          owner: { name: "Luis", email: "l@x" },
          stage: { name: "Negociación", pipeline: { name: "Ventas" } },
          contact: { name: "Carlos", phone: "+51922222222", lastMessageAt: new Date(now - 5 * DAY), conversations: [{ id: "c7" }] },
        },
      ],
    },
    booking: {
      findMany: () => [
        { startAt: new Date("2026-12-01T15:00:00Z"), serviceName: "Demo", conversationId: "c9", contact: { name: "Eva", phone: "+51933333333" }, user: { name: "Luis", email: "l@x" } },
      ],
    },
  });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("my_day", {}, ADMIN);

  const deal = out.oportunidadesSinMovimiento[0];
  assert.equal(deal.titulo, "Plan anual");
  assert.equal(deal.contacto, "Carlos");
  assert.equal(deal.etapa, "Negociación");
  assert.equal(deal.valor, "1200 USD");
  assert.match(deal.ultimoMensaje, /5 días/);
  assert.equal(deal.responsable, "Luis");
  assert.equal(deal.enlace, "/?c=c7");
  const cita = out.citasProximas[0];
  assert.match(cita.cuando, /10:00/, "15:00 UTC son las 10:00 en Lima");
  assert.equal(cita.servicio, "Demo");
  assert.equal(cita.contacto, "Eva");
  assert.equal(cita.enlace, "/?c=c9");
});

// ── Leer un chat ───────────────────────────────────────────────

function chat(over: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: "c1",
    status: "OPEN",
    channelKind: "whatsapp",
    aiMode: "COPILOT",
    awaitingReply: true,
    windowExpiresAt: new Date(now - HOUR),
    handoffReason: null,
    assignedAgent: { name: "Luis", email: "l@x" },
    contact: {
      name: "Ana Ruiz",
      phone: "+51977060001",
      aiMemory: { summary: "Busca un curso para su equipo.", facts: ["Son 5 personas"] },
      source: { name: "Web" },
      tags: [{ tag: { name: "Empresa" } }],
      deals: [
        { title: "Curso Excel", value: 300, currency: "USD", discardedAt: null, lostReason: null, stageEnteredAt: new Date(now - 2 * DAY), stage: { name: "Propuesta", isWon: false, isLost: false, pipeline: { name: "Ventas" } } },
      ],
    },
    notes: [{ body: "Pidió factura", createdAt: new Date(now - DAY), author: { name: "Luis" } }],
    bookings: [],
    // Como los devuelve la base: del más nuevo al más viejo.
    messages: [
      { direction: "OUTBOUND", author: "AI", type: "TEXT", content: "Te paso los precios.", transcript: null, note: null, createdAt: new Date(now - 2 * HOUR) },
      { direction: "OUTBOUND", author: "HUMAN", type: "TEXT", content: "¡Hola Ana!", transcript: null, note: null, createdAt: new Date(now - 3 * HOUR) },
      { direction: "INBOUND", author: "CONTACT", type: "TEXT", content: "Hola, quiero info", transcript: null, note: null, createdAt: new Date(now - 4 * HOUR) },
    ],
    ...over,
  };
}

test("leer un chat: el cliente, su oportunidad, las notas y la conversación en orden", async () => {
  const { prisma } = recPrisma({ conversation: { findFirst: () => chat() } });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("read_conversation", { conversationId: "c1" }, ADMIN);

  assert.equal(out.enlace, "/?c=c1");
  assert.equal(out.cliente.nombre, "Ana Ruiz");
  assert.equal(out.cliente.telefono, "+51977060001");
  assert.match(out.cliente.memoria, /Busca un curso[\s\S]*Son 5 personas/);
  assert.match(out.oportunidades[0].etapa, /Propuesta/);
  assert.match(out.notasDelEquipo[0], /Luis: Pidió factura/);
  assert.match(out.estado.ventana, /cerrada.*plantilla/i, "pasada la ventana de WhatsApp solo vale una plantilla");
  const lines = out.mensajes.split("\n");
  assert.match(lines[0], /Cliente: Hola, quiero info$/);
  assert.match(lines[1], /Equipo: ¡Hola Ana!$/);
  assert.match(lines[2], /IA: Te paso los precios\.$/);
});

test("leer un chat fuera del alcance: para el vendedor no existe, y no se lee nada más", async () => {
  const { prisma, calls } = recPrisma();
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out = await sales.run("read_conversation", { conversationId: "c-ajeno" }, seller());

  assert.match(String(out), /no está en tu alcance/i);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.args.where.id, "c-ajeno");
  assert.match(JSON.stringify(calls[0]!.args.where), SCOPE);
});

test("leer un chat sin permiso de ver teléfonos: va enmascarado", async () => {
  const { prisma } = recPrisma({ conversation: { findFirst: () => chat() } });
  const sales = new CopilotSalesTools(prisma, noKnowledge);
  const sinTelefono = seller({}, { actions: { seePhone: false, reassign: false } });

  const out: any = await sales.run("read_conversation", { conversationId: "c1" }, sinTelefono);

  assert.equal(out.cliente.telefono, "+51••••••001");
  assert.doesNotMatch(JSON.stringify(out), /977060001/);
});

test("un chat muy largo conserva lo último, que es lo que hay que responder", async () => {
  const now = Date.now();
  const messages = Array.from({ length: 60 }, (_, i) => ({
    direction: "INBOUND",
    author: "CONTACT",
    type: "TEXT",
    content: `mensaje-${59 - i} ${"x".repeat(900)}`,
    transcript: null,
    note: null,
    createdAt: new Date(now - i * 60_000),
  }));
  const { prisma } = recPrisma({ conversation: { findFirst: () => chat({ messages }) } });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("read_conversation", { conversationId: "c1" }, ADMIN);

  assert.ok(JSON.stringify(out).length < 13_000, "cabe en lo que se le devuelve al modelo");
  assert.match(out.mensajes, /mensaje-59 /);
  assert.doesNotMatch(out.mensajes, /mensaje-0 /);
  assert.match(out.nota, /últimos/);
});

// ── Oportunidades abiertas ─────────────────────────────────────

function deal(over: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    title: "Curso Excel",
    value: 300,
    currency: "USD",
    stageEnteredAt: new Date(now - 2 * DAY),
    owner: { name: "Luis", email: "l@x" },
    stage: { name: "Propuesta", order: 1, pipeline: { name: "Ventas" } },
    contact: { name: "Ana", phone: "+51911111111", lastMessageAt: new Date(now - HOUR), conversations: [{ id: "c1" }] },
    ...over,
  };
}

test("oportunidades abiertas: totales por etapa y la lista, las de más valor primero", async () => {
  const now = Date.now();
  const { prisma, calls } = recPrisma({
    deal: {
      findMany: () => [
        deal(),
        deal({ title: "Plan anual", value: 1200, stage: { name: "Negociación", order: 2, pipeline: { name: "Ventas" } }, contact: { name: "Carlos", phone: "+51922222222", lastMessageAt: new Date(now - 6 * DAY), conversations: [{ id: "c7" }] } }),
        deal({ title: "Taller", value: 200 }),
      ],
    },
  });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("open_deals", {}, ADMIN);

  assert.equal(out.abiertas.total, 3);
  assert.deepEqual(out.abiertas.porEtapa, [
    { embudo: "Ventas", etapa: "Propuesta", oportunidades: 2, valor: { USD: 500 } },
    { embudo: "Ventas", etapa: "Negociación", oportunidades: 1, valor: { USD: 1200 } },
  ]);
  assert.deepEqual(out.lista.map((d: any) => d.titulo), ["Plan anual", "Curso Excel", "Taller"]);
  assert.equal(out.lista[0].enlace, "/?c=c7");
  const where = JSON.stringify(calls[0]!.args.where);
  assert.match(where, /"discardedAt":null/);
  assert.match(where, /"isWon":false/);
  assert.match(where, /"isLost":false/);

  const stalled: any = await sales.run("open_deals", { diasSinMovimiento: 3 }, ADMIN);
  assert.deepEqual(stalled.lista.map((d: any) => d.titulo), ["Plan anual"], "solo las que llevan 3 días o más sin mensajes");
  assert.equal(stalled.abiertas.total, 3, "las abiertas siguen siendo todas");
  assert.equal(stalled.sinMovimiento.total, 1, "y las paradas se cuentan aparte, para no confundirlas");
  assert.match(stalled.sinMovimiento.criterio, /3 días/);
  assert.deepEqual(stalled.sinMovimiento.valor, { USD: 1200 });
});

test("oportunidades abiertas de un vendedor: su alcance, y «las mías» las que lleva él", async () => {
  const { prisma, calls } = recPrisma();
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  await sales.run("open_deals", {}, seller());

  assert.match(JSON.stringify(calls[0]!.args.where), SCOPE);
  assert.ok(has(calls[0]!.args, '"ownerId":"u2"'));
});

// ── Resultados ─────────────────────────────────────────────────

test("resultados: ganadas, perdidas con sus motivos, tasa de cierre, por vendedor y el periodo anterior", async () => {
  const now = Date.now();
  const won = { isWon: true, isLost: false };
  const lost = { isWon: false, isLost: true };
  const luis = { name: "Luis", email: "l@x" };
  const ana = { name: "Ana", email: "a@x" };
  const { prisma } = recPrisma({
    deal: {
      findMany: () => [
        { value: 300, currency: "USD", lostReason: null, closedAt: new Date(now - 2 * DAY), createdAt: new Date(now - 6 * DAY), ownerId: "u2", owner: luis, stage: won },
        { value: 700, currency: "USD", lostReason: null, closedAt: new Date(now - 5 * DAY), createdAt: new Date(now - 7 * DAY), ownerId: "u2", owner: luis, stage: won },
        { value: 100, currency: "USD", lostReason: "Precio", closedAt: new Date(now - 3 * DAY), createdAt: new Date(now - 9 * DAY), ownerId: "u1", owner: ana, stage: lost },
        { value: null, currency: "USD", lostReason: null, closedAt: new Date(now - 4 * DAY), createdAt: new Date(now - 9 * DAY), ownerId: null, owner: null, stage: lost },
        // Del periodo anterior: cuenta para comparar, no para el actual.
        { value: 400, currency: "USD", lostReason: null, closedAt: new Date(now - 45 * DAY), createdAt: new Date(now - 50 * DAY), ownerId: "u2", owner: luis, stage: won },
      ],
      count: (a) => (has(a, '"createdAt"') ? 9 : 4),
    },
  });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("sales_results", { dias: 30, alcance: "equipo" }, ADMIN);

  assert.equal(out.periodo, "últimos 30 días");
  assert.deepEqual(out.ganadas, { cantidad: 2, valor: { USD: 1000 } });
  assert.equal(out.perdidas.cantidad, 2);
  assert.deepEqual(out.perdidas.motivos, [
    { motivo: "Precio", veces: 1 },
    { motivo: "Sin motivo", veces: 1 },
  ]);
  assert.equal(out.tasaDeCierre, "50 %");
  assert.equal(out.diasPromedioParaCerrar, 3, "4 días una y 2 la otra");
  assert.equal(out.oportunidadesNuevas, 9);
  assert.equal(out.abiertasAhora, 4);
  assert.deepEqual(out.periodoAnterior.ganadas, { cantidad: 1, valor: { USD: 400 } });
  assert.deepEqual(out.porVendedor[0], { vendedor: "Luis", ganadas: 2, valor: { USD: 1000 }, perdidas: 0 });
});

test("resultados de un vendedor: su alcance, y «los míos» solo los suyos, sin tabla del equipo", async () => {
  const { prisma, calls } = recPrisma();
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("sales_results", {}, seller());

  for (const c of calls) assert.match(JSON.stringify(c.args.where), SCOPE, `${c.model}.${c.op} sin alcance`);
  assert.ok(calls.every((c) => has(c.args, '"ownerId":"u2"')));
  assert.equal(out.porVendedor, undefined);
  assert.equal(out.tasaDeCierre, null, "sin cierres no se inventa una tasa");
});

// ── Lo que faltaba (revisión contra la base, 12-12-2026) ───────

test("qué atender hoy empieza por un resumen con los totales: cuántos esperan, cuántas paradas, citas", async () => {
  const now = Date.now();
  const { prisma, calls } = recPrisma({
    conversation: {
      findMany: (a) =>
        has(a, '"awaitingReply":true')
          ? [
              {
                id: "c1",
                channelKind: "whatsapp",
                aiMode: "COPILOT",
                lastInboundAt: new Date(now - 47 * HOUR),
                windowExpiresAt: new Date(now - 23 * HOUR),
                assignedAgent: null,
                contact: { name: "Andrés", phone: "+51911111111", deals: [] },
                messages: [{ type: "TEXT", content: "¿Tiene estacionamiento?", transcript: null, note: null }],
              },
            ]
          : [],
      count: (a) => (has(a, '"awaitingReply":true') ? 14 : 0),
    },
    deal: { count: () => 11 },
  });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("my_day", {}, ADMIN);

  assert.match(out.resumen, /14 chats esperan respuesta/);
  assert.match(out.resumen, /hace 47 h/, "y cuánto lleva el que más espera");
  assert.match(out.resumen, /11 oportunidades/);
  assert.match(out.resumen, /3 días o más sin mensajes/);
  assert.match(out.resumen, /0 citas/);
  const stalledCount = calls.find((c) => c.model === "deal" && c.op === "count")!;
  assert.ok(has(stalledCount.args, '"lastMessageAt"'), "las paradas se cuentan con el mismo criterio que la lista");
  assert.match(out.nota, /hoy/, "avisa que lo que citan los clientes es del día en que escribieron");
});

test("oportunidades «mías» de un administrador: si las suyas no son todas, dice cuántas hay en el equipo", async () => {
  const { prisma, calls } = recPrisma({
    deal: { findMany: () => [], count: (a) => (has(a, '"lastMessageAt"') ? 11 : 26) },
  });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("open_deals", { alcance: "mio", diasSinMovimiento: 3 }, ADMIN);

  assert.equal(out.lista.length, 0);
  assert.deepEqual(out.enElEquipo, { abiertas: 26, sinMovimiento: 11 });
  assert.match(out.nota, /equipo/);
  const team = calls.filter((c) => c.model === "deal" && c.op === "count");
  assert.equal(team.length, 2);
  assert.ok(team.every((c) => !has(c.args, '"ownerId":"u1"')), "lo del equipo no lleva el filtro de «lo mío»");

  // A un vendedor, «las mías» son las suyas: no se le cuenta el equipo.
  const s = recPrisma();
  const own: any = await new CopilotSalesTools(s.prisma, noKnowledge).run("open_deals", { alcance: "mio" }, seller());
  assert.equal(own.enElEquipo, undefined);
});

test("qué atender hoy de un administrador: siempre todo el equipo, aunque diga «lo mío»", async () => {
  const { prisma, calls } = recPrisma();
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("my_day", { alcance: "mio" }, ADMIN);

  assert.equal(out.alcance, "todo lo que puedes ver");
  assert.ok(calls.length > 0);
  assert.ok(calls.every((c) => !has(c.args, '"assignedAgentId":"u1"') && !has(c.args, '"ownerId":"u1"')), "sin el filtro de «lo mío»");
  const forAdmin: any = sales.definitions(ADMIN).find((t) => t.name === "my_day")!;
  assert.equal(forAdmin.input_schema.properties.alcance, undefined, "al administrador ni se le ofrece");
  const forSeller: any = sales.definitions(seller()).find((t) => t.name === "my_day")!;
  assert.ok(forSeller.input_schema.properties.alcance, "el vendedor sí elige");
});

test("las palabras de tiempo del cliente, en fecha: «el sábado» dicho el jueves es este sábado; un «hoy» de hace dos días ya pasó", () => {
  const tz = "America/Lima";
  const now = Date.parse("2026-12-12T07:14:00Z"); // sáb 12 dic, 02:14 en Lima
  assert.deepEqual(clientDayWords("¿El sábado a las 11 está bien para la visita?", new Date("2026-12-10T10:18:00Z"), now, tz), [
    "«el sábado» = sáb, 12 dic (hoy)",
  ]);
  // 04:10 UTC del 10 son las 23:10 del miércoles 9 en Lima. «en la mañana» es la hora, no el día.
  assert.deepEqual(clientDayWords("¿Puedo ir hoy en la tarde? Si no, mañana en la mañana.", new Date("2026-12-10T04:10:00Z"), now, tz), [
    "«mañana» = jue, 10 dic (ya pasó)",
    "«hoy» = mié, 9 dic (ya pasó)",
  ]);
  assert.deepEqual(clientDayWords("Te escribo el lunes o pasado mañana", new Date("2026-12-10T15:00:00Z"), now, tz), [
    "«pasado mañana» = sáb, 12 dic (hoy)",
    "«el lunes» = lun, 14 dic (todavía no llega)",
  ]);
  assert.deepEqual(clientDayWords("Gracias, todo bien", new Date("2026-12-10T15:00:00Z"), now, tz), []);
});

test("resultados «míos» de un administrador: además, lo que ganó y perdió el equipo en el periodo", async () => {
  const { prisma, calls } = recPrisma({
    deal: { count: (a) => (has(a, '"isWon":true') ? 6 : has(a, '"isLost":true') ? 4 : 0) },
  });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("sales_results", { alcance: "mio" }, ADMIN);

  assert.equal(out.ganadas.cantidad, 0);
  assert.deepEqual(out.enElEquipo, { ganadas: 6, perdidas: 4 });
  const team = calls.filter((c) => c.model === "deal" && c.op === "count" && (has(c.args, '"isWon":true') || has(c.args, '"isLost":true')));
  assert.equal(team.length, 2);
  assert.ok(team.every((c) => !has(c.args, '"ownerId":"u1"')));
});

test("la ventana para responder, según el canal: WhatsApp pide plantilla; Messenger e Instagram dejan responder 7 días; TikTok, 48 h", async () => {
  const now = Date.now();
  const ventana = async (over: Record<string, unknown>) => {
    const { prisma } = recPrisma({ conversation: { findFirst: () => chat(over) } });
    const out: any = await new CopilotSalesTools(prisma, noKnowledge).run("read_conversation", { conversationId: "c1" }, ADMIN);
    return out.estado.ventana as string;
  };

  assert.match(await ventana({ channelKind: "whatsapp", windowExpiresAt: new Date(now + 5.5 * HOUR) }), /abierta.*5 h/);
  assert.match(await ventana({ channelKind: "whatsapp", windowExpiresAt: null }), /cerrada.*plantilla/);
  const ig = await ventana({ channelKind: "instagram", windowExpiresAt: new Date(now - 2 * DAY) });
  assert.match(ig, /todavía se le puede responder/);
  assert.doesNotMatch(ig, /plantilla/, "Instagram no tiene plantillas");
  assert.match(await ventana({ channelKind: "messenger", windowExpiresAt: new Date(now - 7 * DAY) }), /cerrada.*7 días/);
  assert.match(await ventana({ channelKind: "tiktok", windowExpiresAt: new Date(now - HOUR) }), /cerrada.*48 h/);
  const sinFecha = await ventana({ channelKind: "instagram", windowExpiresAt: null });
  assert.match(sinFecha, /cerrada/);
  assert.doesNotMatch(sinFecha, /7 días/, "sin fecha no se inventa cuánto pasó");
});

test("leer un chat: si el cliente escribió otro día, avisa que su «hoy» no es hoy", async () => {
  const now = Date.now();
  const msg = (ago: number) => ({ direction: "INBOUND", author: "CONTACT", type: "TEXT", content: "¿Puedo ir a verlo hoy en la tarde?", transcript: null, note: null, createdAt: new Date(now - ago) });

  const { prisma } = recPrisma({ conversation: { findFirst: () => chat({ messages: [msg(45 * HOUR)] }) } });
  const old: any = await new CopilotSalesTools(prisma, noKnowledge).run("read_conversation", { conversationId: "c1" }, ADMIN);
  assert.match(old.fechaDelCliente, /hace 45 h/);
  assert.match(old.fechaDelCliente, /\(cuando escribió\)/, "los días desde que escribió, en lista");
  assert.match(old.fechaDelCliente, /\(hoy; ahora son las \d\d:\d\d\)/, "hasta hoy, con la hora");
  assert.match(old.fechaDelCliente, /se cuenta desde el día en que escribió/);
  assert.match(old.fechaDelCliente, /«hoy» = .*\(ya pasó\)/, "su «hoy» ya puesto en fecha");
  assert.match(old.fechaDelCliente, /aún no llega, sigue en pie/, "un «sábado» nombrado puede ser todavía futuro");

  const fresh = recPrisma({ conversation: { findFirst: () => chat({ messages: [msg(1000)] }) } });
  const now2: any = await new CopilotSalesTools(fresh.prisma, noKnowledge).run("read_conversation", { conversationId: "c1" }, ADMIN);
  assert.equal(now2.fechaDelCliente, undefined, "si escribió hoy, no hace falta el aviso");
});

// ── Catálogo y conocimiento ────────────────────────────────────

test("productos: el precio de hoy, el normal si hay descuento, otras monedas y sus datos con nombre", async () => {
  const { prisma, calls } = recPrisma({
    product: {
      findMany: () => [
        {
          name: "Curso Excel",
          sku: "EXC",
          description: "De cero a tablas dinámicas.",
          price: 49,
          regularPrice: 99,
          saleEndsAt: new Date("2026-12-05T04:59:00Z"),
          currency: "USD",
          attributes: { horas: 20, interno: "x" },
          prices: [{ currency: "PEN", amount: 180, regularAmount: null }],
        },
      ],
      count: () => 12,
    },
    productField: { findMany: () => [{ key: "horas", label: "Duración", unit: "horas" }] },
  });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("products", { query: "excel" }, ADMIN);

  assert.equal(out.enCatalogo, 12);
  const p = out.productos[0];
  assert.equal(p.nombre, "Curso Excel");
  assert.equal(p.precio, "49 USD");
  assert.equal(p.precioNormal, "99 USD");
  assert.match(p.descuentoHasta, /4 dic/, "la fecha, en la hora de quien pregunta");
  assert.deepEqual(p.otrosPrecios, ["180 PEN"]);
  assert.deepEqual(p.datos, { Duración: "20 horas" }, "solo los campos definidos, con su nombre");
  const first = calls.find((c) => c.model === "product" && c.op === "findMany")!;
  assert.equal(first.args.where.isActive, true, "los productos apagados no se ofrecen");
});

test("productos sin coincidencias: lo dice y enseña qué hay en el catálogo", async () => {
  const { prisma } = recPrisma({
    product: { findMany: (a) => (a.where.OR || a.where.AND ? [] : [{ name: "Curso Excel" }, { name: "Taller de ventas" }]) },
  });
  const sales = new CopilotSalesTools(prisma, noKnowledge);

  const out: any = await sales.run("products", { query: "zapatos" }, ADMIN);

  assert.deepEqual(out.productos, []);
  assert.match(out.nota, /zapatos/);
  assert.deepEqual(out.catalogo, ["Curso Excel", "Taller de ventas"]);
});

test("conocimiento: devuelve lo que encaja y, si nada encaja, lo dice", async () => {
  const hits = [
    { docTitle: "Políticas", content: "Devoluciones en 7 días.", score: 0.8 },
    { docTitle: "Otro", content: "Nada que ver.", score: 0.05 },
  ];
  const { prisma } = recPrisma();
  const sales = new CopilotSalesTools(prisma, { search: async () => hits } as any);

  const out: any = await sales.run("search_knowledge", { query: "devoluciones" }, ADMIN);
  assert.deepEqual(out.resultados, [{ documento: "Políticas", texto: "Devoluciones en 7 días." }]);

  const none = await new CopilotSalesTools(prisma, noKnowledge).run("search_knowledge", { query: "garantía" }, ADMIN);
  assert.match(String(none), /No hay nada/);
});

test("cada consulta de ventas tiene un nombre que entiende una persona", () => {
  const sales = new CopilotSalesTools(recPrisma().prisma, noKnowledge);
  for (const t of sales.definitions(ADMIN)) {
    const label = sales.label(t.name, { query: "excel", conversationId: "c1" });
    assert.ok(label && label !== t.name && !label.includes("_"), t.name);
  }
});
