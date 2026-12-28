/**
 * Conversiones de anuncios: qué se manda a Meta y con qué identificador. Los
 * chats de un anuncio de clic a WhatsApp van con su click id (Conversions API
 * for Business Messaging); los leads de formulario, con el id del lead
 * (integración de CRM). Base de datos y Graph API simuladas.
 *
 *   npm run test:conversions --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
// El token del conjunto de datos se guarda cifrado: la clave sale del entorno.
process.env.APP_ENCRYPTION_KEY ??= "clave-de-prueba";
import { ConversionsService } from "../src/modules/conversions/conversions.service";
import { decryptSecret, encryptSecret } from "../src/common/utils/secret-box";

type Ref = Record<string, unknown> | null;
type Row = Record<string, unknown>;
/** Página de Facebook con (o sin) su conjunto de datos de Meta. */
type FormPage = { id: string; pageId: string; name: string; capiEnabled: boolean; capiDatasetId: string | null; capiTokenEnc: string | null };

/** Un id de lead de Meta de 17 cifras: no cabe en un Number de JavaScript sin redondearse. */
const LEAD_ID = "12345678901234567";
const pageOn = (): FormPage => ({ id: "mp1", pageId: "p1", name: "Mi página", capiEnabled: true, capiDatasetId: "777000111", capiTokenEnc: encryptSecret("token-del-conjunto-de-datos") });

/** Una oportunidad de la base simulada. Sin fechas es «la primera del contacto, abierta». */
type DealRow = { value: number | null; currency: string; stageId?: string; createdAt?: Date; closedAt?: Date | null; discardedAt?: Date | null };
type Click = { referral: Ref; channelId: string | null; at?: Date };

/** ¿Cumple la fila este `where` de Prisma? Solo las formas que usa el servicio. */
function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : (a ?? null) === (b ?? null));
  return Object.entries(where ?? {}).every(([k, want]) => {
    const got = row[k];
    if (want === null || typeof want !== "object" || want instanceof Date) return same(got, want);
    const w = want as { not?: unknown; in?: unknown[]; notIn?: unknown[]; lt?: Date | number; gt?: Date | number; gte?: Date | number };
    if ("not" in w && same(got, w.not)) return false;
    if (w.in && !w.in.some((x) => same(got, x))) return false;
    if (w.notIn && w.notIn.some((x) => same(got, x))) return false;
    if (w.lt !== undefined && !((got as Date | number) < w.lt)) return false;
    if (w.gt !== undefined && !((got as Date | number) > w.gt)) return false;
    if (w.gte !== undefined && !((got as Date | number) >= w.gte)) return false;
    return true;
  });
}

