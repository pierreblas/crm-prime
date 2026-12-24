/**
 * Publicidad: la landing de anuncios (driony.com/empieza), sus solicitudes y la
 * tabla que guarda de qué anuncio viene cada cuenta y cada solicitud.
 *
 * Hasta el 2026-12-09 el alta no guardaba de dónde venía nadie: no había forma
 * de saber qué anuncio traía qué cuenta. Sin base de datos ni red: dobles.
 *
 *   npm run test:marketing --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { adAttributionSchema, marketingRequestSchema, registerOrgSchema } from "@crm/shared";
import { HttpException } from "@nestjs/common";
import { currentOrgId } from "../src/infra/tenant/tenant.context";
import { MarketingService } from "../src/modules/marketing/marketing.service";
import { JwtService } from "@nestjs/jwt";
import { OrganizationService } from "../src/modules/organizations/organization.service";
import { SignupVerificationService } from "../src/modules/organizations/signup-verification.service";
import { SystemMailer } from "../src/modules/auth/system-mailer";

/** Hoy y ayer en Lima, AAAA-MM-DD. */
const lima = (offsetDays = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date(Date.now() + offsetDays * 86_400_000));

const solicitud = (o: Record<string, unknown> = {}) => ({
  name: "Rosa Quispe",
  phone: "+51 987 654 321",
  company: "Sol SAC",
  interest: "implementation",
  ...o,
});

// ── Esquemas ───────────────────────────────────────────────────
test("la solicitud pide nombre, WhatsApp y empresa", () => {
  assert.equal(marketingRequestSchema.safeParse(solicitud()).success, true);
  for (const campo of ["name", "phone", "company", "interest"]) {
    const datos = solicitud();
    delete (datos as Record<string, unknown>)[campo];
    const r = marketingRequestSchema.safeParse(datos);
    assert.equal(r.success, false, `pasó sin ${campo}`);
    assert.deepEqual(r.error!.issues[0]!.path, [campo]);
  }
  assert.equal(marketingRequestSchema.safeParse(solicitud({ interest: "otra" })).success, false);
});

test("el WhatsApp se normaliza como en el alta", () => {
  assert.equal(marketingRequestSchema.parse(solicitud({ phone: "0052 1 55 1234 5678" })).phone, "+5215512345678");
  assert.equal(marketingRequestSchema.safeParse(solicitud({ phone: "+51 12345" })).success, false);
});

test("el día no puede ser pasado (hora de Lima); hoy y la franja sí", () => {
  const ayer = marketingRequestSchema.safeParse(solicitud({ preferredDate: lima(-1) }));
  assert.equal(ayer.success, false);
  assert.deepEqual(ayer.error!.issues[0]!.path, ["preferredDate"]);
  const hoy = marketingRequestSchema.parse(solicitud({ preferredDate: lima(0), preferredSlot: "afternoon", interest: "meeting" }));
  assert.equal(hoy.preferredDate, lima(0));
  assert.equal(hoy.preferredSlot, "afternoon");
  assert.equal(marketingRequestSchema.safeParse(solicitud({ preferredSlot: "noche" })).success, false);
});

test("lo opcional vacío no estorba: correo en blanco, sin rubro, sin mensaje", () => {
  const r = marketingRequestSchema.parse(solicitud({ email: "", message: "  " }));
  assert.equal(r.email, undefined);
  assert.equal(r.message, undefined);
  assert.equal(marketingRequestSchema.safeParse(solicitud({ email: "no-es-correo" })).success, false);
  assert.equal(marketingRequestSchema.parse(solicitud({ businessType: "salud" })).businessType, "salud");
});

test("los UTMs se recortan a 200 y la página de llegada a 500, sin rechazar", () => {
  const a = adAttributionSchema.parse({ utmCampaign: "x".repeat(300), landingPath: "/" + "y".repeat(800), utmSource: "  meta " });
  assert.equal(a.utmCampaign!.length, 200);
  assert.equal(a.landingPath!.length, 500);
  assert.equal(a.utmSource, "meta");
  assert.equal(a.utmMedium, null);
  assert.equal(a.eventId, null);
});

