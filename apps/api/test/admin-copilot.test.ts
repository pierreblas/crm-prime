/**
 * Copiloto (el botón de la cabecera, para administradores y vendedores):
 * documentación, historial, bucle de herramientas, que las consultas no se
 * salgan de la empresa ni del alcance de quien pregunta, que no enseñen
 * secretos y que gaste la IA de la empresa desde la primera pregunta.
 *
 *   npm run test:admincopilot --workspace=apps/api
 */
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_AGENT_PERMISSIONS, FULL_PERMISSIONS, type UserPermissions } from "@crm/shared";
import { docsDir, docsIndex, loadDocs, parseDoc } from "../src/modules/ai/admin-copilot.docs";
import { AdminCopilotTools } from "../src/modules/ai/admin-copilot.tools";
import { CopilotSalesTools } from "../src/modules/ai/copilot-sales.tools";
import { CopilotActionsService } from "../src/modules/ai/copilot-actions.service";
import type { CopilotViewer } from "../src/modules/ai/copilot-viewer";
import { AdminCopilotService, MAX_STEPS, toLlmHistory } from "../src/modules/ai/admin-copilot.service";
import { CopilotController } from "../src/modules/ai/copilot.controller";
import { draftsOf, moneyFigures, ungroundedFigures } from "../src/modules/ai/copilot-drafts";
import { PermissionsService } from "../src/modules/permissions/permissions.service";
import { ROLES_KEY } from "../src/common/decorators/roles.decorator";
import type { LlmRequest, LlmResponse } from "../src/modules/ai/llm.types";

type Handler = (args: any) => unknown;