function setup(opts: {
  messages?: Click[];
  conversations?: Click[];
  /** Los eventos de cualquier etapa que no esté en `stages`. */
  events?: { eventName: string; withValue?: boolean }[];
  /** Eventos por etapa, para las pruebas que mueven la oportunidad. */
  stages?: Record<string, { eventName: string; withValue?: boolean }[]>;
  /** La oportunidad «d1». */
  deal?: DealRow;
  /** Más oportunidades del mismo contacto, por id. */
  deals?: Record<string, DealRow>;
  /** El lead de formulario: llegó a «d1» si no se dice otra; `dealId: null` = su página no abre oportunidades. */
  lead?: { leadgenId: string; pageId: string; dealId?: string | null; at?: Date } | null;
  /** La página de ese lead. */
  page?: FormPage | null;
  /** El número de WhatsApp que recibió el clic. */
  connection?: Partial<{ capiEnabled: boolean; capiDatasetId: string | null }>;
}) {
  const saved: Row[] = [];
  // Todas las filas de conversion_events: una por oportunidad, evento y vía (único en la base), más
  // el «Lead» de cada lead de formulario recién llegado, que va sin oportunidad.
  const all: Row[] = [];
  const deal: DealRow = opts.deal ?? { value: 0, currency: "USD" };
  const deals: Record<string, DealRow> = { d1: deal, ...opts.deals };
  const page = opts.page ?? null;
  const connection = { ...opts.connection };
  let seq = 0;
  // La vía por defecto es WhatsApp, como la columna: las filas de antes no la llevan.
  const keyOf = (k: { dealId?: unknown; eventName?: unknown; channel?: unknown }) =>
    `${k.dealId && k.dealId !== "d1" ? `${String(k.dealId)}/` : ""}${(k.channel ?? "whatsapp") === "whatsapp" ? String(k.eventName) : `${String(k.channel)}:${String(k.eventName)}`}`;
  const byKey = (k: { dealId?: unknown; eventName?: unknown; channel?: unknown }) => all.find((r) => r.dealId != null && keyOf(r) === keyOf(k));
  const write = (row: Row, data: Row): Row => {
    for (const [k, v] of Object.entries(data)) {
      const inc = v && typeof v === "object" && !(v instanceof Date) ? (v as { increment?: number }).increment : undefined;
      row[k] = inc !== undefined ? Number(row[k] ?? 0) + inc : v;
    }
    row.updatedAt = new Date();
    return row;
  };
  const insert = (data: Row): Row => {
    if (data.dealId != null && byKey({ channel: "whatsapp", ...data })) throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    const now = new Date();
    const row: Row = { id: `ce${++seq}`, channel: "whatsapp", attempts: 0, createdAt: now, updatedAt: now, ...data };
    all.push(row);
    saved.push(row);
    return row;
  };
  const clicks = (list: Click[] | undefined, where: { createdAt?: { gt?: Date } } | undefined) =>
    (list ?? []).filter((m) => !where?.createdAt?.gt || (m.at ?? new Date()) > where.createdAt.gt);
  const prisma = {
    pipelineStage: {
      findUnique: async ({ where }: { where: { id: string } }) => ({ conversionEvents: opts.stages?.[where.id] ?? opts.events ?? [{ eventName: "LeadSubmitted" }] }),
    },
    message: {
      findMany: async ({ where }: { where?: { createdAt?: { gt?: Date } } } = {}) =>
        clicks(opts.messages, where).map((m) => ({ referral: m.referral, conversation: { channelId: m.channelId } })),
    },
    conversation: { findMany: async ({ where }: { where?: { createdAt?: { gt?: Date } } } = {}) => clicks(opts.conversations, where) },
    whatsappConnection: {
      findUnique: async () => ({ id: "c1", capiEnabled: true, capiDatasetId: "ds1", wabaId: "waba1", accessToken: "tok", ...connection }),
      findMany: async () => [],
    },
    metaLead: {
      findFirst: async ({ where }: { where?: { dealId?: string | null; createdAt?: { gt?: Date } } } = {}) => {
        const lead = opts.lead;
        if (!lead) return null;
        const dealId = lead.dealId === undefined ? "d1" : lead.dealId;
        if (where && "dealId" in where && where.dealId !== dealId) return null;
        if (where?.createdAt?.gt && !((lead.at ?? new Date()) > where.createdAt.gt)) return null;
        return lead;
      },
    },
    metaPage: {
      findUnique: async ({ where }: { where: { id?: string; pageId?: string } }) =>
        page && (where.id ? where.id === page.id : where.pageId === page.pageId) ? page : null,
      findMany: async () => (page ? [page] : []),
      update: async ({ data }: { data: Partial<FormPage> }) => Object.assign(page!, data),
    },
    conversionEvent: {
      findUnique: async ({ where }: { where: { id?: string; dealId_eventName_channel?: { dealId: string; eventName: string; channel: string } } }) =>
        (where.id ? all.find((r) => r.id === where.id) : byKey(where.dealId_eventName_channel!)) ?? null,
      findFirst: async ({ where }: { where?: Record<string, unknown> } = {}) => all.find((r) => matches(r, where)) ?? null,
      findMany: async ({ where }: { where?: Record<string, unknown> } = {}) => all.filter((r) => matches(r, where)),
      count: async ({ where }: { where?: Record<string, unknown> } = {}) => all.filter((r) => matches(r, where)).length,
      upsert: async (args: { where: { dealId_eventName_channel: { dealId: string; eventName: string; channel: string } }; create: Row; update: Row }) => {
        const found = byKey(args.where.dealId_eventName_channel);
        if (!found) return insert(args.create);
        saved.push(found);
        return write(found, args.update);
      },
      create: async ({ data }: { data: Row }) => insert(data),
      update: async ({ where, data }: { where: { id: string }; data: Row }) => write(all.find((r) => r.id === where.id)!, data),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
        const hit = all.filter((r) => matches(r, where));
        for (const r of hit) write(r, data);
        return { count: hit.length };
      },
      deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
        const gone = all.filter((r) => matches(r, where));
        for (const r of gone) all.splice(all.indexOf(r), 1);
        return { count: gone.length };
      },
    },
    deal: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const d = deals[where.id];
        return d ? { stageId: "st1", createdAt: new Date(0), closedAt: null, discardedAt: null, ...d } : null;
      },
      findMany: async ({ where }: { where: { id?: { not?: string }; createdAt?: { lt?: Date } } }) =>
        Object.entries(deals)
          .filter(([id, d]) => id !== where.id?.not && (!where.createdAt?.lt || (d.createdAt ?? new Date(0)) < where.createdAt.lt))
          .map(([, d]) => ({ closedAt: null, discardedAt: null, ...d })),
    },
  };
  const svc = new ConversionsService(prisma as never, { orgId: () => "o1" } as never);
  return {
    svc,
    saved,
    /** La fila de un evento: «Purchase» o «form:Purchase» en d1, «d2/Purchase» en otra oportunidad. */
    rows: { get: (key: string) => all.find((r) => r.dealId != null && keyOf(r) === key) },
    /** Los «Lead» de llegada, sin oportunidad. */
    get leadRows() {
      return all.filter((r) => r.dealId == null);
    },
    all,
    deal,
    deals,
    page,
    connection,
  };
}

type Call = { url: string; auth: string | null; raw: string; json: { data: Array<Record<string, any>> } };

/** Lo que salió hacia Meta, con la dirección, el token y el cuerpo tal cual. `respond` decide qué contesta Meta. */
async function requests(run: () => Promise<unknown>, respond: () => Response = () => new Response(JSON.stringify({ events_received: 1 }), { status: 200 }), delayMs = 0): Promise<Call[]> {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { body: string; headers: Record<string, string> }) => {
    calls.push({ url: String(url), auth: init.headers?.Authorization ?? null, raw: init.body, json: JSON.parse(init.body) });
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs)); // la red tarda
    return respond();
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
  return calls;
}

async function sent(run: () => Promise<void>): Promise<unknown[]> {
  const bodies: unknown[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ events_received: 1 }), { status: 200 });
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
  return bodies;
}