test("el alta acepta la atribución y sigue pasando sin ella", () => {
  const base = { companyName: "Sol SAC", slug: "sol-sac", adminName: "Rosa", adminEmail: "rosa@sol.pe", adminPhone: "+51 987 654 321", password: "clave-larga-123" };
  assert.equal(registerOrgSchema.parse(base).attribution, undefined);
  const con = registerOrgSchema.parse({ ...base, attribution: { utmSource: "meta", utmCampaign: "lanzamiento", eventId: "e-1" } });
  assert.equal(con.attribution?.utmCampaign, "lanzamiento");
  assert.equal(con.attribution?.eventId, "e-1");
});

// ── Solicitudes de la landing ──────────────────────────────────

type Row = Record<string, any>;
const OWN = { orgId: "own", slug: "driony", stageId: "st1" };

function servicio(o: { own?: typeof OWN | null; leadFails?: boolean; dealFails?: boolean; lastMinute?: number; recent?: Row | null } = {}) {
  const rows: Row[] = [];
  const leads: { input: Row; opts: Row; org: string | null }[] = [];
  const deals: { own: Row; contactId: string; title: string }[] = [];
  const prisma = {
    marketingConversion: {
      count: async () => o.lastMinute ?? 0,
      findFirst: async () => o.recent ?? null,
      create: async ({ data }: { data: Row }) => (rows.push(data), { id: `m${rows.length}`, ...data }),
    },
  };
  const leadService = {
    ingestLead: async (input: Row, _via: unknown, opts: Row) => {
      if (o.leadFails) throw new Error("CRM caído");
      leads.push({ input, opts, org: currentOrgId() });
      return { id: "c1", created: true };
    },
  };
  const impl = {
    ownCrm: async () => (o.own === undefined ? OWN : o.own),
    createOwnDeal: async (own: Row, contactId: string, title: string) => {
      if (o.dealFails) throw new Error("sin embudo");
      deals.push({ own, contactId, title });
      return { id: "d1" };
    },
  };
  const svc = new MarketingService(prisma as any, leadService as any, impl as any);
  return { svc, rows, leads, deals };
}

const pedido = (o: Record<string, unknown> = {}) =>
  marketingRequestSchema.parse(
    solicitud({
      email: "rosa@sol.pe",
      businessType: "salud",
      preferredDate: lima(1),
      preferredSlot: "morning",
      message: "Tenemos dos sedes",
      attribution: { utmSource: "meta", utmMedium: "paid", utmCampaign: "lanzamiento", eventId: "ev-1" },
      ...o,
    }),
  );

test("la solicitud se guarda con sus datos y su anuncio", async () => {
  const { svc, rows } = servicio({ own: null });
  const r = await svc.createRequest(pedido());
  assert.equal(r.duplicate, false);
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.equal(row.kind, "request");
  assert.equal(row.phone, "+51987654321");
  assert.equal(row.company, "Sol SAC");
  assert.equal(row.interest, "implementation");
  assert.equal(row.preferredSlot, "morning");
  assert.equal(row.utmCampaign, "lanzamiento");
  assert.equal(row.eventId, "ev-1");
  assert.equal(row.crmDealId ?? null, null);
});

