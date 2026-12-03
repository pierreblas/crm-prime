/**
 * Cuándo pasa el agente el chat a una persona, y en qué orden.
 *
 * En una clínica y un estudio de abogados de prueba, 7 de 7 pedidos de cita
 * acabaron en «te paso con una persona»: el clasificador leía «quiero una cita
 * con el pediatra» como «pide una persona». Y la regla se aplicaba DESPUÉS de
 * que el agente trabajara: canceló una cita y al cliente le llegó el aviso
 * genérico, no la confirmación. Sin base de datos ni modelo.
 *
 *   npm run test:handoff --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { AgentService } from "../src/modules/ai/agent.service";
import { CLASSIFY_SYSTEM, classifyAbout, classifySystem } from "../src/modules/ai/classify.prompt";

type Row = Record<string, any>;

const text = (t: string) => ({ stopReason: "end_turn", content: [{ type: "text", text: t }] });
const uses = (name: string, input: Row) => ({ stopReason: "tool_use", content: [{ type: "tool_use", id: `${name}_1`, name, input }] });
const CALM = { intent: "cita", sentiment: "neutral", urgency: "low", requiresHuman: false };
const WANTS_PERSON = { intent: "hablar con alguien", sentiment: "neutral", urgency: "low", requiresHuman: true };
const FACTORY_RULES = { keywords: ["asesor", "humano", "persona", "reclamo"], minConfidence: 0.75, escalateOnNegativeSentiment: true };

function agent(opts: {
  said: string;
  classification: Row;
  replies: Row[];
  mode?: "AUTOPILOT" | "COPILOT";
  tools?: string[];
  rules?: Row | null;
  /** Servicios de la agenda con alguien que los atienda. */
  services?: string[];
}) {
  const calls: Row[] = [];
  const done: Row[] = [];
  const saved: Row[] = [];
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
    aiRun: { create: async () => ({ id: "run1" }), update: async ({ data }: Row) => saved.push(data) },
    aiToolCall: { create: async () => undefined },
  };
  const tools = opts.tools ?? ["cancel_appointment", "handoff_to_human"];
  service.bots = {
    resolveForConversation: async () => ({
      id: "bot1",
      name: "Lucía",
      systemPrompt: "Eres Lucía, de la Clínica San Gabriel.",
      enabledTools: tools,
      model: "gpt-5-mini",
      effort: "medium",
      maxIterations: 6,
      escalationRules: opts.rules === undefined ? FACTORY_RULES : opts.rules,
      monthlyTokenBudget: 0,
    }),
  };
  const services = opts.services ?? ["Consulta de medicina general"];
  service.actions = {
    loadContext: async () => ({ tags: [], productFiles: [], productsWithImage: [], bookingServices: services, bookingStaff: ["Dr. Torres"] }),
    pendingFor: async () => [],
    summarize: (name: string) => `Hacer ${name}`,
    record: async () => undefined,
    execute: async (name: string, input: Row) => {
      done.push({ name, input });
      return "Cita cancelada: Consulta de medicina general del miércoles, 9 de diciembre, 16:00.";
    },
  };
  service.aiSettings = { allowsConversation: async () => true };
  service.knowledge = { retrieve: async () => [] };
  service.bookings = { agentContextText: async () => "\n\n## Fecha y citas\nHoy es jueves." };
  service.llm = {
    name: "openai",
    classify: async () => opts.classification,
    generate: async (req: Row) => {
      calls.push(JSON.parse(JSON.stringify(req)));
      const r = opts.replies[Math.min(calls.length - 1, opts.replies.length - 1)]!;
      return { ...r, usage: { inputTokens: 100, outputTokens: 10 }, model: "gpt-5-mini" };
    },
  };
  return { service, calls, done, saved };
}

const CANCEL = [uses("cancel_appointment", { reason: "Se va de viaje" }), text("Listo, Carlos: tu cita quedó cancelada.")];

