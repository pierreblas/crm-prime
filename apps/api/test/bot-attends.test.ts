/**
 * «Dónde contesta» un agente: números de WhatsApp (varios), Messenger e
 * Instagram de cada página, cuentas de TikTok y embudos. Cada sitio tiene un
 * solo agente; marcarlo en otro se lo quita al que lo tenía. Y el orden con el
 * que se decide quién contesta un chat: el agente del embudo de la oportunidad
 * abierta, luego el del canal, luego el principal. Sin base de datos: un doble
 * de Prisma.
 *
 *   npm run test:botattends --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createBotSchema, updateBotSchema } from "@crm/shared";
import { BotService } from "../src/modules/ai/bot.service";
import { WhatsappConnectionService } from "../src/modules/whatsapp/whatsapp-connection.service";

type Row = Record<string, any>;

function agent(id: string, extra: Row = {}): Row {
  return {
    id,
    orgId: "o1",
    name: id,
    model: "gpt-4.1-mini",
    effort: "medium",
    systemPrompt: `Eres ${id}.`,
    enabledTools: [],
    maxIterations: 6,
    escalationRules: {},
    monthlyTokenBudget: 0,
    isDefault: false,
    isActive: true,
    autopilotByDefault: false,
    replyDelaySec: 4,
    splitReplies: false,
    welcomeEnabled: false,
    welcomeMessage: null,
    businessHoursEnabled: false,
    businessHours: null,
    keywordTriggers: [],
    followUps: null,
    createdAt: new Date("2026-11-01T00:00:00Z"),
    ...extra,
  };
}
const number = (id: string, extra: Row = {}): Row => ({ id, orgId: "o1", label: null, displayPhoneNumber: `+51 900 000 00${id.slice(-1)}`, isActive: true, botId: null, pipelineId: null, sourceId: null, connectedAt: new Date("2026-11-01"), ...extra });
const page = (id: string, extra: Row = {}): Row => ({ id, orgId: "o1", name: `Página ${id}`, isActive: true, messengerEnabled: true, instagramEnabled: true, instagramUsername: null, messengerBotId: null, instagramBotId: null, ...extra });
const tiktok = (id: string, extra: Row = {}): Row => ({ id, orgId: "o1", username: id, displayName: id, isActive: true, botId: null, connectedAt: new Date("2026-11-01"), ...extra });
const pipeline = (id: string, extra: Row = {}): Row => ({ id, orgId: "o1", name: `Embudo ${id}`, order: 0, botId: null, ...extra });

interface Db {
  agents: Row[];
  numbers: Row[];
  pages: Row[];
  tiktoks: Row[];
  pipelines: Row[];
  /** Oportunidades abiertas: contactId → pipelineId. */
  deals: Row[];
}
const db = (over: Partial<Db> = {}): Db => ({ agents: [], numbers: [], pages: [], tiktoks: [], pipelines: [], deals: [], ...over });

/** Un `where` de Prisma, lo justo: igualdad, in / notIn / not y OR. */
function matches(r: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === "OR") return (v as Row[]).some((w) => matches(r, w));
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) return v.in.includes(r[k]);
      if ("notIn" in v) return !v.notIn.includes(r[k]);
      if ("not" in v) return r[k] !== v.not;
    }
    return r[k] === v;
  });
}