/** Prisma de mentira: cada modelo responde vacío salvo lo que se sobrescribe. */
function fakePrisma(over: Record<string, Record<string, Handler>> = {}) {
  return new Proxy(
    {},
    {
      get: (_, model: string) =>
        new Proxy(
          {},
          {
            get: (_, op: string) => async (args: any) => {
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
}

const settings = {
  status: async () => ({ ready: true, provider: "openai", model: "gpt-test", source: "own", saas: true, included: null }),
} as any;
const tenant = { orgId: () => "org-1" } as any;
const knowledge = { search: async () => [] } as any;

function toolsWith(prisma: any) {
  return new AdminCopilotTools(prisma, settings, tenant, new CopilotSalesTools(prisma, knowledge));
}

/** Quien pregunta: un administrador lo ve todo; un vendedor, lo de su alcance. */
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

/** Usuarios de mentira para PermissionsService: u1 administra, u2 vende con la fuente s1. */
const USERS: Record<string, any> = {
  u1: { name: "Ana", email: "a@x", role: "ADMIN", permissions: null, sources: [] },
  u2: { name: "Luis", email: "l@x", role: "AGENT", permissions: { scope: "sources" }, sources: [{ sourceId: "s1" }] },
};
const userRow = ({ where }: any) => USERS[where.id] ?? null;

function serviceWith(prisma: any, llm: any, s: any = settings) {
  // Lo que propone hacer se prueba en copilot-actions.test.ts; aquí basta con que exista.
  const actions = new CopilotActionsService(prisma, tenant, {} as any, {} as any, {} as any, { emit: () => true } as any);
  // La voz se prueba en copilot-voice.test.ts.
  return new AdminCopilotService(prisma, s, tenant, toolsWith(prisma), actions, {} as any, new PermissionsService(prisma), llm);
}

test("la documentación se indexa desde apps/web/content/docs", () => {
  const docs = loadDocs(docsDir());
  const meta = docs.find((d) => d.slug === "meta-ads");
  assert.ok(meta, `falta meta-ads en ${docsDir()}`);
  assert.equal(meta.title, "Anuncios y leads de Meta");
  assert.ok(meta.sections.includes("Lead Ads (formularios)"));
  assert.match(docsIndex(docs), /- meta-ads: Anuncios y leads de Meta \(/);

  const d = parseDoc("x", "intro\n# Título\n\n## Uno\ntexto\n### Sub\n## Dos");
  assert.equal(d.title, "Título");
  assert.deepEqual(d.sections, ["Uno", "Dos"]);
});

test("read_doc solo lee documentos de la lista, nunca rutas", async () => {
  const tools = toolsWith(fakePrisma());
  assert.match(tools.readDoc("meta-ads"), /^# Anuncios y leads de Meta/);
  for (const bad of ["../../../package", "..\\..\\.env", "/etc/passwd", "meta-ads.md"]) {
    assert.match(tools.readDoc(bad), /^No hay ningún documento/, bad);
  }
  const readDoc = tools.definitions(ADMIN).find((t) => t.name === "read_doc");
  assert.ok((readDoc?.input_schema as any).properties.slug.enum.includes("meta-ads"));
});

test("el historial empieza por una pregunta y junta turnos seguidos", () => {
  const h = toLlmHistory([
    { role: "assistant", content: "hola" },
    { role: "user", content: "a" },
    { role: "user", content: "b" },
    { role: "assistant", content: "c" },
    { role: "user", content: "d" },
  ]);
  assert.deepEqual(h, [
    { role: "user", content: "a\n\nb" },
    { role: "assistant", content: "c" },
    { role: "user", content: "d" },
  ]);
  const long = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? ("assistant" as const) : ("user" as const), content: `m${i}` }));
  const cut = toLlmHistory([...long, { role: "user", content: "fin" }]);
  assert.ok(cut.length <= 20);
  assert.equal(cut[0]!.role, "user");
  assert.equal(cut[cut.length - 1]!.content, "fin");
});

function fakeLlm(script: (req: LlmRequest, call: number) => LlmResponse) {
  const calls: LlmRequest[] = [];
  return {
    calls,
    llm: {
      name: "openai",
      classify: async () => ({}) as any,
      generate: async (req: LlmRequest) => {
        calls.push(structuredClone(req));
        return script(req, calls.length);
      },
    },
  };
}
const reply = (text: string): LlmResponse => ({
  stopReason: "end_turn",
  content: [{ type: "text", text }],
  usage: { inputTokens: 1, outputTokens: 1 },
  model: "gpt-test",
});
const toolUse = (id: string, name: string, input: Record<string, unknown> = {}): LlmResponse => ({
  stopReason: "tool_use",
  content: [{ type: "tool_use", id, name, input }],
  usage: { inputTokens: 1, outputTokens: 1 },
  model: "gpt-test",
});

test("consulta con herramientas y responde, contando como «admin_copilot»", async () => {
  const prisma = fakePrisma({ organization: { findUnique: () => ({ name: "Bistion" }) }, user: { findUnique: userRow } });
  const { llm, calls } = fakeLlm((req, n) => (n === 1 ? toolUse("t1", "read_doc", { slug: "meta-ads" }) : reply("Ve a [Formularios](/settings?tab=channels&channel=facebook).")));
  const svc = serviceWith(prisma, llm);

  const out = await svc.ask({ messages: [{ role: "user", content: "¿Cómo conecto Facebook?" }], path: "/settings?tab=tags" }, "u1");

  assert.equal(out.reply, "Ve a [Formularios](/settings?tab=channels&channel=facebook).");
  assert.deepEqual(out.consulted, ["Documentación: Anuncios y leads de Meta"]);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.feature === "admin_copilot"));
  assert.match(calls[0]!.systemDynamic!, /Empresa: Bistion\.[\s\S]*Ana[\s\S]*\/settings\?tab=tags/);
  assert.match(calls[0]!.system, /PREPARAS cambios; nunca los haces tú/);
  const second = calls[1]!.messages;
  const result = (second[second.length - 1]!.content as any[])[0];
  assert.equal(result.type, "tool_result");
  assert.match(result.content, /^# Anuncios y leads de Meta/);
});

test("el bucle tiene tope, avisa antes del final y no repite consultas", async () => {
  const prisma = fakePrisma({ user: { findUnique: userRow } });
  const { llm, calls } = fakeLlm((_, n) => toolUse(`t${n}`, "team"));
  const svc = serviceWith(prisma, llm);

  const out = await svc.ask({ messages: [{ role: "user", content: "¿Quién atiende?" }] }, "u1");

  assert.equal(calls.length, MAX_STEPS);
  assert.match(out.reply, /No llegué a una respuesta/);
  assert.deepEqual(out.consulted, ["Equipo y fuentes"]);
  const results = calls[2]!.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b: any) => b.type === "tool_result");
  assert.ok(results.some((b: any) => /Ya lo consultaste/.test(b.content)));
  const last = calls[MAX_STEPS - 1]!.messages;
  const nudge = (last[last.length - 1]!.content as any[]).find((b) => b.type === "text");
  assert.match(nudge.text, /Ya no puedes hacer más consultas/);
});

test("los leads de Meta se piden solo por las páginas de la empresa", async () => {
  const seen: any[] = [];
  const prisma = fakePrisma({
    metaPage: {
      findMany: () => [
        { pageId: "p1", name: "Bistion", isActive: true, subscribedAt: new Date(), tagIds: [], createDeal: false, dealStageId: null, formRules: [], source: null, template: null },
      ],
    },
    metaLead: {
      findMany: (args) => {
        seen.push(args.where);
        return [];
      },
      groupBy: (args) => {
        seen.push(args.where);
        return [];
      },
    },
  });
  const tools = toolsWith(prisma);
  const out = JSON.parse(await tools.run("meta_leads", {}, ADMIN));
  assert.equal(out.paginas[0].fuente, "Formulario de Facebook (automática)");
  await tools.run("find_contacts", { query: "Juan" }, ADMIN);
  await tools.run("recent_problems", {}, ADMIN);
  assert.ok(seen.length >= 4);
  for (const w of seen) assert.deepEqual(w.pageId, { in: ["p1"] });
});

test("las herramientas no devuelven secretos ni URLs completas", async () => {
  const prisma = fakePrisma({
    integrationSetting: {
      findFirst: () => ({ twilioAccountSid: "AC-secret-sid", twilioNumber: "+51999", voyageKeyEnc: "enc:voyage", whatsappAppId: null }),
    },
    webhookSubscription: {
      findMany: () => [
        { name: "n8n", url: "https://n8n.ejemplo.com/webhook/abc123token", isActive: true, lastStatus: 500, lastError: "HTTP 500", lastDeliveryAt: null, failedCount: 3, deliveredCount: 1 },
      ],
    },
  });
  const tools = toolsWith(prisma);
  const overview = await tools.run("account_overview", {}, ADMIN);
  assert.doesNotMatch(overview, /AC-secret-sid|enc:voyage/);
  assert.match(overview, /"llamadasTwilio":true/);
  const problems = await tools.run("recent_problems", { days: 3 }, ADMIN);
  assert.match(problems, /"destino":"n8n\.ejemplo\.com"/);
  assert.doesNotMatch(problems, /abc123token/);
});

test("una herramienta que falla responde con el error, sin romper la respuesta", async () => {
  const prisma = fakePrisma({ user: { findMany: () => Promise.reject(new Error("db caída")) } });
  const tools = toolsWith(prisma);
  assert.equal(await tools.run("team", {}, ADMIN), "Error al consultar: db caída");
  assert.match(String(await tools.run("borrar_todo", {}, ADMIN)), /no existe/);
});

// ── Lo que gasta: la IA de la empresa, desde la primera pregunta ──

/** Ajustes de IA de mentira: la IA de Driony con el cupo del plan, gastado o no. */
function planSettings(opts: { full?: boolean; exhausted?: boolean } = {}) {
  return {
    status: async () => ({
      ready: true,
      provider: "openai",
      model: "gpt-test",
      source: "included",
      saas: true,
      included: { full: !!opts.full, exhausted: !!opts.exhausted, resetsAt: "2026-12-01T00:00:00.000Z" },
    }),
  } as any;
}

/** En desarrollo local el copiloto contesta simulado en vez de fallar: aquí se mira lo de producción. */
async function inProduction(fn: () => Promise<void>) {
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await fn();
  } finally {
    process.env.NODE_ENV = nodeEnv;
  }
}