// ── El orden: primero se decide, después se actúa ─────────────
test("en piloto automático, si las reglas pasan el chat a una persona, el agente no actúa ni gasta una llamada", async () => {
  const a = agent({ said: "Mejor cancélala, estoy harto de esperar", classification: { ...CALM, sentiment: "negative" }, replies: CANCEL });
  const r = await a.service.suggest("cv1");
  assert.equal(r.escalate, true);
  assert.match(r.escalationReason ?? "", /molesto/i);
  assert.equal(a.done.length, 0, "no cancela una cita cuya confirmación el cliente nunca vería");
  assert.equal(a.calls.length, 0, "ni llama al modelo");
  assert.equal(r.suggestion, null);
  assert.equal(a.saved.at(-1)!.status, "ESCALATED", "la corrida queda registrada con su motivo");
  assert.match(a.saved.at(-1)!.escalationReason, /molesto/i);
});

test("lo mismo con una palabra de las que piden una persona y con «parece pedir una persona»", async () => {
  const word = agent({ said: "quiero hablar con un asesor", classification: CALM, replies: CANCEL });
  const rw = await word.service.suggest("cv1");
  assert.deepEqual([rw.escalate, word.calls.length, word.done.length], [true, 0, 0]);
  assert.match(rw.escalationReason ?? "", /asesor/);

  const person = agent({ said: "pásame con alguien del equipo", classification: WANTS_PERSON, replies: CANCEL });
  const rp = await person.service.suggest("cv1");
  assert.deepEqual([rp.escalate, person.calls.length, person.done.length], [true, 0, 0]);
  assert.match(rp.escalationReason ?? "", /parece pedir una persona/);
});

test("sin regla que se cumpla, el agente cancela y el cliente recibe SU confirmación", async () => {
  const a = agent({ said: "Mejor cancélala, me voy de viaje", classification: CALM, replies: CANCEL });
  const r = await a.service.suggest("cv1");
  assert.equal(a.done.length, 1);
  assert.equal(r.escalate, false);
  assert.equal(r.suggestion, "Listo, Carlos: tu cita quedó cancelada.");
});

test("en copiloto se sigue redactando la sugerencia: quien atiende la quiere aunque el chat ya sea suyo", async () => {
  const a = agent({ said: "pásame con alguien del equipo", classification: WANTS_PERSON, replies: [text("Claro, te atiende una persona del equipo.")], mode: "COPILOT" });
  const r = await a.service.suggest("cv1");
  assert.equal(a.calls.length, 1);
  assert.equal(r.suggestion, "Claro, te atiende una persona del equipo.");
  assert.equal(r.escalate, true);
});

test("«nunca por su cuenta» (nivel 0) y sin la regla del enojo: el agente lo intenta todo", async () => {
  const a = agent({
    said: "pásame con alguien del equipo",
    classification: { ...WANTS_PERSON, sentiment: "negative" },
    replies: [text("Cuéntame, ¿en qué te ayudo?")],
    rules: { keywords: [], minConfidence: 0, escalateOnNegativeSentiment: false },
  });
  const r = await a.service.suggest("cv1");
  assert.deepEqual([r.escalate, a.calls.length], [false, 1]);
});

// ── Qué es «pedir una persona» ────────────────────────────────
test("al clasificador se le dice qué cuenta: pedir una cita o un profesional no es pedir una persona del equipo", () => {
  // Lo que disparaba el traspaso en la clínica y el estudio de prueba.
  assert.match(CLASSIFY_SYSTEM, /requiresHuman/);
  assert.match(CLASSIFY_SYSTEM, /cita/i, "pedir una cita no cuenta");
  assert.match(CLASSIFY_SYSTEM, /(médico|doctor|abogado)/i, "pedir al profesional que el negocio ofrece tampoco");
  assert.match(CLASSIFY_SYSTEM, /precio/i, "ni preguntar un precio");
  // El ánimo es hacia el negocio: contar su propio problema no es estar molesto.
  assert.match(CLASSIFY_SYSTEM, /sentiment/);
  assert.match(CLASSIFY_SYSTEM, /(su propio problema|su problema)/i);
  assert.match(CLASSIFY_SYSTEM, /JSON/);
});