function fakePrisma(d: Db) {
  const botOf = (id: string | null) => (id ? (d.agents.find((a) => a.id === id) ?? null) : null);
  // Las relaciones del agente: qué tabla y con qué columna apuntan a él.
  const RELS: Record<string, [() => Row[], string]> = {
    channels: [() => d.numbers, "botId"],
    messengerPages: [() => d.pages, "messengerBotId"],
    instagramPages: [() => d.pages, "instagramBotId"],
    tiktokAccounts: [() => d.tiktoks, "botId"],
    pipelines: [() => d.pipelines, "botId"],
  };
  const withRels = (a: Row, include?: Row) => {
    const out: Row = { ...a };
    for (const [rel, spec] of Object.entries(include ?? {})) {
      const [rows, col] = RELS[rel]!;
      out[rel] = rows().filter((r) => r[col] === a.id && matches(r, (spec as Row).where)).map((r) => ({ id: r.id }));
    }
    return out;
  };
  // Una tabla de sitios: lo que BotService le pide.
  const table = (rows: () => Row[], bots: Record<string, string>) => ({
    findMany: async ({ where }: Row = {}) =>
      rows()
        .filter((r) => matches(r, where))
        .map((r) => ({ ...r, ...Object.fromEntries(Object.entries(bots).map(([rel, col]) => [rel, botOf(r[col])])) })),
    findUnique: async ({ where }: Row) => {
      const r = rows().find((x) => x.id === where.id);
      return r ? { ...r, ...Object.fromEntries(Object.entries(bots).map(([rel, col]) => [rel, botOf(r[col])])) } : null;
    },
    count: async ({ where }: Row = {}) => rows().filter((r) => matches(r, where)).length,
    update: async ({ where, data }: Row) => {
      const r = rows().find((x) => x.id === where.id);
      if (!r) throw new Error("no existe");
      Object.assign(r, data);
      return r;
    },
    updateMany: async ({ where, data }: Row) => {
      const hit = rows().filter((r) => matches(r, where));
      for (const r of hit) Object.assign(r, data);
      return { count: hit.length };
    },
  });
  return {
    agentConfig: {
      findUnique: async ({ where, include }: Row) => {
        const a = d.agents.find((r) => r.id === where.id);
        return a ? withRels(a, include) : null;
      },
      findFirst: async ({ where }: Row = {}) => d.agents.find((r) => matches(r, where)) ?? null,
      findMany: async ({ include }: Row = {}) => d.agents.map((a) => withRels(a, include)),
      create: async ({ data }: Row) => {
        const a = agent(`a${d.agents.length + 1}`, data);
        d.agents.push(a);
        return a;
      },
      update: async ({ where, data }: Row) => {
        const a = d.agents.find((x) => x.id === where.id);
        if (!a) throw new Error("no existe");
        Object.assign(a, data);
        return a;
      },
      updateMany: async ({ where, data }: Row) => {
        const hit = d.agents.filter((r) => matches(r, where));
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      },
    },
    whatsappConnection: table(() => d.numbers, { bot: "botId" }),
    metaPage: table(() => d.pages, { messengerBot: "messengerBotId", instagramBot: "instagramBotId" }),
    tikTokAccount: table(() => d.tiktoks, { bot: "botId" }),
    pipeline: table(() => d.pipelines, { bot: "botId" }),
    source: { findUnique: async () => null },
    deal: {
      findFirst: async ({ where }: Row) => {
        const deal = d.deals.find((x) => x.contactId === where.contactId);
        if (!deal) return null;
        const p = d.pipelines.find((x) => x.id === deal.pipelineId);
        return { stage: { pipeline: { bot: botOf(p?.botId ?? null) } } };
      },
    },
    aiRun: { groupBy: async () => [] },
    // En orden, como Prisma con una lista de operaciones.
    $transaction: async (ops: Promise<unknown>[]) => {
      const out = [];
      for (const op of ops) out.push(await op);
      return out;
    },
  };
}

const service = (d: Db) => new BotService(fakePrisma(d) as any, { orgId: () => "o1" } as any, { loadContext: async () => ({}) } as any);
const bots = (rows: Row[], col = "botId") => Object.fromEntries(rows.map((r) => [r.id, r[col]]));

// ── Varios números ────────────────────────────────────────────

test("un agente puede atender varios números de WhatsApp", async () => {
  const d = db({ agents: [agent("lia")], numbers: [number("n1"), number("n2"), number("n3")] });
  const bot = await service(d).update("lia", updateBotSchema.parse({ attends: { whatsapp: ["n1", "n2"] } }));
  assert.deepEqual(bots(d.numbers), { n1: "lia", n2: "lia", n3: null });
  assert.deepEqual(bot.attends.whatsapp.sort(), ["n1", "n2"]);
});

test("marcar un número que tenía otro agente se lo quita: un número, un solo agente", async () => {
  const d = db({ agents: [agent("max"), agent("lia")], numbers: [number("n1", { botId: "max" }), number("n2", { botId: "max" })] });
  const svc = service(d);
  await svc.update("lia", updateBotSchema.parse({ attends: { whatsapp: ["n1"] } }));
  assert.deepEqual(bots(d.numbers), { n1: "lia", n2: "max" });
  assert.deepEqual((await svc.getById("max")).attends.whatsapp, ["n2"], "al otro le queda el que no se tocó");
});