test("cada pregunta gasta la IA de la empresa: no hay preguntas gratis ni llamadas de cortesía", async () => {
  const written: string[] = [];
  const prisma = fakePrisma({
    user: { findUnique: userRow },
    adminCopilotQuestion: { create: () => written.push("pregunta") },
  });
  const { llm, calls } = fakeLlm((_, n) => (n === 1 ? toolUse("t1", "team") : reply("Lo atiende Luis.")));
  const svc = serviceWith(prisma, llm, planSettings());

  const out = await svc.ask({ messages: [{ role: "user", content: "¿Quién atiende?" }] }, "u1");

  assert.equal(out.reply, "Lo atiende Luis.");
  assert.ok(!("free" in out), "la respuesta ya no dice si fue gratis");
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => !("courtesy" in c)), "ninguna llamada pide que la pague Driony aparte del cupo");
  assert.deepEqual(written, [], "ya no hay contador de preguntas que llevar");
});

test("con los tokens del plan gastados el copiloto se detiene y dice cómo seguir", async () => {
  const prisma = fakePrisma({ user: { findUnique: userRow } });
  const { llm, calls } = fakeLlm(() => reply("no debería llegar"));
  const svc = serviceWith(prisma, llm, planSettings({ full: true }));

  await inProduction(async () => {
    await assert.rejects(
      () => svc.ask({ messages: [{ role: "user", content: "hola" }] }, "u1"),
      (e: any) => {
        const body = e.getResponse();
        assert.equal(body.code, "AI_NOT_CONFIGURED");
        assert.match(body.message, /tokens de IA de este mes se gastaron/);
        assert.match(body.message, /tokens extra/);
        assert.doesNotMatch(body.message, /gratis/);
        return true;
      },
    );
  });
  assert.equal(calls.length, 0);
});