test("con empresa propia, entra como lead a su CRM y abre la oportunidad «Implementación · Sol SAC»", async () => {
  const { svc, rows, leads, deals } = servicio();
  await svc.createRequest(pedido());
  assert.equal(leads.length, 1);
  const { input, opts, org } = leads[0]!;
  assert.equal(org, "own", "el lead se crea dentro de la empresa propia");
  assert.equal(input.phone, "+51987654321");
  assert.equal(input.name, "Rosa Quispe");
  assert.equal(input.source, "Landing de anuncios");
  assert.deepEqual(input.tags, ["landing", "implementación"]);
  assert.equal(input.fields.empresa, "Sol SAC");
  assert.equal(input.fields.email, "rosa@sol.pe");
  assert.equal(input.fields.utm_campaign, "lanzamiento");
  assert.equal(input.fields.franja, "mañana");
  assert.equal(input.fields.mensaje, "Tenemos dos sedes");
  assert.equal(opts.formName, "Landing de anuncios");
  assert.deepEqual(deals, [{ own: OWN, contactId: "c1", title: "Implementación · Sol SAC" }]);
  assert.equal(rows[0]!.crmContactId, "c1");
  assert.equal(rows[0]!.crmDealId, "d1");

  const reunion = servicio();
  await reunion.svc.createRequest(pedido({ interest: "meeting" }));
  assert.deepEqual(reunion.leads[0]!.input.tags, ["landing", "reunión"]);
  assert.equal(reunion.deals[0]!.title, "Reunión · Sol SAC");
});

test("el diagnóstico de /diagnostico se guarda aparte: su etiqueta y la oportunidad «Diagnóstico · Sol SAC»", async () => {
  assert.equal(marketingRequestSchema.safeParse(solicitud({ interest: "diagnosis" })).success, true);
  const { svc, rows, leads, deals } = servicio();
  await svc.createRequest(pedido({ interest: "diagnosis" }));
  assert.equal(rows[0]!.interest, "diagnosis");
  assert.deepEqual(leads[0]!.input.tags, ["landing", "diagnóstico"]);
  assert.equal(leads[0]!.input.source, "Página de diagnóstico");
  assert.equal(leads[0]!.opts.formName, "Página de diagnóstico");
  assert.equal(deals[0]!.title, "Diagnóstico · Sol SAC");
});

test("sin empresa propia, o si el CRM falla, la solicitud se guarda igual sin enlace", async () => {
  for (const caso of [{ own: null }, { leadFails: true }, { dealFails: true }]) {
    const { svc, rows } = servicio(caso);
    await svc.createRequest(pedido());
    assert.equal(rows.length, 1, JSON.stringify(caso));
    assert.equal(rows[0]!.crmDealId ?? null, null, JSON.stringify(caso));
  }
});

test("el mismo número en 10 minutos devuelve la anterior: ni otra fila ni otro lead", async () => {
  const { svc, rows, leads } = servicio({ recent: { id: "m-antes" } });
  const r = await svc.createRequest(pedido());
  assert.deepEqual(r, { id: "m-antes", duplicate: true });
  assert.equal(rows.length, 0);
  assert.equal(leads.length, 0);
});

test("con 20 solicitudes en el último minuto, responde 429 y no guarda", async () => {
  const { svc, rows } = servicio({ lastMinute: 20 });
  await assert.rejects(svc.createRequest(pedido()), (e: unknown) => {
    assert.ok(e instanceof HttpException);
    assert.equal(e.getStatus(), 429);
    assert.match(String(e.message), /muchas solicitudes/);
    return true;
  });
  assert.equal(rows.length, 0);
});

