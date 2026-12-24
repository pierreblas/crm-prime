/**
 * El agente deja de hacer seguimiento cuando el cliente dice que no.
 *
 * Antes: el cliente escribía «no me interesa, gracias», el agente contestaba
 * «entendido» y ESE mensaje volvía a armar la secuencia: al cliente le seguían
 * llegando «¿sigues ahí?». Solo lo paraban «BAJA», una oportunidad ganada o
 * alguien del equipo. Ahora el agente tiene con qué pararlo, y lo que para
 * sigue parado hasta que el cliente vuelva a mostrar interés.
 *
 * Sin base de datos ni modelo.
 *
 *   npm run test:followupstop --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { FOLLOW_UP_QUIET_OFF, type FollowUps } from "@crm/shared";
import { AgentActionsService } from "../src/modules/ai/agent-actions.service";
import { saidBeside } from "../src/modules/ai/agent-reply";
import { AgentService } from "../src/modules/ai/agent.service";
import { FOLLOW_UP_CANCELLED, FOLLOW_UP_STOPPED, RESUME_FOLLOW_UP_TOOL, STOP_FOLLOW_UP_TOOL } from "../src/modules/ai/follow-up.rules";
import { availableTools, isActionTool, resolveTools } from "../src/modules/ai/tools.registry";

type Row = Record<string, any>;

const FOLLOW_UPS: FollowUps = {
  enabled: true,
  steps: [{ timing: "after", afterMinutes: 120, beforeCloseMinutes: 60, kind: "text", text: "¿Pudiste verlo?", templateId: null, vars: [], byStage: [] }],
  includeHuman: false,
  keepInWindow: false,
  quiet: FOLLOW_UP_QUIET_OFF,
  stopOnRefusal: true,
};

// ── Las herramientas ───────────────────────────────────────────
test("parar y reanudar son acciones del agente, con un motivo obligatorio", () => {
  for (const name of [STOP_FOLLOW_UP_TOOL, RESUME_FOLLOW_UP_TOOL]) {
    assert.ok(isActionTool(name), `${name} pasa por el camino de las acciones (simulada en la prueba, pendiente en copiloto)`);
    const [tool] = resolveTools([name]);
    assert.equal(tool?.name, name);
    assert.deepEqual((tool!.input_schema as Row).required, ["reason"]);
  }
  const stop = resolveTools([STOP_FOLLOW_UP_TOOL])[0]!.description;
  assert.match(stop, /no le interesa/i);
  assert.match(stop, /NO la llames si lo está pensando/, "dice cuándo NO: a quien lo está pensando sí se le hace seguimiento");
});

test("no salen como casillas en «Lo que puede hacer»: van con el interruptor de Seguimientos", () => {
  const listed = availableTools().map((t) => t.name);
  assert.ok(!listed.includes(STOP_FOLLOW_UP_TOOL));
  assert.ok(!listed.includes(RESUME_FOLLOW_UP_TOOL));
  assert.ok(listed.includes("mark_lead"), "las demás acciones siguen ahí");
});

test("lo que el agente escribe junto a parar el seguimiento se envía (es su despedida)", () => {
  const beside = saidBeside([
    { type: "text", text: "Entendido, Carlos. Gracias por tu tiempo." },
    { type: "tool_use", id: "t1", name: STOP_FOLLOW_UP_TOOL, input: { reason: "no le interesa" } },
  ] as never);
  assert.equal(beside, "Entendido, Carlos. Gracias por tu tiempo.");
});

// ── Lo que hacen ───────────────────────────────────────────────
function actions(convoPatch: Row = {}) {
  const convo: Row = { id: "cv1", orgId: "org1", followUpStep: 1, followUpDueAt: new Date(Date.now() + 3600_000), followUpManual: true, ...convoPatch };
  const notes: string[] = [];
  const events: Row[] = [];
  const prisma = {
    conversation: {
      findUnique: async () => ({ ...convo }),
      update: async ({ data }: Row) => Object.assign(convo, data),
      updateMany: async ({ where, data }: Row) => {
        if (where.followUpStep !== undefined && where.followUpStep !== convo.followUpStep) return { count: 0 };
        Object.assign(convo, data);
        return { count: 1 };
      },
    },
    user: { findFirst: async () => ({ id: "u1" }) },
  };
  const messaging = { addNote: async (_c: string, _a: string, body: string) => void notes.push(body) };
  const service = new AgentActionsService(
    prisma as never,
    { orgId: () => "org1" } as never,
    messaging as never,
    { emit: (name: string, payload: Row) => events.push({ name, ...payload }) } as never,
    {} as never,
    {} as never,
  );
  return { service, convo, notes, events };
}

test("parar: el chat queda sin seguimiento, también el activado a mano, y con una nota que dice por qué", async () => {
  const a = actions();
  const out = await a.service.execute(STOP_FOLLOW_UP_TOOL, { reason: "Dijo que ya compró en otra tienda" }, "ct1", "cv1");
  assert.equal(a.convo.followUpStep, FOLLOW_UP_STOPPED);
  assert.equal(a.convo.followUpDueAt, null);
  assert.equal(a.convo.followUpManual, false);
  assert.equal(a.notes.length, 1);
  assert.match(a.notes[0]!, /Seguimiento/);
  assert.match(a.notes[0]!, /Dijo que ya compró en otra tienda/);
  assert.match(a.notes[0]!, /Activar seguimiento/, "la nota dice cómo volver a prenderlo");
  assert.ok(a.events.some((e) => e.name === "inbox.changed" && e.conversationId === "cv1"), "la bandeja se entera");
  assert.match(out, /no se lo menciones/i, "al modelo: que no le cuente al cliente lo que hizo");
});

test("parar dos veces no deja dos notas", async () => {
  const a = actions({ followUpStep: FOLLOW_UP_STOPPED, followUpDueAt: null, followUpManual: false });
  await a.service.execute(STOP_FOLLOW_UP_TOOL, { reason: "Insiste en que no" }, "ct1", "cv1");
  assert.equal(a.convo.followUpStep, FOLLOW_UP_STOPPED);
  assert.deepEqual(a.notes, []);
});

test("reanudar: solo lo que había parado el agente, y queda anotado", async () => {
  const a = actions({ followUpStep: FOLLOW_UP_STOPPED, followUpDueAt: null, followUpManual: false });
  await a.service.execute(RESUME_FOLLOW_UP_TOOL, { reason: "Ahora pregunta por el precio" }, "ct1", "cv1");
  assert.equal(a.convo.followUpStep, 0, "la secuencia vuelve al principio; el toque se programa con su respuesta");
  assert.match(a.notes[0]!, /Ahora pregunta por el precio/);
  // Uno cancelado desde la bandeja, o en marcha, no lo toca.
  for (const step of [FOLLOW_UP_CANCELLED, 1]) {
    const other = actions({ followUpStep: step });
    await other.service.execute(RESUME_FOLLOW_UP_TOOL, { reason: "x" }, "ct1", "cv1");
    assert.equal(other.convo.followUpStep, step);
    assert.deepEqual(other.notes, []);
  }
});

test("sin chat (o sin motivo) no hay nada que parar; y el resumen dice qué hizo", async () => {
  const a = actions();
  await assert.rejects(a.service.execute(STOP_FOLLOW_UP_TOOL, { reason: "no le interesa" }, "ct1", null), /chat/);
  assert.equal(a.service.summarize(STOP_FOLLOW_UP_TOOL, { reason: "no le interesa" }), "Dejar de hacer seguimiento (no le interesa)");
  assert.equal(a.service.summarize(RESUME_FOLLOW_UP_TOOL, { reason: "volvió a preguntar" }), "Reanudar el seguimiento (volvió a preguntar)");
});

// ── El agente las recibe cuando toca ───────────────────────────
const say = (t: string) => ({ stopReason: "end_turn", content: [{ type: "text", text: t }] });
const CALM = { intent: "no le interesa", sentiment: "neutral", urgency: "low", requiresHuman: false };

function agent(opts: { said: string; replies: Row[]; followUps?: unknown; step?: number; active?: boolean; mode?: "AUTOPILOT" | "COPILOT" }) {
  const calls: Row[] = [];
  const done: Row[] = [];
  const service = Object.create(AgentService.prototype) as AgentService & Row;
  service.logger = { warn: () => undefined, error: () => undefined, log: () => undefined };
  service.prisma = {
    conversation: {
      findUnique: async () => ({
        id: "cv1",
        contactId: "ct1",
        aiMode: opts.mode ?? "AUTOPILOT",
        channelKind: "whatsapp",
        referral: null,
        followUpStep: opts.step ?? 0,
        windowExpiresAt: new Date(Date.now() + 3600_000),
        contact: { id: "ct1", name: "Carlos", phone: "+51987654321", metadata: {}, aiMemory: null, optIn: true, lastMessageAt: null },
      }),
    },
    productField: { findMany: async () => [] },
    customField: { findMany: async () => [] },
    deal: { findFirst: async () => null },
    message: {
      findMany: async () => [{ direction: "INBOUND", type: "TEXT", content: opts.said, interactive: null }],
      findFirst: async () => ({ type: "TEXT" }),
    },
    aiRun: { create: async () => ({ id: "run1" }), update: async () => undefined },
    aiToolCall: { create: async () => undefined },
  };
  service.bots = {
    resolveForConversation: async () => ({
      id: "bot1",
      name: "Lucía",
      isActive: opts.active ?? true,
      systemPrompt: "Eres Lucía, de Muebles Roble.",
      enabledTools: ["search_products"],
      followUps: opts.followUps === undefined ? FOLLOW_UPS : opts.followUps,
      model: "gpt-5-mini",
      effort: "medium",
      maxIterations: 6,
      escalationRules: { keywords: [], minConfidence: 0, escalateOnNegativeSentiment: false },
      monthlyTokenBudget: 0,
    }),
  };
  service.actions = {
    loadContext: async () => ({ tags: [], stages: [], sellers: [], customFields: [], leadStatuses: [], productFiles: [], productsWithImage: [], productFields: [], paymentMethods: [], bookingServices: [], bookingStaff: [] }),
    pendingFor: async () => [],
    summarize: (name: string) => `Hacer ${name}`,
    record: async () => undefined,
    execute: async (name: string, input: Row, contactId: string, conversationId: string | null) => {
      done.push({ name, input, contactId, conversationId });
      return "Hecho.";
    },
  };
  service.aiSettings = { allowsConversation: async () => true };
  service.knowledge = { retrieve: async () => [] };
  service.bookings = { agentContextText: async () => "" };
  service.llm = {
    name: "openai",
    classify: async () => CALM,
    generate: async (req: Row) => {
      calls.push(JSON.parse(JSON.stringify(req)));
      const r = opts.replies[Math.min(calls.length - 1, opts.replies.length - 1)]!;
      return { ...r, usage: { inputTokens: 100, outputTokens: 10 }, model: "gpt-5-mini" };
    },
  };
  return { service, calls, done };
}
const toolNames = (call: Row): string[] => (call.tools ?? []).map((t: Row) => t.name);

test("con seguimientos, el agente recibe «parar» y la regla de cuándo usarla, sin que nadie la marque", async () => {
  const a = agent({ said: "No me interesa, gracias", replies: [say("Entendido, Carlos.")] });
  await a.service.suggest("cv1");
  assert.ok(toolNames(a.calls[0]!).includes(STOP_FOLLOW_UP_TOOL));
  assert.ok(!toolNames(a.calls[0]!).includes(RESUME_FOLLOW_UP_TOOL));
  assert.ok(toolNames(a.calls[0]!).includes("search_products"), "y conserva las suyas");
  assert.match(a.calls[0]!.system, new RegExp(STOP_FOLLOW_UP_TOOL));
});

test("sin seguimientos, con la opción apagada o con el agente inactivo, no la recibe", async () => {
  for (const patch of [{ followUps: null }, { followUps: { ...FOLLOW_UPS, enabled: false } }, { followUps: { ...FOLLOW_UPS, stopOnRefusal: false } }, { active: false }]) {
    const a = agent({ said: "No me interesa", replies: [say("Entendido.")], ...patch });
    await a.service.suggest("cv1");
    assert.ok(!toolNames(a.calls[0]!).includes(STOP_FOLLOW_UP_TOOL), JSON.stringify(patch));
    assert.doesNotMatch(a.calls[0]!.system, new RegExp(STOP_FOLLOW_UP_TOOL));
  }
});

test("en un chat que ya paró, el agente sabe que está parado y recibe «reanudar»", async () => {
  const a = agent({ said: "Gracias", replies: [say("A ti, Carlos.")], step: FOLLOW_UP_STOPPED });
  await a.service.suggest("cv1");
  assert.ok(toolNames(a.calls[0]!).includes(RESUME_FOLLOW_UP_TOOL));
  assert.ok(!toolNames(a.calls[0]!).includes(STOP_FOLLOW_UP_TOOL));
  assert.match(a.calls[0]!.systemDynamic, /seguimiento.*detenido/i, "lo de este chat va en la parte que cambia, no en la que se guarda en caché");
  // En un chat normal esa línea no está.
  const normal = agent({ said: "Hola", replies: [say("Hola, Carlos.")] });
  await normal.service.suggest("cv1");
  assert.doesNotMatch(normal.calls[0]!.systemDynamic, /detenido/i);
});

test("cuando el cliente dice que no, el agente para el seguimiento de ESE chat y su despedida sale igual", async () => {
  const a = agent({
    said: "No me interesa, gracias",
    replies: [
      { stopReason: "tool_use", content: [{ type: "text", text: "Entendido, Carlos. Gracias por tu tiempo." }, { type: "tool_use", id: "s1", name: STOP_FOLLOW_UP_TOOL, input: { reason: "Dijo que no le interesa" } }] },
      say("Entendido, Carlos. Gracias por tu tiempo."),
    ],
  });
  const r = await a.service.suggest("cv1");
  assert.deepEqual(a.done, [{ name: STOP_FOLLOW_UP_TOOL, input: { reason: "Dijo que no le interesa" }, contactId: "ct1", conversationId: "cv1" }]);
  assert.equal(r.suggestion, "Entendido, Carlos. Gracias por tu tiempo.");
  assert.equal(r.escalate, false, "parar el seguimiento no es pasar el chat a una persona");
});