test("sin IA en la empresa, el aviso manda a configurarla", async () => {
  const prisma = fakePrisma({ user: { findUnique: userRow } });
  const { llm, calls } = fakeLlm(() => reply("no debería llegar"));
  const sinIa = { status: async () => ({ ready: false, provider: "fake", model: "fake", source: "none", saas: true, included: null }) };
  const svc = serviceWith(prisma, llm, sinIa);

  await inProduction(async () => {
    await assert.rejects(
      () => svc.ask({ messages: [{ role: "user", content: "hola" }] }, "u1"),
      (e: any) => {
        assert.match(e.getResponse().message, /Ajustes › Inteligencia Artificial/);
        assert.doesNotMatch(e.getResponse().message, /gratis/);
        return true;
      },
    );
  });
  assert.equal(calls.length, 0);
});

// ── Para vendedores y administradores ──────────────────────────

const CONFIG_TOOLS = ["account_overview", "ai_agents", "team", "pipelines", "meta_leads", "recent_problems"];
const SALES_TOOLS = ["my_day", "read_conversation", "open_deals", "sales_results", "products", "search_knowledge"];

test("el copiloto ya no es solo de administradores", () => {
  const roles = Reflect.getMetadata(ROLES_KEY, CopilotController.prototype.askAdmin);
  assert.equal(roles, undefined, "cualquier persona del equipo puede preguntar");
});

test("un vendedor recibe las consultas de ventas y ninguna de configuración", async () => {
  const prisma = fakePrisma({ organization: { findUnique: () => ({ name: "Bistion" }) }, user: { findUnique: userRow } });
  const { llm, calls } = fakeLlm(() => reply("Escríbele a Juan."));
  const svc = serviceWith(prisma, llm);

  await svc.ask({ messages: [{ role: "user", content: "¿A quién le escribo hoy?" }] }, "u2");

  const names = calls[0]!.tools!.map((t) => t.name);
  for (const t of CONFIG_TOOLS) assert.ok(!names.includes(t), `${t} no es para vendedores`);
  for (const t of [...SALES_TOOLS, "read_doc", "find_contacts"]) assert.ok(names.includes(t), `falta ${t}`);
  assert.match(calls[0]!.system, /VENDEDOR/);
  assert.doesNotMatch(calls[0]!.system, /ADMINISTRADOR de una empresa/);
  assert.match(calls[0]!.systemDynamic!, /Luis/);
});