const report = (svc: ConversionsService) =>
  (svc as unknown as { report: (d: string, c: string, s: string) => Promise<void> }).report("d1", "ct1", "st1");

test("el click id guardado en camelCase (como lo guarda la bandeja) llega a Meta", async () => {
  const { svc, saved } = setup({ conversations: [{ referral: { sourceId: "111", ctwaClid: "clid-111" }, channelId: "c1" }] });
  const bodies = await sent(() => report(svc));
  assert.equal(bodies.length, 1, "antes se buscaba ctwa_clid y no se enviaba nada");
  const ev = (bodies[0] as { data: { user_data: { ctwa_clid: string; whatsapp_business_account_id: string }; action_source: string }[] }).data[0]!;
  assert.equal(ev.user_data.ctwa_clid, "clid-111");
  assert.equal(ev.user_data.whatsapp_business_account_id, "waba1");
  assert.equal(ev.action_source, "business_messaging");
  assert.equal(saved[0]?.status, "sent");
});

test("cuenta el último clic con click id; un anuncio de Estados (sin ctwa_clid) se salta", async () => {
  const { svc } = setup({
    messages: [
      { referral: { sourceId: "333" }, channelId: "c1" }, // Estados de WhatsApp: sin ctwa_clid
      { referral: { sourceId: "222", ctwaClid: "clid-222" }, channelId: "c1" },
    ],
    conversations: [{ referral: { sourceId: "111", ctwaClid: "clid-111" }, channelId: "c1" }],
  });
  const bodies = await sent(() => report(svc));
  const ev = (bodies[0] as { data: { user_data: { ctwa_clid: string } }[] }).data[0]!;
  assert.equal(ev.user_data.ctwa_clid, "clid-222");
});

test("sin ningún clic de anuncio no se envía nada", async () => {
  const { svc, saved } = setup({ conversations: [{ referral: { sourceId: "333" }, channelId: "c1" }] });
  const bodies = await sent(() => report(svc));
  assert.equal(bodies.length, 0);
  assert.equal(saved.length, 0);
});

test("también acepta un referral guardado con la forma de Meta (snake_case)", async () => {
  const { svc } = setup({ conversations: [{ referral: { source_id: "111", ctwa_clid: "clid-snake" }, channelId: "c1" }] });
  const bodies = await sent(() => report(svc));
  const ev = (bodies[0] as { data: { user_data: { ctwa_clid: string } }[] }).data[0]!;
  assert.equal(ev.user_data.ctwa_clid, "clid-snake");
});

test("una compra sin valor no sale con 0: queda esperando", async () => {
  const t = setup({
    conversations: [{ referral: { sourceId: "111", ctwaClid: "clid-111" }, channelId: "c1" }],
    events: [{ eventName: "Purchase", withValue: true }],
    deal: { value: null, currency: "PEN" },
  });
  const bodies = await sent(() => report(t.svc));
  assert.equal(bodies.length, 0, "Meta no recibe una compra de 0");
  assert.equal(t.rows.get("Purchase")?.status, "waiting");
});

test("al ponerle valor a la oportunidad, la compra que esperaba sale con él", async () => {
  const t = setup({
    conversations: [{ referral: { sourceId: "111", ctwaClid: "clid-111" }, channelId: "c1" }],
    events: [{ eventName: "Purchase", withValue: true }],
    deal: { value: null, currency: "PEN" },
  });
  await sent(() => report(t.svc));
  t.deal.value = 350;
  const bodies = await sent(() => t.svc.onValue({ orgId: "o1", dealId: "d1" }));
  assert.equal(bodies.length, 1);
  const ev = (bodies[0] as { data: { event_name: string; custom_data: { value: number; currency: string } }[] }).data[0]!;
  assert.equal(ev.event_name, "Purchase");
  assert.deepEqual(ev.custom_data, { currency: "PEN", value: 350 });
  assert.equal(t.rows.get("Purchase")?.status, "sent");
  // Y no se repite si vuelve a cambiar el valor.
  assert.equal((await sent(() => t.svc.onValue({ orgId: "o1", dealId: "d1" }))).length, 0);
});

test("un lead interesado no espera valor", async () => {
  const t = setup({
    conversations: [{ referral: { sourceId: "111", ctwaClid: "clid-111" }, channelId: "c1" }],
    events: [{ eventName: "LeadSubmitted" }],
    deal: { value: null, currency: "PEN" },
  });
  const bodies = await sent(() => report(t.svc));
  assert.equal(bodies.length, 1);
  assert.equal(t.rows.get("LeadSubmitted")?.status, "sent");
});

// ── Leads de formularios de Meta (Conversions API, integración de CRM) ──