test("lo que ya no viene marcado se suelta, y un tipo que no llega no se toca", async () => {
  const d = db({
    agents: [agent("lia")],
    numbers: [number("n1", { botId: "lia" }), number("n2", { botId: "lia" })],
    pages: [page("p1", { instagramBotId: "lia" })],
    pipelines: [pipeline("e1", { botId: "lia" })],
  });
  const bot = await service(d).update("lia", updateBotSchema.parse({ attends: { whatsapp: ["n2"] } }));
  assert.deepEqual(bots(d.numbers), { n1: null, n2: "lia" });
  assert.equal(d.pages[0]!.instagramBotId, "lia", "Instagram no venía: se queda");
  assert.equal(d.pipelines[0]!.botId, "lia", "el embudo no venía: se queda");
  assert.deepEqual(bot.attends, { whatsapp: ["n2"], messenger: [], instagram: ["p1"], tiktok: [], pipelines: ["e1"] });
});

test("una lista vacía suelta todo lo de ese tipo", async () => {
  const d = db({ agents: [agent("lia")], numbers: [number("n1", { botId: "lia" }), number("n2", { botId: "lia" })] });
  await service(d).update("lia", updateBotSchema.parse({ attends: { whatsapp: [] } }));
  assert.deepEqual(bots(d.numbers), { n1: null, n2: null });
});

test("guardar sin «Dónde contesta» no cambia dónde contesta", async () => {
  const d = db({ agents: [agent("lia")], numbers: [number("n1", { botId: "lia" })], tiktoks: [tiktok("t1", { botId: "lia" })] });
  await service(d).update("lia", updateBotSchema.parse({ name: "Lia" }));
  assert.equal(d.numbers[0]!.botId, "lia");
  assert.equal(d.tiktoks[0]!.botId, "lia");
  assert.equal(d.agents[0]!.name, "Lia");
});

// ── Los demás canales ─────────────────────────────────────────

test("Messenger e Instagram de la misma página se eligen por separado", async () => {
  const d = db({ agents: [agent("max"), agent("lia")], pages: [page("p1", { messengerBotId: "max", instagramBotId: "max" })] });
  const bot = await service(d).update("lia", updateBotSchema.parse({ attends: { instagram: ["p1"] } }));
  assert.equal(d.pages[0]!.instagramBotId, "lia");
  assert.equal(d.pages[0]!.messengerBotId, "max", "Messenger sigue con el otro agente");
  assert.deepEqual([bot.attends.instagram, bot.attends.messenger], [["p1"], []]);
});

test("TikTok y embudos: se asignan y se sueltan igual", async () => {
  const d = db({
    agents: [agent("max"), agent("lia")],
    tiktoks: [tiktok("t1", { botId: "max" }), tiktok("t2")],
    pipelines: [pipeline("e1"), pipeline("e2", { botId: "lia" })],
  });
  const bot = await service(d).update("lia", updateBotSchema.parse({ attends: { tiktok: ["t1", "t2"], pipelines: ["e1"] } }));
  assert.deepEqual(bots(d.tiktoks), { t1: "lia", t2: "lia" });
  assert.deepEqual(bots(d.pipelines), { e1: "lia", e2: null });
  assert.deepEqual([bot.attends.tiktok.sort(), bot.attends.pipelines], [["t1", "t2"], ["e1"]]);
});

test("crear un agente ya con sus sitios", async () => {
  const d = db({ agents: [agent("max")], numbers: [number("n1", { botId: "max" })], pages: [page("p1")] });
  const bot = await service(d).create(createBotSchema.parse({ name: "Lia", systemPrompt: "Eres Lia.", attends: { whatsapp: ["n1"], messenger: ["p1"] } }));
  assert.equal(d.numbers[0]!.botId, bot.id);
  assert.equal(d.pages[0]!.messengerBotId, bot.id);
  assert.deepEqual(bot.attends, { whatsapp: ["n1"], messenger: ["p1"], instagram: [], tiktok: [], pipelines: [] });
});

// ── Lo que no está en uso y lo que no existe ──────────────────

test("un número desconectado conserva su agente y no se puede elegir", async () => {
  const d = db({ agents: [agent("lia")], numbers: [number("n1", { botId: "lia" }), number("n9", { botId: "lia", isActive: false })] });
  const svc = service(d);
  const bot = await svc.update("lia", updateBotSchema.parse({ attends: { whatsapp: [] } }));
  assert.deepEqual(bots(d.numbers), { n1: null, n9: "lia" }, "el desconectado no se toca: vuelve con su agente");
  assert.deepEqual(bot.attends.whatsapp, [], "y no cuenta como sitio donde contesta");
  await assert.rejects(svc.update("lia", updateBotSchema.parse({ attends: { whatsapp: ["n9"] } })), (e: any) => e.status === 400 && /ya no existe o está desconectado/.test(e.message));
});