test("un administrador conserva las consultas de configuración y suma las de ventas", async () => {
  const prisma = fakePrisma({ user: { findUnique: userRow } });
  const { llm, calls } = fakeLlm(() => reply("Hecho."));
  const svc = serviceWith(prisma, llm);

  await svc.ask({ messages: [{ role: "user", content: "¿Cómo va el equipo?" }] }, "u1");

  const names = calls[0]!.tools!.map((t) => t.name);
  for (const t of [...CONFIG_TOOLS, ...SALES_TOOLS, "read_doc", "find_contacts"]) assert.ok(names.includes(t), `falta ${t}`);
  assert.match(calls[0]!.system, /ADMINISTRADOR/);
  assert.match(calls[0]!.system, /PREPARAS cambios; nunca los haces tú/);
});

test("las secciones que el vendedor no tiene quitan su consulta", () => {
  const tools = toolsWith(fakePrisma());
  const sinNada = seller({}, { sections: { dashboard: false, pipeline: false, products: false, automation: false, knowledge: false } });
  const names = tools.definitions(sinNada).map((t) => t.name);
  for (const t of ["open_deals", "sales_results", "products", "search_knowledge"]) assert.ok(!names.includes(t), t);
  for (const t of ["my_day", "read_conversation", "find_contacts", "read_doc"]) assert.ok(names.includes(t), t);
});

test("una consulta que no le toca a un vendedor se rechaza sin tocar la base", async () => {
  let touched = 0;
  const count = () => (touched++, []);
  const prisma = fakePrisma({ user: { findMany: count }, source: { findMany: count }, deal: { findMany: count, count } });
  const tools = toolsWith(prisma);
  for (const t of CONFIG_TOOLS) assert.match(await tools.run(t, {}, seller()), /solo.*administrador/i, t);
  const sinPanel = seller({}, { sections: { ...DEFAULT_AGENT_PERMISSIONS.sections, dashboard: false } });
  assert.match(await tools.run("sales_results", {}, sinPanel), /no tienes acceso/i);
  assert.equal(touched, 0);
});

test("el contexto dice qué chat tiene abierto y la hora local de quien pregunta", async () => {
  const prisma = fakePrisma({ user: { findUnique: userRow } });
  const { llm, calls } = fakeLlm(() => reply("Hecho."));
  const svc = serviceWith(prisma, llm);

  await svc.ask({ messages: [{ role: "user", content: "¿Qué le respondo?" }], path: "/", conversationId: "conv-9", timeZone: "America/Lima" }, "u2");

  const ctx = calls[0]!.systemDynamic!;
  assert.match(ctx, /conv-9/);
  assert.match(ctx, /America\/Lima/);
  // Una zona inventada no llega al modelo ni a los formatos de fecha.
  await svc.ask({ messages: [{ role: "user", content: "hola" }], timeZone: "Marte/Olimpo; DROP" }, "u2");
  assert.doesNotMatch(calls[1]!.systemDynamic!, /Marte/);
});

test("buscar contactos como vendedor: solo su alcance, teléfono oculto si no puede verlo y sin leads huérfanos", async () => {
  const queries: any[] = [];
  let orphanQueries = 0;
  const prisma = fakePrisma({
    contact: {
      findMany: (args) => {
        queries.push(args);
        return [
          { name: "Juan Pérez", phone: "+51977060001", origin: "whatsapp", originDetail: null, createdAt: new Date(), lastMessageAt: new Date(), source: { name: "Web" }, tags: [], conversations: [], deals: [], metaLeads: [] },
        ];
      },
    },
    metaPage: { findMany: () => [{ pageId: "p1" }] },
    metaLead: { findMany: () => (orphanQueries++, []) },
  });
  const tools = toolsWith(prisma);
  const sinTelefono = seller({}, { actions: { seePhone: false, reassign: false } });

  const out = JSON.parse(await tools.run("find_contacts", { query: "Juan" }, sinTelefono));

  assert.equal(out.contactos[0].telefono, "+51••••••001");
  const scope = /"sourceId":\{"in":\["s1"\]\}/;
  assert.match(JSON.stringify(queries[0].where), scope, "la búsqueda lleva el alcance del vendedor");
  assert.match(JSON.stringify(queries[0].select.conversations.where), scope, "y sus conversaciones también");
  assert.equal(orphanQueries, 0, "los leads sin contacto son cosa del administrador");
  assert.equal(out.leadsSinContacto, undefined);

  const comoAdmin = JSON.parse(await tools.run("find_contacts", { query: "Juan" }, ADMIN));
  assert.equal(comoAdmin.contactos[0].telefono, "+51977060001");
});