// ── El alta guarda su anuncio ──────────────────────────────────
test("el alta avisa organization.registered con la empresa y su anuncio", async () => {
  process.env.JWT_ACCESS_SECRET ??= "secreto-de-prueba";
  delete process.env.MAIL_SMTP_HOST;
  const orgs: Row[] = [];
  const prisma = {
    organization: { findUnique: async () => null },
    $transaction: async (fn: (tx: Row) => Promise<unknown>) =>
      fn({
        organization: { create: async ({ data }: Row) => (orgs.push(data), { id: "org-sin-id", ...data }) },
        user: { create: async ({ data }: Row) => ({ id: "u1", ...data }) },
        pipeline: { create: async () => ({ id: "pl1" }), update: async () => ({}) },
        pipelineStage: { createMany: async () => ({}), findFirst: async () => ({ id: "st1" }) },
        agentConfig: { create: async () => ({}) },
        onboardingState: { create: async () => ({}) },
      }),
  };
  const emitted: { name: string; payload: Row }[] = [];
  const events = { emit: (name: string, payload: Row) => (emitted.push({ name, payload }), true) };
  const verification = new SignupVerificationService(prisma as any, new SystemMailer());
  const altas = new OrganizationService(prisma as any, new JwtService({ secret: process.env.JWT_ACCESS_SECRET }), verification, events as any);
  const base = { companyName: "Sol SAC", slug: `sol-${Date.now().toString(36)}`, adminName: "Rosa", adminEmail: "rosa@sol.pe", adminPhone: "+51 987 654 321", password: "clave-larga-123" };

  await altas.register(
    registerOrgSchema.parse({ ...base, attribution: { utmSource: "meta", utmCampaign: "lanzamiento", eventId: "e-9" }, browser: { ip: "200.48.1.7", userAgent: "Mozilla/5.0", fbp: "fb.1.1765900000000.123" } }),
    "127.0.0.51",
  );
  const aviso = emitted.find((e) => e.name === "organization.registered");
  assert.ok(aviso, "avisó del alta");
  assert.ok(orgs[0]!.id, "el alta pone el id de la empresa");
  assert.equal(aviso!.payload.orgId, orgs[0]!.id);
  assert.equal(aviso!.payload.attribution.utmCampaign, "lanzamiento");
  assert.equal(aviso!.payload.attribution.eventId, "e-9");
  // Para la API de conversiones de Meta: el navegador y quién la creó.
  assert.equal(aviso!.payload.browser.ip, "200.48.1.7");
  assert.equal(aviso!.payload.browser.fbp, "fb.1.1765900000000.123");
  assert.deepEqual(aviso!.payload.admin, { email: "rosa@sol.pe", phone: "+51987654321", name: "Rosa" });

  await altas.register(registerOrgSchema.parse({ ...base, slug: `${base.slug}-b` }), "127.0.0.52");
  assert.equal(emitted.filter((e) => e.name === "organization.registered").at(-1)!.payload.attribution, null, "sin anuncio, avisa con null");
});

test("recordSignup guarda la cuenta con su anuncio; sin anuncio, sin UTMs (directo)", async () => {
  const { svc, rows } = servicio();
  await svc.recordSignup({ orgId: "org-1", attribution: adAttributionSchema.parse({ utmSource: "meta", utmCampaign: "lanzamiento", referrer: "https://l.instagram.com/", eventId: "e-1" }) });
  assert.equal(rows[0]!.kind, "signup");
  assert.equal(rows[0]!.orgId, "org-1");
  assert.equal(rows[0]!.utmCampaign, "lanzamiento");
  assert.equal(rows[0]!.eventId, "e-1");
  await svc.recordSignup({ orgId: "org-2", attribution: null });
  assert.equal(rows[1]!.kind, "signup");
  assert.equal(rows[1]!.utmSource, null);
  assert.equal(rows[1]!.referrer, null);
});

test("si la tabla falla, recordSignup no lanza: el alta ya está hecha", async () => {
  const svc = new MarketingService(
    { marketingConversion: { create: async () => { throw new Error("tabla caída"); } } } as any,
    {} as any,
    {} as any,
  );
  await svc.recordSignup({ orgId: "org-1", attribution: null });
});

// ── La pestaña «Publicidad» ────────────────────────────────────
function informe(rows: Row[], o: { own?: boolean; urls?: Record<string, string> } = {}) {
  const calls: Row[] = [];
  const prisma = {
    marketingConversion: {
      findMany: async (args: Row) => {
        calls.push(args);
        const since: Date = args.where.createdAt.gte;
        const inRange = rows.filter((r) => r.createdAt >= since).sort((a, b) => b.createdAt - a.createdAt);
        return args.take ? inRange.slice(0, args.take) : inRange;
      },
    },
  };
  const impl = {
    ownCrm: async () => (o.own === false ? null : OWN),
    ownDealUrls: async (ids: string[]) => new Map(ids.filter((id) => o.urls?.[id]).map((id) => [id, o.urls![id]!])),
  };
  return { svc: new MarketingService(prisma as any, {} as any, impl as any), calls };
}
const hace = (dias: number) => new Date(Date.now() - dias * 86_400_000);
const conv = (o: Row): Row => ({
  id: `c${Math.random()}`, kind: "request", orgId: null, org: null, name: "Rosa", phone: "+51987654321", email: null, company: "Sol SAC",
  businessType: null, interest: "meeting", preferredDate: null, preferredSlot: null, message: null, utmSource: null, utmMedium: null,
  utmCampaign: null, utmContent: null, utmTerm: null, fbclid: null, landingPath: "/empieza", referrer: null, firstSeenAt: null,
  crmContactId: null, crmDealId: null, eventId: null, createdAt: hace(1), ...o,
});