test("la etapa de un lead de formulario sale a su conjunto de datos con el formato de CRM y el id del lead exacto", async () => {
  const t = setup({ lead: { leadgenId: LEAD_ID, pageId: "p1" }, page: pageOn(), events: [{ eventName: "QualifiedLead" }] });
  const before = Math.floor(Date.now() / 1000);
  const calls = await requests(() => report(t.svc));
  assert.equal(calls.length, 1, "no vino de un anuncio de WhatsApp: solo sale por el formulario");
  const call = calls[0]!;
  assert.match(call.url, /\/777000111\/events$/, "al conjunto de datos de la página");
  assert.equal(call.auth, "Bearer token-del-conjunto-de-datos", "con su token, descifrado");
  assert.ok(call.raw.includes(`"lead_id":${LEAD_ID}`), "el id del lead va como número entero, sin comillas ni redondeo");
  const ev = call.json.data[0]!;
  assert.equal(ev.event_name, "QualifiedLead");
  assert.equal(ev.action_source, "system_generated");
  assert.deepEqual(ev.custom_data, { event_source: "crm", lead_event_source: "Driony" });
  assert.equal(ev.event_id, "d1:QualifiedLead", "para que Meta no lo cuente dos veces si se reintenta");
  assert.ok(ev.event_time >= before && ev.event_time <= before + 5, "la hora del cambio de etapa, en segundos");
  const row = t.rows.get("form:QualifiedLead")!;
  assert.equal(row.status, "sent");
  assert.equal(row.channel, "form");
  assert.equal(row.leadgenId, LEAD_ID);
  assert.equal(row.metaPageId, "mp1");
  // Una vez por oportunidad y evento.
  assert.equal((await requests(() => report(t.svc))).length, 0);
});

test("al llegar un lead de formulario sale «Lead», una sola vez por lead", async () => {
  const t = setup({ page: pageOn() });
  const arrived = { orgId: "o1", contactId: "ct1", leadgenId: LEAD_ID, pageId: "p1" };
  const calls = await requests(() => t.svc.onLead(arrived));
  assert.equal(calls.length, 1);
  const ev = calls[0]!.json.data[0]!;
  assert.equal(ev.event_name, "Lead");
  assert.equal(ev.event_id, `lead:${LEAD_ID}`);
  assert.ok(calls[0]!.raw.includes(`"lead_id":${LEAD_ID}`));
  assert.equal(t.leadRows.length, 1);
  assert.equal(t.leadRows[0]!.dealId, null, "todavía no es de ninguna oportunidad");
  assert.equal(t.leadRows[0]!.status, "sent");
  assert.equal(t.leadRows[0]!.contactId, "ct1");
  assert.equal((await requests(() => t.svc.onLead(arrived))).length, 0, "si el aviso se repite, no sale otra vez");
});

test("sin conjunto de datos conectado, con las conversiones apagadas o con un id que no es de Meta no sale nada", async () => {
  const off = setup({ lead: { leadgenId: LEAD_ID, pageId: "p1" }, page: { ...pageOn(), capiEnabled: false } });
  assert.equal((await requests(() => report(off.svc))).length, 0);
  assert.equal((await requests(() => off.svc.onLead({ orgId: "o1", contactId: "ct1", leadgenId: LEAD_ID, pageId: "p1" }))).length, 0);
  assert.equal(off.saved.length, 0);

  const noToken = setup({ lead: { leadgenId: LEAD_ID, pageId: "p1" }, page: { ...pageOn(), capiTokenEnc: null } });
  assert.equal((await requests(() => report(noToken.svc))).length, 0);

  const noLead = setup({ lead: null, page: pageOn() });
  assert.equal((await requests(() => report(noLead.svc))).length, 0, "el contacto no llenó ningún formulario");

  const notMeta = setup({ lead: { leadgenId: "lg-importado", pageId: "p1" }, page: pageOn() });
  assert.equal((await requests(() => report(notMeta.svc))).length, 0, "Meta rechazaría un id que no es suyo");
});

test("la compra de un lead de formulario no espera el valor; si la oportunidad lo tiene, lo lleva", async () => {
  const bare = setup({ lead: { leadgenId: LEAD_ID, pageId: "p1" }, page: pageOn(), events: [{ eventName: "Purchase", withValue: true }], deal: { value: null, currency: "PEN" } });
  const calls = await requests(() => report(bare.svc));
  assert.equal(calls.length, 1, "es la etapa que Meta necesita: no se queda esperando");
  assert.deepEqual(calls[0]!.json.data[0]!.custom_data, { event_source: "crm", lead_event_source: "Driony" });
  assert.equal(bare.rows.get("form:Purchase")?.status, "sent");

  const valued = setup({ lead: { leadgenId: LEAD_ID, pageId: "p1" }, page: pageOn(), events: [{ eventName: "Purchase", withValue: true }], deal: { value: 350, currency: "PEN" } });
  const withValue = await requests(() => report(valued.svc));
  assert.deepEqual(withValue[0]!.json.data[0]!.custom_data, { event_source: "crm", lead_event_source: "Driony", value: 350, currency: "PEN" });
  assert.equal(valued.rows.get("form:Purchase")?.value, 350);
});

test("quien vino por un anuncio de WhatsApp y además llenó un formulario cuenta en los dos sitios", async () => {
  const t = setup({
    conversations: [{ referral: { sourceId: "111", ctwaClid: "clid-111" }, channelId: "c1" }],
    lead: { leadgenId: LEAD_ID, pageId: "p1" },
    page: pageOn(),
    events: [{ eventName: "LeadSubmitted" }],
  });
  const calls = await requests(() => report(t.svc));
  assert.equal(calls.length, 2);
  const wa = calls.find((c) => c.url.endsWith("/ds1/events"))!;
  const form = calls.find((c) => c.url.endsWith("/777000111/events"))!;
  assert.equal(wa.json.data[0]!.action_source, "business_messaging");
  assert.equal(wa.json.data[0]!.user_data.ctwa_clid, "clid-111");
  assert.equal(form.json.data[0]!.action_source, "system_generated");
  assert.equal(t.rows.get("LeadSubmitted")?.status, "sent", "la fila de WhatsApp");
  assert.equal(t.rows.get("form:LeadSubmitted")?.status, "sent", "y la del formulario, aparte");
});