test("buscar contactos: la ventana de cada chat va en palabras y con la regla de su canal, no como una fecha", async () => {
  const now = Date.now();
  const conv = (channelKind: string, windowExpiresAt: Date | null) => ({
    id: "c-" + channelKind, status: "OPEN", channelKind, aiMode: "COPILOT", aiPausedUntil: null, handoffReason: null,
    awaitingReply: true, windowExpiresAt, lastMessageAt: new Date(now - 30 * 3_600_000), channel: null, assignedAgent: null, messages: [],
  });
  const prisma = fakePrisma({
    contact: {
      findMany: () => [
        {
          name: "Pablo Chávez", phone: "+51977060001", origin: "whatsapp", originDetail: null, createdAt: new Date(), lastMessageAt: new Date(),
          source: null, tags: [], deals: [], metaLeads: [],
          conversations: [conv("whatsapp", new Date(now - 15 * 3_600_000)), conv("instagram", new Date(now - 6 * 3_600_000))],
        },
      ],
    },
    metaPage: { findMany: () => [] },
    metaLead: { findMany: () => [] },
  });

  const out = JSON.parse(await toolsWith(prisma).run("find_contacts", { query: "Pablo" }, ADMIN));

  const [wa, ig] = out.contactos[0].conversaciones;
  assert.match(wa.ventana, /cerrada.*plantilla/);
  assert.match(ig.ventana, /todavía se le puede responder/);
  assert.equal(wa.ventana24hHasta, undefined);
});

// ── Mensajes para el cliente: nada de cifras inventadas ────────

const draft = (body: string) => "Te propongo esto:\n\n```mensaje\n" + body + "\n```\n\nBusca cerrar.";
const lastUserText = (req: LlmRequest) => {
  const last = req.messages[req.messages.length - 1]!;
  return typeof last.content === "string" ? last.content : JSON.stringify(last.content);
};
const catalog = { product: { findMany: () => [{ name: "Power BI", sku: null, description: null, price: 249, regularPrice: null, saleEndsAt: null, currency: "PEN", attributes: null, prices: [] }], count: () => 1 } };

test("las cifras de dinero de un texto se reconocen; las fechas, horas y cantidades no", () => {
  assert.deepEqual(moneyFigures("Cuesta S/ 500 al mes, o 49 USD. Con $1,200 te llevas todo; 149.90 soles la cuota."), ["500", "49", "1200", "149.9"]);
  assert.deepEqual(moneyFigures("Empezamos el lunes 7 a las 18:00, son 24 horas y 5 cupos. Llama al 987654321."), []);
  // Lo consultado puede escribir la misma cifra de otra forma.
  assert.deepEqual(ungroundedFigures(["Son $1,200 y S/ 49.00"], ['{"precio":"1200 USD","otro":49}']), []);
  assert.deepEqual(ungroundedFigures(["Son S/ 500"], ['{"precio":"249 PEN"}']), ["S/ 500"]);
  assert.deepEqual(draftsOf("hola\n```mensaje\nuno\n```\ntexto\n```\nno es mensaje\n```\n```mensaje\ndos\n```"), ["uno", "dos"]);
});

test("un mensaje con un precio que no salió de ninguna consulta no se entrega sin más: se manda a comprobarlo", async () => {
  const prisma = fakePrisma({ user: { findUnique: userRow }, ...catalog });
  const { llm, calls } = fakeLlm((_, n) => (n === 1 ? reply(draft("Hola Lucía, Power BI cuesta S/ 500 al mes.")) : n === 2 ? toolUse("t1", "products", { query: "power bi" }) : reply(draft("Hola Lucía, Power BI cuesta 249 PEN."))));
  const svc = serviceWith(prisma, llm);

  const out = await svc.ask({ messages: [{ role: "user", content: "¿Qué le respondo sobre el precio?" }] }, "u2");

  assert.equal(calls.length, 3);
  assert.match(lastUserText(calls[1]!), /S\/ 500/, "se le dice qué cifra no tiene respaldo");
  assert.match(lastUserText(calls[1]!), /products|search_knowledge/);
  assert.match(out.reply, /249 PEN/);
  assert.doesNotMatch(out.reply, /comprueba/i, "la cifra del catálogo no lleva aviso");
  assert.deepEqual(out.consulted, ["Productos: «power bi»"]);
});