test("report agrupa por fuente · medio · campaña, con cuentas y solicitudes, la más grande primero", async () => {
  const { svc } = informe([
    conv({ kind: "signup", utmSource: "meta", utmMedium: "paid", utmCampaign: "lanzamiento" }),
    conv({ kind: "signup", utmSource: "meta", utmMedium: "paid", utmCampaign: "lanzamiento" }),
    conv({ kind: "request", utmSource: "meta", utmMedium: "paid", utmCampaign: "lanzamiento" }),
    conv({ kind: "request", utmSource: "meta", utmMedium: "paid", utmCampaign: "clinicas" }),
  ]);
  const r = await svc.report(30);
  assert.deepEqual(r.campaigns, [
    { source: "meta", medium: "paid", campaign: "lanzamiento", signups: 2, requests: 1 },
    { source: "meta", medium: "paid", campaign: "clinicas", signups: 0, requests: 1 },
  ]);
});

test("sin UTMs, la fuente es la web de la que venía (sin www) o «directo»", async () => {
  const { svc } = informe([
    conv({ kind: "signup", referrer: "https://www.google.com/search?q=crm" }),
    conv({ kind: "signup" }),
  ]);
  const sources = (await svc.report(30)).campaigns.map((c) => c.source).sort();
  assert.deepEqual(sources, ["directo", "google.com"]);
});

test("solo lo de los últimos N días, lo más nuevo primero, hasta 500 en la lista", async () => {
  const { svc, calls } = informe([conv({ id: "vieja", createdAt: hace(40) }), conv({ id: "nueva", createdAt: hace(1) }), conv({ id: "media", createdAt: hace(10) })]);
  const r = await svc.report(30);
  assert.deepEqual(r.conversions.map((c) => c.id), ["nueva", "media"]);
  assert.equal(r.days, 30);
  const list = calls.find((c) => c.take);
  assert.equal(list!.take, 500);
  assert.deepEqual(list!.orderBy, { createdAt: "desc" });
  assert.equal((await svc.report(7)).conversions.length, 1);
});

test("el enlace al CRM solo si la oportunidad sigue existiendo; la cuenta enlaza a su empresa", async () => {
  const { svc } = informe(
    [
      conv({ id: "con", crmDealId: "d1" }),
      conv({ id: "borrada", crmDealId: "d-borrada" }),
      conv({ id: "alta", kind: "signup", orgId: "o9", org: { id: "o9", name: "Sol SAC", slug: "sol" } }),
    ],
    { urls: { d1: "https://driony.driony.com/pipeline?id=p&deal=d1" } },
  );
  const byId = Object.fromEntries((await svc.report(30)).conversions.map((c) => [c.id, c]));
  assert.equal(byId.con!.crmUrl, "https://driony.driony.com/pipeline?id=p&deal=d1");
  assert.equal(byId.borrada!.crmUrl, null);
  assert.deepEqual(byId.alta!.org, { id: "o9", name: "Sol SAC", slug: "sol" });
});

test("crmReady dice si hay empresa propia para las solicitudes", async () => {
  assert.equal((await informe([]).svc.report(30)).crmReady, true);
  assert.equal((await informe([], { own: false }).svc.report(30)).crmReady, false);
});