test("una página con el canal apagado no se puede elegir para ese canal", async () => {
  const d = db({ agents: [agent("lia")], pages: [page("p1", { instagramEnabled: false })] });
  const svc = service(d);
  await assert.rejects(svc.update("lia", updateBotSchema.parse({ attends: { instagram: ["p1"] } })), (e: any) => e.status === 400);
  await svc.update("lia", updateBotSchema.parse({ attends: { messenger: ["p1"] } }));
  assert.equal(d.pages[0]!.messengerBotId, "lia");
  assert.equal(d.pages[0]!.instagramBotId, null);
});

test("un sitio que no existe se rechaza antes de guardar nada", async () => {
  const d = db({ agents: [agent("lia")], numbers: [number("n1")] });
  const svc = service(d);
  await assert.rejects(svc.update("lia", updateBotSchema.parse({ name: "Otro nombre", attends: { whatsapp: ["n1", "fantasma"] } })), (e: any) => e.status === 400);
  assert.equal(d.numbers[0]!.botId, null);
  assert.equal(d.agents[0]!.name, "lia", "tampoco se guardó el resto");
  await assert.rejects(svc.create(createBotSchema.parse({ name: "Nuevo", systemPrompt: "x", attends: { pipelines: ["fantasma"] } })), (e: any) => e.status === 400);
  assert.equal(d.agents.length, 1, "no se creó el agente");
});

test("los repetidos no estorban", async () => {
  const d = db({ agents: [agent("lia")], numbers: [number("n1")] });
  const bot = await service(d).update("lia", updateBotSchema.parse({ attends: { whatsapp: ["n1", "n1"] } }));
  assert.deepEqual(bot.attends.whatsapp, ["n1"]);
});

// ── El catálogo de sitios ─────────────────────────────────────

test("la lista trae los sitios en uso, con el agente que tienen hoy", async () => {
  const d = db({
    agents: [agent("max", { name: "Max" }), agent("lia", { name: "Lia" })],
    numbers: [number("n1", { label: "Ventas", botId: "lia" }), number("n2"), number("n9", { isActive: false })],
    pages: [page("p1", { name: "Driony", instagramUsername: "driony", messengerBotId: "max" }), page("p2", { name: "Otra", messengerEnabled: false, instagramEnabled: false }), page("p3", { name: "Solo Messenger", instagramEnabled: false })],
    tiktoks: [tiktok("t1", { username: "driony" }), tiktok("t9", { isActive: false })],
    pipelines: [pipeline("e1", { name: "Ventas", botId: "lia" })],
  });
  const svc = service(d);
  const targets = await svc.targets();
  assert.deepEqual(targets.whatsapp.map((t) => [t.id, t.name, t.bot?.name ?? null]), [
    ["n1", "Ventas · +51 900 000 001", "Lia"],
    ["n2", "+51 900 000 002", null],
  ]);
  assert.deepEqual(targets.messenger.map((t) => [t.id, t.name, t.bot?.name ?? null]), [["p1", "Driony", "Max"], ["p3", "Solo Messenger", null]]);
  assert.deepEqual(targets.instagram.map((t) => [t.id, t.name]), [["p1", "@driony"]]);
  assert.deepEqual(targets.tiktok.map((t) => [t.id, t.name]), [["t1", "@driony"]]);
  assert.deepEqual(targets.pipelines.map((t) => [t.id, t.name, t.bot?.name]), [["e1", "Ventas", "Lia"]]);
  assert.deepEqual((await svc.getById("lia")).attends, { whatsapp: ["n1"], messenger: [], instagram: [], tiktok: [], pipelines: ["e1"] });
});

// ── Quién contesta un chat ────────────────────────────────────

const world = () =>
  db({
    agents: [agent("principal", { isDefault: true }), agent("numero"), agent("embudo"), agent("insta"), agent("tik")],
    numbers: [number("n1", { botId: "numero" }), number("n2")],
    pages: [page("p1", { instagramBotId: "insta" })],
    tiktoks: [tiktok("t1", { botId: "tik" }), tiktok("t2")],
    pipelines: [pipeline("e1", { botId: "embudo" }), pipeline("e2")],
    deals: [{ contactId: "con-oportunidad", pipelineId: "e1" }, { contactId: "en-embudo-sin-agente", pipelineId: "e2" }],
  });