test("si Meta rechaza el evento queda como fallido con su mensaje, y reintentarlo lo vuelve a enviar", async () => {
  const t = setup({ lead: { leadgenId: LEAD_ID, pageId: "p1" }, page: pageOn(), events: [{ eventName: "QualifiedLead" }] });
  const rejected = () => new Response(JSON.stringify({ error: { message: "Invalid OAuth access token - Cannot parse access token", code: 190 } }), { status: 400 });
  await requests(() => report(t.svc), rejected);
  const row = t.rows.get("form:QualifiedLead")!;
  assert.equal(row.status, "failed");
  assert.match(String(row.error), /Invalid OAuth access token/);

  const again = await requests(() => t.svc.retry(String(row.id)));
  assert.equal(again.length, 1);
  assert.ok(again[0]!.raw.includes(`"lead_id":${LEAD_ID}`), "con el mismo lead");
  assert.equal(t.rows.get("form:QualifiedLead")?.status, "sent");

  // El «Lead» inicial que falló también se puede reintentar.
  const first = setup({ page: pageOn() });
  await requests(() => first.svc.onLead({ orgId: "o1", contactId: "ct1", leadgenId: LEAD_ID, pageId: "p1" }), rejected);
  assert.equal(first.leadRows[0]!.status, "failed");
  const retried = await requests(() => first.svc.retry(String(first.leadRows[0]!.id)));
  assert.equal(retried[0]!.json.data[0]!.event_name, "Lead");
  assert.equal(first.leadRows[0]!.status, "sent");
  assert.equal(first.leadRows.length, 1, "la misma fila, no otra");
});

test("conectar el conjunto de datos guarda el token cifrado y no lo devuelve nunca", async () => {
  const t = setup({ page: { id: "mp1", pageId: "p1", name: "Mi página", capiEnabled: false, capiDatasetId: null, capiTokenEnc: null } });
  await assert.rejects(t.svc.enableForm("mp1", { datasetId: "999888777" }), /token/i, "la primera vez hace falta el token");
  const overview = await t.svc.enableForm("mp1", { datasetId: "999888777", accessToken: "EAAB-token-largo-de-prueba-0001" });
  assert.notEqual(t.page!.capiTokenEnc, "EAAB-token-largo-de-prueba-0001");
  assert.equal(decryptSecret(t.page!.capiTokenEnc!), "EAAB-token-largo-de-prueba-0001");
  assert.deepEqual(overview.forms, [{ id: "mp1", name: "Mi página", enabled: true, datasetId: "999888777", hasToken: true }]);
  assert.ok(!JSON.stringify(overview).includes("EAAB-token"), "el token no sale de la API");

  // Cambiar solo el conjunto de datos conserva el token guardado; desactivar no lo borra.
  const kept = t.page!.capiTokenEnc;
  await t.svc.enableForm("mp1", { datasetId: "111222333" });
  assert.equal(t.page!.capiTokenEnc, kept);
  assert.equal(t.page!.capiDatasetId, "111222333");
  const off = await t.svc.disableForm("mp1");
  assert.equal(off.forms[0]!.enabled, false);
  assert.equal(off.forms[0]!.hasToken, true);
  await assert.rejects(t.svc.enableForm("no-existe", { datasetId: "1" }), /no encontrada/i);
});

// ── Revisión del 11-12-2026: compras falsas, duplicados, reintentos y a quién se acredita ──

const reportOn = (svc: ConversionsService, dealId: string, stageId: string) =>
  (svc as unknown as { report: (d: string, c: string, s: string) => Promise<void> }).report(dealId, "ct1", stageId);
const adClick = (clid: string, at?: Date): Click => ({ referral: { sourceId: "111", ctwaClid: clid }, channelId: "c1", ...(at ? { at } : {}) });
/** Meta caído. */
const down = () => new Response(JSON.stringify({ error: { message: "Service temporarily unavailable" } }), { status: 503 });
const minutes = (n: number) => n * 60_000;
const wonAndLost = { ganada: [{ eventName: "Purchase", withValue: true }], perdida: [] };

test("una compra que esperaba el valor se cancela cuando la oportunidad sale de la etapa de compra", async () => {
  const t = setup({ messages: [adClick("clid-1")], stages: wonAndLost, deal: { value: null, currency: "PEN", stageId: "ganada" } });
  await requests(() => reportOn(t.svc, "d1", "ganada"));
  assert.equal(t.rows.get("Purchase")?.status, "waiting");
  // La pasan a Perdida y después alguien escribe un valor.
  t.deal.stageId = "perdida";
  await requests(() => reportOn(t.svc, "d1", "perdida"));
  assert.equal(t.rows.get("Purchase"), undefined, "ya no espera nada");
  t.deal.value = 900;
  const calls = await requests(() => t.svc.onValue({ orgId: "o1", dealId: "d1" }));
  assert.equal(calls.length, 0, "Meta no recibe la compra de una venta que no se cerró");
});

