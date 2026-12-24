/**
 * API de conversiones de Meta de la web de Driony (2026-12-17): el servidor le
 * avisa a Meta del Lead de /empieza y del CompleteRegistration del alta, con el
 * mismo id que el píxel del navegador y los datos de la persona cifrados.
 * Sin base de datos ni red: dobles.
 *
 *   npm run test:metacapi --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { adAttributionSchema, marketingRequestSchema, metaBrowserSchema } from "@crm/shared";
import { MetaCapi, capiPayload, fbcOf, normEmail, normPhone, splitName, type CapiEvent } from "../src/modules/marketing/meta-capi";
import { MarketingService } from "../src/modules/marketing/marketing.service";

const sha = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");
type Row = Record<string, any>;

const ENV = ["META_PIXEL_ID", "NEXT_PUBLIC_META_PIXEL_ID", "META_CAPI_TOKEN", "META_CAPI_TEST_CODE", "META_GRAPH_URL", "SAAS_BASE_DOMAIN", "WEB_PUBLIC_URL"];
function conEnv(vars: Record<string, string>) {
  for (const k of ENV) delete process.env[k];
  Object.assign(process.env, vars);
}
const CONFIG = { META_PIXEL_ID: "29289418474063051", META_CAPI_TOKEN: "clave-de-prueba" };

const NAVEGADOR = metaBrowserSchema.parse({
  ip: "200.48.1.7",
  userAgent: "Mozilla/5.0 (iPhone)",
  fbp: "fb.1.1765900000000.111",
  url: "https://driony.com/empieza?utm_source=meta",
});

const evento = (o: Partial<CapiEvent> = {}): CapiEvent => ({
  name: "Lead",
  eventId: "ev-1",
  at: new Date("2026-12-17T15:00:00Z"),
  fallbackPath: "/empieza",
  person: { email: " Rosa@Sol.PE ", phone: "+51 987 654 321", name: "Rosa Quispe" },
  browser: NAVEGADOR,
  attribution: null,
  ...o,
});

/** Un fetch de mentira que responde lo que se le diga, en orden, y anota cada llamada. */
function metaFalsa(respuestas: (Row | Error)[]) {
  const llamadas: { url: string; init: RequestInit; body: Row }[] = [];
  const http = (async (url: string, init: RequestInit) => {
    llamadas.push({ url, init, body: JSON.parse(String(init.body)) });
    const r = respuestas[Math.min(llamadas.length - 1, respuestas.length - 1)]!;
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  const capi = new MetaCapi();
  capi.retryDelaysMs = [0, 0];
  capi.http = http;
  return { capi, llamadas };
}

// ── Lo que sale hacia Meta ────────────────────────────────────
test("correo, teléfono y nombre se normalizan como pide Meta", () => {
  assert.equal(normEmail("  Rosa@Sol.PE "), "rosa@sol.pe");
  assert.equal(normEmail("no-es-correo"), null);
  assert.equal(normPhone("+51 987 654 321"), "51987654321");
  assert.equal(normPhone("0052 1 55 1234 5678"), "5215512345678");
  assert.equal(normPhone("123"), null);
  assert.deepEqual(splitName("Rosa Quispe"), { fn: "rosa", ln: "quispe" });
  assert.deepEqual(splitName("  José  "), { fn: "josé", ln: null });
  // Con tres palabras no se sabe cuál es el apellido: solo el nombre.
  assert.deepEqual(splitName("Rosa Quispe Mamani"), { fn: "rosa", ln: null });
  assert.deepEqual(splitName("Ana O'Neill"), { fn: "ana", ln: "oneill" });
  assert.deepEqual(splitName(null), { fn: null, ln: null });
});

test("el clic del anuncio: la cookie _fbc del píxel o, sin ella, el fbclid de nuestra cookie", () => {
  const at = new Date("2026-12-17T15:00:00Z");
  const anuncio = adAttributionSchema.parse({ fbclid: "IwAR-abc", firstSeenAt: "2026-12-16T10:00:00.000Z" });
  assert.equal(fbcOf({ ...NAVEGADOR, fbc: "fb.1.1765000000000.IwAR-cookie" }, anuncio, at), "fb.1.1765000000000.IwAR-cookie");
  assert.equal(fbcOf(NAVEGADOR, anuncio, at), `fb.1.${Date.parse("2026-12-16T10:00:00.000Z")}.IwAR-abc`);
  assert.equal(fbcOf(NAVEGADOR, adAttributionSchema.parse({ fbclid: "IwAR-x" }), at), `fb.1.${at.getTime()}.IwAR-x`);
  assert.equal(fbcOf(NAVEGADOR, null, at), null);
});

test("el evento va con el id del píxel, la hora, la página y todo lo personal cifrado", () => {
  conEnv({});
  const p = capiPayload(evento({ attribution: adAttributionSchema.parse({ fbclid: "IwAR-abc" }), custom: { content_name: "Reunión" } }))!;
  const e = (p.data as Row[])[0]!;
  assert.equal(e.event_name, "Lead");
  assert.equal(e.event_id, "ev-1");
  assert.equal(e.event_time, Math.floor(Date.parse("2026-12-17T15:00:00Z") / 1000));
  assert.equal(e.action_source, "website");
  assert.equal(e.event_source_url, "https://driony.com/empieza?utm_source=meta");
  assert.deepEqual(e.custom_data, { content_name: "Reunión" });
  const u = e.user_data;
  assert.deepEqual(u.em, [sha("rosa@sol.pe")]);
  assert.deepEqual(u.ph, [sha("51987654321")]);
  assert.deepEqual(u.fn, [sha("rosa")]);
  assert.deepEqual(u.ln, [sha("quispe")]);
  assert.equal(u.client_ip_address, "200.48.1.7");
  assert.equal(u.client_user_agent, "Mozilla/5.0 (iPhone)");
  assert.equal(u.fbp, "fb.1.1765900000000.111");
  assert.match(u.fbc, /^fb\.1\.\d+\.IwAR-abc$/);
  assert.equal(p.test_event_code, undefined);
  const crudo = JSON.stringify(p).toLowerCase();
  for (const dato of ["rosa@sol.pe", "987654321", "quispe"]) assert.ok(!crudo.includes(dato), `salió sin cifrar: ${dato}`);
});

test("sin correo ni página del navegador: va lo que hay y la página sale de la web pública", () => {
  conEnv({ SAAS_BASE_DOMAIN: "driony.com" });
  const p = capiPayload(evento({ person: { phone: "+51987654321", externalId: "org-1" }, browser: { ...NAVEGADOR, url: null }, fallbackPath: "/signup" }), "TEST123")!;
  const e = (p.data as Row[])[0]!;
  assert.equal(e.event_source_url, "https://driony.com/signup");
  assert.equal(e.user_data.em, undefined);
  assert.deepEqual(e.user_data.external_id, [sha("org-1")]);
  assert.equal(e.custom_data, undefined);
  assert.equal(p.test_event_code, "TEST123");
});

test("sin el navegador no se arma: Meta rechaza un evento de la web sin él", () => {
  assert.equal(capiPayload(evento({ browser: null })), null);
  assert.equal(capiPayload(evento({ browser: { ...NAVEGADOR, userAgent: null } })), null);
});

// ── El envío ──────────────────────────────────────────────────
test("sin el píxel o sin la clave no manda nada", async () => {
  for (const vars of [{}, { META_PIXEL_ID: "29289418474063051" }, { META_CAPI_TOKEN: "x" }, { META_PIXEL_ID: "no-es-numero", META_CAPI_TOKEN: "x" }]) {
    conEnv(vars);
    const { capi, llamadas } = metaFalsa([{ body: { events_received: 1 } }]);
    assert.equal(capi.config(), null);
    assert.equal(await capi.send(evento()), null);
    assert.equal(llamadas.length, 0);
  }
  // El número del píxel de la web también sirve.
  conEnv({ NEXT_PUBLIC_META_PIXEL_ID: "29289418474063051", META_CAPI_TOKEN: "x" });
  assert.equal(new MetaCapi().config()?.pixelId, "29289418474063051");
});

test("manda al píxel con la clave en la cabecera y dice «sent» cuando Meta lo recibe", async () => {
  conEnv({ ...CONFIG, META_GRAPH_URL: "http://meta.local/", META_CAPI_TEST_CODE: "TEST55" });
  const { capi, llamadas } = metaFalsa([{ body: { events_received: 1, fbtrace_id: "x" } }]);
  assert.deepEqual(await capi.send(evento()), { status: "sent" });
  assert.equal(llamadas.length, 1);
  assert.equal(llamadas[0]!.url, "http://meta.local/v24.0/29289418474063051/events");
  assert.equal((llamadas[0]!.init.headers as Row).Authorization, "Bearer clave-de-prueba");
  assert.equal(llamadas[0]!.body.test_event_code, "TEST55");
  assert.ok(!JSON.stringify(llamadas[0]!.body).includes("clave-de-prueba"), "la clave no va en el cuerpo");
});

test("una clave mala no se reintenta y el motivo se entiende", async () => {
  conEnv(CONFIG);
  const { capi, llamadas } = metaFalsa([{ status: 400, body: { error: { message: "Invalid OAuth access token", code: 190 } } }]);
  const r = await capi.send(evento());
  assert.equal(r?.status, "failed");
  assert.match((r as { error: string }).error, /META_CAPI_TOKEN/);
  assert.equal(llamadas.length, 1);

  const otro = metaFalsa([{ status: 400, body: { error: { message: "Unsupported post request", code: 100, error_subcode: 33 } } }]);
  assert.match(((await otro.capi.send(evento())) as { error: string }).error, /píxel no existe/);
});

test("si Meta falla de su lado o no responde, reintenta; tres veces como mucho", async () => {
  conEnv(CONFIG);
  const bien = metaFalsa([{ status: 500, body: {} }, { body: { events_received: 1 } }]);
  assert.deepEqual(await bien.capi.send(evento()), { status: "sent" });
  assert.equal(bien.llamadas.length, 2);
  // El mismo id en cada intento: si el primero sí llegó, Meta no lo cuenta dos veces.
  assert.equal(bien.llamadas[0]!.body.data[0].event_id, bien.llamadas[1]!.body.data[0].event_id);

  const caida = metaFalsa([new Error("ECONNRESET")]);
  const r = await caida.capi.send(evento());
  assert.equal(r?.status, "failed");
  assert.match((r as { error: string }).error, /ECONNRESET/);
  assert.equal(caida.llamadas.length, 3);
});

test("si Meta responde bien pero no registra el evento, cuenta como fallido", async () => {
  conEnv(CONFIG);
  const { capi } = metaFalsa([{ body: { events_received: 0 } }]);
  assert.equal((await capi.send(evento()))?.status, "failed");
});

test("sin el navegador se anota «skipped» sin llamar a Meta", async () => {
  conEnv(CONFIG);
  const { capi, llamadas } = metaFalsa([{ body: { events_received: 1 } }]);
  assert.equal((await capi.send(evento({ browser: null })))?.status, "skipped");
  assert.equal(llamadas.length, 0);
});

// ── Desde la solicitud y el alta ──────────────────────────────
function servicio(capi: MetaCapi | null) {
  const rows: Row[] = [];
  const updates: Row[] = [];
  const prisma = {
    marketingConversion: {
      count: async () => 0,
      findFirst: async () => null,
      create: async ({ data }: { data: Row }) => {
        const row = { id: `m${rows.length + 1}`, createdAt: new Date("2026-12-17T15:00:00Z"), ...data };
        rows.push(row);
        return row;
      },
      update: async (args: Row) => (updates.push(args), { id: args.where.id }),
    },
  };
  const impl = { ownCrm: async () => null };
  const svc = new MarketingService(prisma as any, {} as any, impl as any, null, capi);
  return { svc, rows, updates };
}

test("la solicitud de /empieza avisa «Lead» con el id del píxel y anota que llegó", async () => {
  conEnv(CONFIG);
  const meta = metaFalsa([{ body: { events_received: 1 } }]);
  const { svc, updates } = servicio(meta.capi);
  await svc.createRequest(
    marketingRequestSchema.parse({
      name: "Rosa Quispe",
      phone: "+51 987 654 321",
      company: "Sol SAC",
      email: "rosa@sol.pe",
      interest: "meeting",
      attribution: { utmSource: "meta", fbclid: "IwAR-abc", eventId: "ev-pixel-1" },
      browser: NAVEGADOR,
    }),
  );
  await svc.metaSettled();
  const e = meta.llamadas[0]!.body.data[0];
  assert.equal(e.event_name, "Lead");
  assert.equal(e.event_id, "ev-pixel-1");
  assert.deepEqual(e.custom_data, { content_name: "Reunión" });
  assert.deepEqual(e.user_data.ph, [sha("51987654321")]);
  assert.match(e.user_data.fbc, /IwAR-abc$/);
  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.where.id, "m1");
  assert.equal(updates[0]!.data.metaStatus, "sent");
  assert.equal(updates[0]!.data.metaError, null);
});

test("el diagnóstico avisa «Lead» como «Diagnóstico» y, sin página del navegador, con la suya", async () => {
  conEnv({ ...CONFIG, SAAS_BASE_DOMAIN: "driony.com" });
  const meta = metaFalsa([{ body: { events_received: 1 } }]);
  const { svc } = servicio(meta.capi);
  await svc.createRequest(
    marketingRequestSchema.parse({ name: "Rosa Quispe", phone: "+51 987 654 321", company: "Sol SAC", interest: "diagnosis", browser: { ...NAVEGADOR, url: null } }),
  );
  await svc.metaSettled();
  const e = meta.llamadas[0]!.body.data[0];
  assert.equal(e.event_name, "Lead");
  assert.deepEqual(e.custom_data, { content_name: "Diagnóstico" });
  assert.equal(e.event_source_url, "https://driony.com/diagnostico");
});

test("el alta avisa «CompleteRegistration» con quien la creó; sin id del píxel, uno propio", async () => {
  conEnv(CONFIG);
  const meta = metaFalsa([{ status: 400, body: { error: { message: "Invalid OAuth access token", code: 190 } } }]);
  const { svc, updates } = servicio(meta.capi);
  await svc.recordSignup({
    orgId: "org-7",
    attribution: null,
    browser: NAVEGADOR,
    admin: { email: "rosa@sol.pe", phone: "+51987654321", name: "Rosa" },
  });
  await svc.metaSettled();
  const e = meta.llamadas[0]!.body.data[0];
  assert.equal(e.event_name, "CompleteRegistration");
  assert.equal(e.event_id, "signup-org-7");
  assert.deepEqual(e.user_data.em, [sha("rosa@sol.pe")]);
  assert.deepEqual(e.user_data.external_id, [sha("org-7")]);
  assert.equal(updates[0]!.data.metaStatus, "failed");
  assert.match(updates[0]!.data.metaError, /META_CAPI_TOKEN/);
});

test("sin configurar, la fila queda sin estado; y la solicitud no espera a Meta", async () => {
  conEnv({});
  const meta = metaFalsa([{ body: { events_received: 1 } }]);
  const { svc, rows, updates } = servicio(meta.capi);
  await svc.recordSignup({ orgId: "org-8", attribution: null, browser: NAVEGADOR, admin: { email: "a@b.pe", phone: null, name: "A" } });
  await svc.metaSettled();
  assert.equal(rows.length, 1);
  assert.equal(updates.length, 0);
  assert.equal(meta.llamadas.length, 0);

  // Meta tarda: la solicitud responde antes de que Meta conteste.
  conEnv(CONFIG);
  let suelta!: () => void;
  const lenta = new MetaCapi();
  lenta.http = (() => new Promise<Response>((r) => (suelta = () => r(new Response(JSON.stringify({ events_received: 1 })))))) as unknown as typeof fetch;
  const s2 = servicio(lenta);
  const r = await s2.svc.createRequest(marketingRequestSchema.parse({ name: "Rosa", phone: "+51987654321", company: "Sol SAC", interest: "meeting", browser: NAVEGADOR }));
  assert.equal(r.duplicate, false);
  assert.equal(s2.updates.length, 0, "respondió sin esperar a Meta");
  suelta();
  await s2.svc.metaSettled();
  assert.equal(s2.updates[0]!.data.metaStatus, "sent");
  assert.equal((s2.rows[0] as Row).eventId, null);
});

test("la pestaña dice si está activa, cuántos llegaron y el último motivo", async () => {
  const hace = (h: number) => new Date(Date.now() - h * 3_600_000);
  const filas: Row[] = [
    { kind: "signup", metaStatus: "sent", metaError: null, metaAt: hace(5), createdAt: hace(5) },
    { kind: "request", metaStatus: "failed", metaError: "viejo", metaAt: hace(4), createdAt: hace(4) },
    { kind: "request", metaStatus: "skipped", metaError: "Sin datos del navegador", metaAt: hace(2), createdAt: hace(2) },
    { kind: "signup", metaStatus: null, metaError: null, metaAt: null, createdAt: hace(1) },
  ].map((r, i) => ({ id: `c${i}`, org: null, utmSource: null, utmMedium: null, utmCampaign: null, referrer: null, crmDealId: null, referrerOrgId: null, firstSeenAt: null, ...r }));
  const prisma = { marketingConversion: { findMany: async () => filas } };
  const impl = { ownCrm: async () => null, ownDealUrls: async () => new Map() };

  conEnv({ ...CONFIG, META_CAPI_TEST_CODE: "T1" });
  const r = await new MarketingService(prisma as any, {} as any, impl as any, null, new MetaCapi()).report(30);
  assert.deepEqual(r.meta, { configured: true, testMode: true, sent: 1, failed: 2, lastError: "Sin datos del navegador" });
  assert.equal(r.conversions.find((c) => c.id === "c1")!.meta, "failed");
  assert.equal(r.conversions.find((c) => c.id === "c3")!.meta, null);

  conEnv({});
  const off = await new MarketingService(prisma as any, {} as any, impl as any, null, new MetaCapi()).report(30);
  assert.equal(off.meta.configured, false);
});