const who = async (d: Db, convo: Row) => (await service(d).resolveForConversation({ channelId: null, contactId: "nadie", ...convo } as any))?.id ?? null;

test("1) manda el agente del embudo donde está la oportunidad abierta, escriba por donde escriba", async () => {
  const d = world();
  assert.equal(await who(d, { contactId: "con-oportunidad", channelId: "n1", channelKind: "whatsapp" }), "embudo");
  assert.equal(await who(d, { contactId: "con-oportunidad", channelKind: "instagram", metaPageId: "p1" }), "embudo");
  assert.equal(await who(d, { contactId: "con-oportunidad", channelKind: "tiktok", tiktokAccountId: "t1" }), "embudo");
});

test("2) si el embudo no tiene agente, el del canal por el que escribe", async () => {
  const d = world();
  assert.equal(await who(d, { contactId: "en-embudo-sin-agente", channelId: "n1", channelKind: "whatsapp" }), "numero");
  assert.equal(await who(d, { channelId: "n1", channelKind: "whatsapp" }), "numero");
  assert.equal(await who(d, { channelKind: "instagram", metaPageId: "p1" }), "insta");
  assert.equal(await who(d, { channelKind: "tiktok", tiktokAccountId: "t1" }), "tik");
});

test("3) si el canal no tiene agente, el principal", async () => {
  const d = world();
  assert.equal(await who(d, { channelId: "n2", channelKind: "whatsapp" }), "principal");
  assert.equal(await who(d, { channelKind: "messenger", metaPageId: "p1" }), "principal", "Messenger de la página no tiene agente; Instagram sí");
  assert.equal(await who(d, { channelKind: "tiktok", tiktokAccountId: "t2" }), "principal");
  assert.equal(await who(d, { channelId: null, channelKind: "whatsapp" }), "principal");
});

test("un agente pausado no contesta: se pasa a la regla siguiente", async () => {
  const d = world();
  d.agents.find((a) => a.id === "embudo")!.isActive = false;
  assert.equal(await who(d, { contactId: "con-oportunidad", channelId: "n1", channelKind: "whatsapp" }), "numero", "embudo pausado → el del número");
  d.agents.find((a) => a.id === "numero")!.isActive = false;
  assert.equal(await who(d, { contactId: "con-oportunidad", channelId: "n1", channelKind: "whatsapp" }), "principal", "número pausado → el principal");
  d.agents.find((a) => a.id === "principal")!.isActive = false;
  assert.equal(await who(d, { contactId: "con-oportunidad", channelId: "n1", channelKind: "whatsapp" }), null, "sin principal activo no contesta nadie");
});

test("el mismo agente en dos números contesta en los dos", async () => {
  const d = world();
  await service(d).update("numero", updateBotSchema.parse({ attends: { whatsapp: ["n1", "n2"] } }));
  assert.equal(await who(d, { channelId: "n1", channelKind: "whatsapp" }), "numero");
  assert.equal(await who(d, { channelId: "n2", channelKind: "whatsapp" }), "numero");
});

// ── Desde la ficha del número (Ajustes › Canales) ─────────────

test("elegir en un número un agente que ya atiende otro no se lo quita al primero", async () => {
  const d = db({ agents: [agent("lia"), agent("max")], numbers: [number("n1", { botId: "lia" }), number("n2", { botId: "max" })] });
  const svc = new WhatsappConnectionService({} as any, fakePrisma(d) as any, { orgId: () => "o1" } as any, {} as any);
  const list = await svc.updateChannel("n2", { botId: "lia" } as any);
  assert.deepEqual(bots(d.numbers), { n1: "lia", n2: "lia" });
  assert.deepEqual(list.map((c) => [c.id, c.bot?.id]), [["n1", "lia"], ["n2", "lia"]]);
  await svc.updateChannel("n1", { botId: null } as any);
  assert.deepEqual(bots(d.numbers), { n1: null, n2: "lia" }, "«el principal» en un número solo suelta ese número");
  await assert.rejects(svc.updateChannel("n1", { botId: "fantasma" } as any), (e: any) => e.status === 400);
});