test("aunque nadie avisara del cambio de etapa, la compra que esperaba no sale si la oportunidad ya no está en una etapa de compra o se descartó", async () => {
  const moved = setup({ messages: [adClick("clid-1")], stages: wonAndLost, deal: { value: null, currency: "PEN", stageId: "ganada" } });
  await requests(() => reportOn(moved.svc, "d1", "ganada"));
  moved.deal.stageId = "perdida"; // movida por un camino que no avisa
  moved.deal.value = 900;
  assert.equal((await requests(() => moved.svc.onValue({ orgId: "o1", dealId: "d1" }))).length, 0);
  assert.equal(moved.rows.get("Purchase"), undefined, "y deja de esperar");

  const discarded = setup({ messages: [adClick("clid-1")], stages: wonAndLost, deal: { value: null, currency: "PEN", stageId: "ganada" } });
  await requests(() => reportOn(discarded.svc, "d1", "ganada"));
  discarded.deal.discardedAt = new Date();
  discarded.deal.value = 900;
  assert.equal((await requests(() => discarded.svc.onValue({ orgId: "o1", dealId: "d1" }))).length, 0);
});

test("un evento «con valor» que no es compra sale sin valor si la oportunidad aún no lo tiene, nunca con 0", async () => {
  const bare = setup({ messages: [adClick("clid-1")], events: [{ eventName: "InitiateCheckout", withValue: true }], deal: { value: null, currency: "PEN" } });
  const calls = await requests(() => report(bare.svc));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.json.data[0]!.custom_data, undefined, "Meta aprendería que vale 0 y, como sale una vez, no se corregiría");
  assert.equal(bare.rows.get("InitiateCheckout")?.value, null);

  const valued = setup({ messages: [adClick("clid-1")], events: [{ eventName: "InitiateCheckout", withValue: true }], deal: { value: 80, currency: "PEN" } });
  assert.deepEqual((await requests(() => report(valued.svc)))[0]!.json.data[0]!.custom_data, { currency: "PEN", value: 80 });
});

test("dos avisos a la vez de la misma etapa: Meta recibe el evento una sola vez", async () => {
  const wa = setup({ messages: [adClick("clid-1")] });
  const calls = await requests(() => Promise.all([report(wa.svc), report(wa.svc)]), undefined, 5);
  assert.equal(calls.length, 1, "Meta no quita duplicados en WhatsApp: no hay que mandarlos");
  assert.equal(wa.rows.get("LeadSubmitted")?.status, "sent");

  const form = setup({ lead: { leadgenId: LEAD_ID, pageId: "p1" }, page: pageOn(), events: [{ eventName: "QualifiedLead" }] });
  assert.equal((await requests(() => Promise.all([report(form.svc), report(form.svc)]), undefined, 5)).length, 1, "y por formulario tampoco");
  assert.equal(form.rows.get("form:QualifiedLead")?.status, "sent");
});

test("un envío fallido se reintenta solo, con esperas cada vez más largas, y se rinde al quinto intento", async () => {
  const t = setup({ messages: [adClick("clid-1")] });
  await requests(() => report(t.svc), down);
  const row = t.rows.get("LeadSubmitted")!;
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 1);
  // Cada intento deja la fila con la hora de ahora: las esperas se cuentan desde aquí.
  const at = (ms: number) => new Date(Date.now() + ms);
  assert.equal((await requests(() => t.svc.retryDue(at(minutes(4))), down)).length, 0, "aún no toca");
  assert.equal((await requests(() => t.svc.retryDue(at(minutes(6))), down)).length, 1, "a los 5 minutos");
  assert.equal(row.attempts, 2);
  assert.equal((await requests(() => t.svc.retryDue(at(minutes(29))), down)).length, 0);
  assert.equal((await requests(() => t.svc.retryDue(at(minutes(31))), down)).length, 1, "a la media hora");
  assert.equal((await requests(() => t.svc.retryDue(at(minutes(119))), down)).length, 0);
  assert.equal((await requests(() => t.svc.retryDue(at(minutes(121))), down)).length, 1, "a las 2 horas");
  assert.equal((await requests(() => t.svc.retryDue(at(minutes(361))), down)).length, 1, "a las 6 horas");
  assert.equal(row.attempts, 5);
  assert.equal((await requests(() => t.svc.retryDue(at(minutes(60 * 24 * 30))), down)).length, 0, "tras cinco intentos queda en «Falló» para reintentarlo a mano");
  assert.equal(row.status, "failed");
});

test("cuando Meta vuelve, el reintento automático lo envía y ya no insiste", async () => {
  const t = setup({ messages: [adClick("clid-1")] });
  await requests(() => report(t.svc), down);
  const soon = new Date(Date.now() + minutes(6));
  const calls = await requests(() => t.svc.retryDue(soon));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.json.data[0]!.user_data.ctwa_clid, "clid-1");
  assert.equal(t.rows.get("LeadSubmitted")?.status, "sent");
  assert.equal((await requests(() => t.svc.retryDue(new Date(Date.now() + minutes(60))))).length, 0);
});

test("un envío que se quedó a medias (el servidor se reinició) se da por fallido y entra en los reintentos", async () => {
  const t = setup({ messages: [adClick("clid-1")] });
  const old = new Date(Date.now() - minutes(11));
  t.all.push({ id: "x1", orgId: "o1", dealId: "d1", contactId: "ct1", eventName: "LeadSubmitted", channel: "whatsapp", status: "sending", attempts: 0, createdAt: old, updatedAt: old });
  assert.equal((await requests(() => t.svc.retryDue(new Date()))).length, 0, "primero se da por fallido");
  assert.equal(t.rows.get("LeadSubmitted")?.status, "failed");
  assert.equal(t.rows.get("LeadSubmitted")?.attempts, 1);
  assert.equal((await requests(() => t.svc.retryDue(new Date(Date.now() + minutes(6))))).length, 1, "y luego se reintenta como cualquier otro");
  assert.equal(t.rows.get("LeadSubmitted")?.status, "sent");
});