test("si insiste en una cifra sin respaldo, la respuesta sale con el aviso de comprobarla", async () => {
  const prisma = fakePrisma({ user: { findUnique: userRow } });
  const { llm, calls } = fakeLlm(() => reply(draft("Hola Lucía, Power BI cuesta S/ 500 al mes.")));
  const svc = serviceWith(prisma, llm);

  const out = await svc.ask({ messages: [{ role: "user", content: "¿Qué le respondo?" }] }, "u2");

  assert.equal(calls.length, 2, "una sola vuelta de corrección, no un bucle");
  assert.match(out.reply, /```mensaje/);
  assert.match(out.reply, /comprueba[\s\S]*S\/ 500/i);
});

test("una cifra que dijo la propia persona o que viene de lo consultado no se cuestiona", async () => {
  const prisma = fakePrisma({ user: { findUnique: userRow }, ...catalog });
  const { llm, calls } = fakeLlm((_, n) => (n === 1 ? toolUse("t1", "products", {}) : reply(draft("Power BI cuesta 249 PEN; con el descuento que me dices, S/ 199."))));
  const svc = serviceWith(prisma, llm);

  const out = await svc.ask({ messages: [{ role: "user", content: "Dile el precio y que se lo dejo en 199 soles." }] }, "u2");

  assert.equal(calls.length, 2);
  assert.doesNotMatch(out.reply, /comprueba/i);
});

test("un mensaje para un chat que enlaza sin haberlo leído obliga a leerlo (su ventana puede estar cerrada)", async () => {
  const prisma = fakePrisma({ user: { findUnique: userRow } });
  const withLink = (body: string) => draft(body) + " Envíalo desde [su chat](/?c=conv-7).";
  const { llm, calls } = fakeLlm((_, n) => (n === 1 ? reply(withLink("Hola Pablo, te llamo mañana a las 10.")) : n === 2 ? toolUse("t1", "read_conversation", { conversationId: "conv-7" }) : reply("La ventana está cerrada: usa una plantilla.")));
  const svc = serviceWith(prisma, llm);

  await svc.ask({ messages: [{ role: "user", content: "Mándale un mensaje a Pablo Chávez: lo llamo mañana a las 10." }] }, "u2");

  assert.equal(calls.length, 3);
  assert.match(lastUserText(calls[1]!), /read_conversation/);
  assert.match(lastUserText(calls[1]!), /conv-7/);
});

test("con un chat abierto, proponer un mensaje sin haberlo leído en este turno obliga a leerlo", async () => {
  const prisma = fakePrisma({ user: { findUnique: userRow } });
  const { llm, calls } = fakeLlm((_, n) => (n === 1 ? reply(draft("Hola Lucía, ¿te ayudo con algo más?")) : n === 2 ? toolUse("t1", "read_conversation", { conversationId: "conv-9" }) : reply(draft("Hola Lucía, ¿seguimos con tu inscripción?"))));
  const svc = serviceWith(prisma, llm);

  const out = await svc.ask({ messages: [{ role: "user", content: "¿Qué le respondo a este cliente?" }], conversationId: "conv-9" }, "u2");

  assert.equal(calls.length, 3);
  assert.match(lastUserText(calls[1]!), /read_conversation[\s\S]*conv-9/);
  assert.match(out.reply, /seguimos con tu inscripción/);
  // Sin chat abierto (un mensaje genérico) no hay nada que leer: no se fuerza.
  const { llm: llm2, calls: calls2 } = fakeLlm(() => reply(draft("¡Hola! Gracias por escribirnos.")));
  await serviceWith(prisma, llm2).ask({ messages: [{ role: "user", content: "Escríbeme un saludo para clientes nuevos" }] }, "u2");
  assert.equal(calls2.length, 1);
});