// ── La agenda, lista o por configurar ─────────────────────────
test("con la agenda lista, las reglas de citas van en las instrucciones", async () => {
  const a = agent({ said: "Quiero una cita", classification: CALM, replies: [text("¿Para qué especialidad?")], tools: ["check_availability", "book_appointment", "handoff_to_human"] });
  await a.service.suggest("cv1");
  const system = `${a.calls[0]!.system}\n${a.calls[0]!.systemDynamic ?? ""}`;
  assert.match(system, /antes de ofrecer horarios consulta check_availability/);
  assert.ok(a.calls[0]!.tools.some((t: Row) => t.name === "check_availability"));
});

test("con las herramientas de cita puestas pero la agenda sin servicios, el agente sabe que aún no puede reservar", async () => {
  const a = agent({
    said: "Quiero una cita",
    classification: CALM,
    replies: [text("¿Qué día te queda mejor?")],
    tools: ["check_availability", "book_appointment", "handoff_to_human"],
    services: [],
  });
  await a.service.suggest("cv1");
  const system = `${a.calls[0]!.system}\n${a.calls[0]!.systemDynamic ?? ""}`;
  assert.ok(!a.calls[0]!.tools.some((t: Row) => t.name === "check_availability"), "la herramienta no existe todavía");
  assert.doesNotMatch(system, /antes de ofrecer horarios consulta check_availability/, "no se le pide usar lo que no tiene");
  assert.match(system, /agenda .*(aún|todavía) no/i);
  assert.match(system, /handoff_to_human/);
});

// ── El clasificador sabe a qué se dedica el negocio ───────────
// «Quiero hablar con un abogado de familia» en un estudio de abogados es pedir
// el servicio; en una zapatería sería una amenaza. Sin saber qué hace el negocio
// no se puede distinguir, y seguía pasando el chat a una persona.
test("lo que se le cuenta del negocio: sus instrucciones, qué agenda y quién atiende", () => {
  const about = classifyAbout({
    instructions: "# ROL\nEres Mateo, asistente de Estudio Vargas & Asociados,   un estudio de abogados en Lima.\n" + "x".repeat(2000),
    services: ["Primera consulta gratuita", "Consulta legal de familia"],
    staff: ["Dra. Elena Soto", "Dr. Martín Vargas"],
  });
  assert.match(about, /Eres Mateo, asistente de Estudio Vargas & Asociados, un estudio de abogados en Lima\./, "sin saltos ni espacios de más");
  assert.match(about, /Citas que agenda el asistente: Primera consulta gratuita, Consulta legal de familia\./);
  assert.match(about, /Profesionales que atienden: Dra\. Elena Soto, Dr\. Martín Vargas\./);
  assert.ok(about.length < 1100, "solo el comienzo de las instrucciones: es para situarse, no para leerlas");
  // Sin nada que contar no se inventa un apartado.
  assert.equal(classifyAbout({}), "");
  assert.equal(classifySystem(""), CLASSIFY_SYSTEM);
  const system = classifySystem(about);
  assert.ok(system.startsWith(CLASSIFY_SYSTEM));
  assert.match(system, /El negocio[^\n]*\n[\s\S]*Profesionales que atienden/);
});

test("el agente le pasa ese contexto al clasificar el mensaje", async () => {
  const a = agent({ said: "Quiero hablar con un abogado de familia", classification: CALM, replies: [text("Con gusto.")], tools: ["check_availability", "book_appointment"] });
  const seen: any[] = [];
  a.service.llm.classify = async (...args: any[]) => {
    seen.push(args);
    return CALM;
  };
  await a.service.suggest("cv1");
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], "Quiero hablar con un abogado de familia");
  assert.match(seen[0][1], /Eres Lucía, de la Clínica San Gabriel\./);
  assert.match(seen[0][1], /Citas que agenda el asistente: Consulta de medicina general\./);
  assert.match(seen[0][1], /Profesionales que atienden: Dr\. Torres\./);
});