test("no se reintenta sola la compra de una oportunidad que ya no está en etapa de compra, ni nada de una descartada", async () => {
  const t = setup({ messages: [adClick("clid-1")], stages: wonAndLost, deal: { value: 300, currency: "PEN", stageId: "ganada" } });
  await requests(() => reportOn(t.svc, "d1", "ganada"), down);
  assert.equal(t.rows.get("Purchase")?.status, "failed");
  t.deal.stageId = "perdida";
  assert.equal((await requests(() => t.svc.retryDue(new Date(Date.now() + minutes(6))))).length, 0);
  assert.match(String(t.rows.get("Purchase")?.error), /ya no está en una etapa/);
  assert.equal((await requests(() => t.svc.retryDue(new Date(Date.now() + minutes(60 * 24))))).length, 0, "y no vuelve a intentarlo");

  const gone = setup({ messages: [adClick("clid-1")] });
  await requests(() => report(gone.svc), down);
  gone.deal.discardedAt = new Date();
  assert.equal((await requests(() => gone.svc.retryDue(new Date(Date.now() + minutes(6))))).length, 0);
});

test("«Reintentar» dice por qué no hay nada que enviar, en vez de callar", async () => {
  const off = setup({ messages: [adClick("clid-1")] });
  await requests(() => report(off.svc), down);
  off.connection.capiEnabled = false;
  await assert.rejects(off.svc.retry(String(off.rows.get("LeadSubmitted")!.id)), /conversiones de ese número están desactivadas/i);

  const clicks = [adClick("clid-1")];
  const noClick = setup({ messages: clicks });
  await requests(() => report(noClick.svc), down);
  clicks.length = 0;
  await assert.rejects(noClick.svc.retry(String(noClick.rows.get("LeadSubmitted")!.id)), /no tiene un clic de anuncio/i);

  const lost = setup({ messages: [adClick("clid-1")], stages: wonAndLost, deal: { value: 300, currency: "PEN", stageId: "ganada" } });
  await requests(() => reportOn(lost.svc, "d1", "ganada"), down);
  lost.deal.stageId = "perdida";
  await assert.rejects(lost.svc.retry(String(lost.rows.get("Purchase")!.id)), /ya no está en una etapa/i);
});

test("el cliente que vuelve con una oportunidad nueva no cuenta contra el anuncio viejo", async () => {
  const t = setup({
    messages: [adClick("clid-enero", new Date("2026-01-10T15:00:00Z"))],
    // La primera nació con ese clic y se cerró; meses después vuelve por su cuenta y se abre otra.
    deal: { value: 100, currency: "PEN", createdAt: new Date("2026-01-10T15:00:05Z"), closedAt: new Date("2026-01-20T12:00:00Z") },
    deals: { d2: { value: null, currency: "PEN", createdAt: new Date("2026-06-01T10:00:00Z") } },
  });
  assert.equal((await requests(() => reportOn(t.svc, "d2", "st1"))).length, 0, "ese clic fue de la oportunidad anterior");
  const first = await requests(() => reportOn(t.svc, "d1", "st1"));
  assert.equal(first.length, 1, "la primera sí lo cuenta: el clic llegó justo antes de crearla");
  assert.equal(first[0]!.json.data[0]!.user_data.ctwa_clid, "clid-enero");
});

test("si vuelve por un anuncio nuevo, la oportunidad nueva cuenta ese clic", async () => {
  const t = setup({
    messages: [adClick("clid-mayo", new Date("2026-05-31T09:00:00Z")), adClick("clid-enero", new Date("2026-01-10T15:00:00Z"))],
    deal: { value: 100, currency: "PEN", createdAt: new Date("2026-01-10T15:00:05Z"), closedAt: new Date("2026-01-20T12:00:00Z") },
    deals: { d2: { value: null, currency: "PEN", createdAt: new Date("2026-05-31T09:00:03Z") } },
  });
  const calls = await requests(() => reportOn(t.svc, "d2", "st1"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.json.data[0]!.user_data.ctwa_clid, "clid-mayo");
});

test("las etapas de una oportunidad solo se acreditan al formulario que llegó a ella", async () => {
  const t = setup({
    lead: { leadgenId: LEAD_ID, pageId: "p1", dealId: "d1" },
    page: pageOn(),
    events: [{ eventName: "QualifiedLead" }],
    deals: { d2: { value: null, currency: "PEN", createdAt: new Date() } },
  });
  assert.equal((await requests(() => reportOn(t.svc, "d2", "st1"))).length, 0, "la oportunidad nueva no vino de ese formulario");
  assert.equal((await requests(() => reportOn(t.svc, "d1", "st1"))).length, 1);
});

test("mientras un evento se está enviando no aparece como fallido", async () => {
  const t = setup({});
  const now = new Date();
  t.all.push({ id: "x1", orgId: "o1", dealId: "d1", contactId: "ct1", eventName: "LeadSubmitted", channel: "whatsapp", status: "sending", attempts: 0, createdAt: now, updatedAt: now });
  const overview = await t.svc.overview();
  assert.equal(overview.events[0]!.status, "sending");
});

test("un lead cuya página no abre oportunidades cuenta para la que se abre después, no para una posterior a otra ya cerrada", async () => {
  const lead = { leadgenId: LEAD_ID, pageId: "p1", dealId: null, at: new Date("2026-01-10T15:00:00Z") };
  // Llenó el formulario, luego escribió por WhatsApp y ahí se abrió su oportunidad.
  const first = setup({ lead, page: pageOn(), events: [{ eventName: "QualifiedLead" }], deal: { value: null, currency: "PEN", createdAt: new Date("2026-01-10T16:00:00Z") } });
  assert.equal((await requests(() => report(first.svc))).length, 1);

  // Aquella se cerró; meses después vuelve por su cuenta: ese formulario ya no es de la nueva.
  const back = setup({
    lead,
    page: pageOn(),
    events: [{ eventName: "QualifiedLead" }],
    deal: { value: 100, currency: "PEN", createdAt: new Date("2026-01-10T16:00:00Z"), closedAt: new Date("2026-01-20T12:00:00Z") },
    deals: { d2: { value: null, currency: "PEN", createdAt: new Date("2026-06-01T10:00:00Z") } },
  });
  assert.equal((await requests(() => reportOn(back.svc, "d2", "st1"))).length, 0);
});

test("solo un administrador ve los eventos: llevan nombres y teléfonos de clientes de todo el equipo", async () => {
  const { ConversionsController } = await import("../src/modules/conversions/conversions.controller");
  const { RolesGuard } = await import("../src/common/guards/roles.guard");
  const { ROLES_KEY } = await import("../src/common/decorators/roles.decorator");
  const guards = (target: object): unknown[] => Reflect.getMetadata("__guards__", target) ?? [];
  for (const route of ["overview", "enable", "disable", "enableForm", "disableForm", "retry"] as const) {
    const handler = (ConversionsController.prototype as unknown as Record<string, object>)[route]!;
    assert.ok([...guards(ConversionsController), ...guards(handler)].includes(RolesGuard), `${route}: sin RolesGuard el rol no se comprueba`);
    assert.deepEqual(Reflect.getMetadata(ROLES_KEY, handler) ?? Reflect.getMetadata(ROLES_KEY, ConversionsController), ["ADMIN"], route);
  }
});

test("anuncio en un número sin las conversiones activadas: queda apuntado que no salió, y al activarlo se puede enviar", async () => {
  const t = setup({ messages: [adClick("clid-1")], connection: { capiEnabled: false } });
  const calls = await requests(() => report(t.svc));
  assert.equal(calls.length, 0, "a Meta no sale nada");
  const row = t.rows.get("LeadSubmitted")!;
  assert.equal(row.status, "skipped", "pero queda constancia: la oportunidad vino de un anuncio y Meta no se enteró");
  assert.match(String(row.error), /no tenía las conversiones activadas/);
  assert.equal(row.connectionId, "c1");

  // Vuelve a entrar en la etapa con el número aún apagado: la misma fila, no otra.
  await requests(() => report(t.svc));
  assert.equal(t.all.length, 1);
  // No entra en los reintentos automáticos: no es un fallo de Meta.
  const later = await requests(() => t.svc.retryDue(new Date(Date.now() + 7 * 3_600_000)));
  assert.equal(later.length, 0);

  const overview = await t.svc.overview();
  assert.equal(overview.skipped, 1, "el resumen los cuenta");
  await assert.rejects(t.svc.retry(String(row.id)), /conversiones de ese número están desactivadas/i, "con el número apagado, «Enviar ahora» dice por qué no");

  t.connection.capiEnabled = true;
  const sentNow = await requests(() => t.svc.retry(String(row.id)));
  assert.equal(sentNow.length, 1);
  assert.equal(sentNow[0]!.json.data[0]!.user_data.ctwa_clid, "clid-1");
  assert.equal(t.rows.get("LeadSubmitted")?.status, "sent");
  assert.equal((await t.svc.overview()).skipped, 0);
});

test("lo que ya salió no pasa a «no enviado» si luego se apaga el número, y sin clic de anuncio no se apunta nada", async () => {
  const t = setup({ messages: [adClick("clid-1")] });
  await requests(() => report(t.svc));
  assert.equal(t.rows.get("LeadSubmitted")?.status, "sent");
  t.connection.capiEnabled = false;
  await requests(() => report(t.svc));
  assert.equal(t.rows.get("LeadSubmitted")?.status, "sent", "sigue enviado");

  const organic = setup({ connection: { capiEnabled: false } });
  await requests(() => report(organic.svc));
  assert.equal(organic.all.length, 0, "quien no vino de un anuncio no deja rastro");
});

test("un evento apuntado como no enviado sale solo si la oportunidad vuelve a la etapa con el número ya activado", async () => {
  const t = setup({ messages: [adClick("clid-1")], connection: { capiEnabled: false } });
  await requests(() => report(t.svc));
  t.connection.capiEnabled = true;
  const calls = await requests(() => report(t.svc));
  assert.equal(calls.length, 1);
  assert.equal(t.rows.get("LeadSubmitted")?.status, "sent");
  assert.equal(t.all.length, 1, "la misma fila");
});
