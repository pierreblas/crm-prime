/**
 * Referidos contra una base real (su propia base de pruebas): quién recomendó
 * a quién al crear la cuenta, el saldo de bienvenida, lo que ve cada empresa y
 * lo que hace el operador desde la consola.
 *
 *   npm run test:referrals --workspace=apps/api
 *
 * Necesita el contenedor crm-db: crea la base crm_referrals_test si falta y le
 * aplica las migraciones. No toca la base de desarrollo.
 */
import "reflect-metadata";
import { execSync } from "node:child_process";
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

const DB = process.env.REFERRALS_TEST_DATABASE_URL ?? "postgresql://crm:crm@localhost:5433/crm_referrals_test";
// El modo y las direcciones se leen al importar los módulos: se fijan antes.
process.env.TENANCY_MODE = "multi";
process.env.DATABASE_URL = DB;
process.env.API_PUBLIC_URL = "https://api.driony.test";
process.env.SAAS_BASE_DOMAIN = "driony.test";
process.env.JWT_ACCESS_SECRET ??= "secreto-de-prueba";
delete process.env.BILLING_CURRENCY;

type Ctx = typeof import("../src/infra/tenant/tenant.context");
let prisma: any;
let base: any;
let ctx: Ctx;
let ReferralsService: typeof import("../src/modules/referrals/referrals.service").ReferralsService;
let OrganizationService: typeof import("../src/modules/organizations/organization.service").OrganizationService;
let MarketingService: typeof import("../src/modules/marketing/marketing.service").MarketingService;
let JwtService: typeof import("@nestjs/jwt").JwtService;

/** Quien recomienda: «Ferretería Lima», con su código y dos personas. */
const A = "ref_a";
/** Una empresa sin código todavía. */
const B = "ref_b";
/** Una empresa desactivada que tenía código. */
const OFF = "ref_off";
const CODE = "K7M2QXA";

// El alta sin el paso del código de correo: aquí se prueban los referidos.
const SIN_CODIGO = { enabled: () => false } as any;

/** Cada prueba empieza con el programa encendido y los importes de fábrica. */
const ENCENDIDO = { enabled: true, welcomeCents: 500, rewardCentsPerMonth: 500 };
/** Los ajustes del programa, escritos directo en la base. */
const ajustes = (settings: unknown) =>
  base.referralSettings.upsert({ where: { id: "default" }, create: { id: "default", settings: settings as any }, update: { settings: settings as any } });

before(async () => {
  execSync("node ../../scripts/ensure-test-db.mjs crm_referrals_test", { stdio: "ignore" });
  execSync("npx prisma migrate deploy --schema prisma/schema.prisma", { env: { ...process.env, DATABASE_URL: DB }, stdio: "ignore" });
  const { PrismaClient } = await import("@prisma/client");
  const { tenantScopeExtension } = await import("../src/infra/tenant/tenant-scope");
  ctx = await import("../src/infra/tenant/tenant.context");
  ({ ReferralsService } = await import("../src/modules/referrals/referrals.service"));
  ({ OrganizationService } = await import("../src/modules/organizations/organization.service"));
  ({ MarketingService } = await import("../src/modules/marketing/marketing.service"));
  ({ JwtService } = await import("@nestjs/jwt"));
  base = new PrismaClient({ datasources: { db: { url: DB } } });
  prisma = base.$extends(tenantScopeExtension);
});

beforeEach(async () => {
  for (const t of ["referral_invites", "billing_credits", "referrals", "marketing_conversions", "billing_payments", "billing_subscriptions", "platform_audit_log", "referral_settings"]) {
    await base.$executeRawUnsafe(`DELETE FROM ${t}`);
  }
  await ajustes(ENCENDIDO);
  await base.organization.deleteMany({});
  for (const [id, slug, name, referralCode, isActive] of [
    [A, "ferreteria-lima", "Ferretería Lima", CODE, true],
    [B, "clinica-sonrisa", "Clínica Sonrisa", null, true],
    [OFF, "tienda-cerrada", "Tienda Cerrada", "B3C4D5E", false],
  ] as const) {
    await base.organization.create({ data: { id, slug, name, referralCode, isActive } });
  }
  await base.user.createMany({
    data: [
      { id: `${A}_admin`, orgId: A, email: "dueno@ferreteria.test", phone: "+51999000111", name: "Dueño", role: "ADMIN", passwordHash: "x" },
      { id: `${A}_seller`, orgId: A, email: "vendedor@ferreteria.test", phone: "+51999000333", name: "Vendedor", role: "AGENT", passwordHash: "x" },
      { id: `${B}_admin`, orgId: B, email: "ana@clinica.test", phone: "+51999000222", name: "Ana", role: "ADMIN", passwordHash: "x" },
    ],
  });
});

after(async () => {
  await base?.$disconnect();
});

const tenant = { orgId: () => ctx.currentOrgId()! } as any;
const referrals = () => new ReferralsService(prisma, tenant);
const balance = async (orgId: string): Promise<number> => (await base.billingCredit.aggregate({ where: { orgId }, _sum: { cents: true } }))._sum.cents ?? 0;
let altas = 0;
const alta = (o: Record<string, unknown> = {}) => {
  const n = ++altas;
  return { companyName: `Estudio Rojas ${n}`, slug: `estudio-rojas-${n}-${Date.now().toString(36)}`, adminName: "Luis", adminEmail: `luis${n}@estudio.test`, adminPhone: `+5198700${String(1000 + n)}`, password: "clave-larga-123", ...o };
};
const orgs = (p: any = prisma) => new OrganizationService(p, new JwtService({ secret: process.env.JWT_ACCESS_SECRET }), SIN_CODIGO, undefined, new ReferralsService(p, tenant));

// ── El código y a quién lleva ───────────────────────────────

test("resolveForSignup: un código válido lleva a quien recomienda, también en minúsculas y con espacios", async () => {
  const r = await referrals().resolveForSignup(" k7m2qxa ", { email: "nueva@empresa.test", phone: "+51987000001" });
  assert.deepEqual(r, { referrerOrgId: A, code: CODE, welcomeCents: 500 });
});

test("resolveForSignup: código inexistente, raro o de una empresa desactivada: null, sin lanzar", async () => {
  const quien = { email: "nueva@empresa.test", phone: "+51987000001" };
  for (const code of ["ZZZZZZZ", "../../x", "x".repeat(40), "K7M2Q🙂A", "", undefined, null, 12, "B3C4D5E"]) {
    assert.equal(await referrals().resolveForSignup(code, quien), null, `«${String(code)}» no lleva a nadie`);
  }
});

test("resolveForSignup: no vale recomendarse a sí mismo, ni con el correo ni con el WhatsApp de alguien de la empresa", async () => {
  const s = referrals();
  assert.equal(await s.resolveForSignup(CODE, { email: "DUENO@Ferreteria.test", phone: "+51987000001" }), null, "el correo del administrador, en mayúsculas");
  assert.equal(await s.resolveForSignup(CODE, { email: "otra@empresa.test", phone: "+51999000111" }), null, "su WhatsApp");
  assert.equal(await s.resolveForSignup(CODE, { email: "vendedor@ferreteria.test", phone: "+51987000001" }), null, "el correo de un vendedor suyo");
  assert.deepEqual(await s.resolveForSignup(CODE, { email: "otra@empresa.test", phone: null }), { referrerOrgId: A, code: CODE, welcomeCents: 500 }, "sin teléfono, basta que el correo sea de otro");
});

test("resolveForSignup: si la base falla, el alta sigue sin referido", async () => {
  const roto = new Proxy(prisma, {
    get(t, k, r) {
      if (k === "organization") return { findFirst: async () => { throw new Error("base caída"); }, findUnique: async () => { throw new Error("base caída"); } };
      return Reflect.get(t, k, r);
    },
  });
  assert.equal(await new ReferralsService(roto, tenant).resolveForSignup(CODE, { email: "nueva@empresa.test", phone: null }), null);
});

test("ensureCode: crea el código una vez y lo conserva", async () => {
  const s = referrals();
  const { normalizeReferralCode } = await import("@crm/shared");
  const first = await s.ensureCode(B);
  assert.equal(normalizeReferralCode(first), first, "tiene forma de código");
  assert.equal(await s.ensureCode(B), first);
  assert.equal((await base.organization.findUnique({ where: { id: B } })).referralCode, first);
  assert.equal(await s.ensureCode(A), CODE, "la que ya tenía, lo conserva");
});

test("lookup: la empresa activa de un código, o null", async () => {
  const s = referrals();
  assert.deepEqual(await s.lookup("k7m2qxa"), { orgId: A, name: "Ferretería Lima", welcomeCents: 500 });
  assert.equal(await s.lookup("B3C4D5E"), null, "desactivada");
  assert.equal(await s.lookup("../x"), null);
});

// ── El alta ─────────────────────────────────────────────────

test("alta con código: queda quién la recomendó y USD 5 de saldo de bienvenida", async () => {
  const datos = alta({ referralCode: "k7m2qxa" });
  await orgs().register(datos as any, "10.0.0.1");
  const nueva = await base.organization.findUnique({ where: { slug: datos.slug } });
  const filas = await base.referral.findMany({});
  assert.deepEqual(filas.map((f: any) => [f.referrerOrgId, f.referredOrgId, f.code, f.byOperator, f.firstPaidAt]), [[A, nueva.id, CODE, null, null]]);
  const saldo = await base.billingCredit.findMany({ where: { orgId: nueva.id } });
  assert.deepEqual(saldo.map((c: any) => [c.kind, c.cents, c.referralId]), [["welcome", 500, filas[0].id]]);
  assert.equal(await balance(A), 0, "quien recomienda no gana nada hasta que el referido pague");
});

test("alta con un código que no vale: la cuenta se crea igual, sin referido ni saldo", async () => {
  for (const referralCode of ["ZZZZZZZ", "../../x", "B3C4D5E"]) {
    const datos = alta({ referralCode });
    await orgs().register(datos as any, "10.0.0.2");
    assert.ok(await base.organization.findUnique({ where: { slug: datos.slug } }), `con «${referralCode}» se crea`);
  }
  assert.equal(await base.referral.count(), 0);
  assert.equal(await base.billingCredit.count(), 0);
});

test("alta sin código: como siempre", async () => {
  const datos = alta();
  await orgs().register(datos as any, "10.0.0.3");
  assert.ok(await base.organization.findUnique({ where: { slug: datos.slug } }));
  assert.equal(await base.referral.count(), 0);
  assert.equal(await base.billingCredit.count(), 0);
});

test("alta de alguien de la propia empresa con su enlace: se crea, pero no cuenta como referido", async () => {
  const datos = alta({ referralCode: CODE, adminEmail: "dueno@ferreteria.test" });
  await orgs().register(datos as any, "10.0.0.4");
  assert.ok(await base.organization.findUnique({ where: { slug: datos.slug } }));
  assert.equal(await base.referral.count(), 0);
  assert.equal(await base.billingCredit.count(), 0);
});

test("el referido se guarda con la cuenta o no se guarda la cuenta: nunca se pierde en silencio", async () => {
  // La base rechaza la fila del referido dentro de la transacción del alta.
  const roto = new Proxy(prisma, {
    get(t, k, r) {
      if (k !== "$transaction") return Reflect.get(t, k, r);
      return (fn: any, ...rest: any[]) =>
        t.$transaction(
          (tx: any) =>
            fn(
              new Proxy(tx, {
                get(tt, kk, rr) {
                  if (kk === "referral") return { create: async () => { throw new Error("no se pudo guardar el referido"); } };
                  return Reflect.get(tt, kk, rr);
                },
              }),
            ),
          ...rest,
        );
    },
  });
  const datos = alta({ referralCode: CODE });
  await assert.rejects(orgs(roto).register(datos as any, "10.0.0.5"), /no se pudo guardar el referido/);
  assert.equal(await base.organization.findUnique({ where: { slug: datos.slug } }), null, "la cuenta no queda a medias");
  assert.equal(await base.referral.count(), 0);
  assert.equal(await base.billingCredit.count(), 0);
});

// ── La solicitud de /empieza ────────────────────────────────

test("solicitud de /empieza de alguien recomendado: guarda quién lo recomendó, sin dar saldo", async () => {
  const sinCrm = { ownCrm: async () => null, ownDealUrls: async () => new Map<string, string>() } as any;
  const marketing = new MarketingService(prisma, {} as any, sinCrm, referrals());
  const { marketingRequestSchema } = await import("@crm/shared");
  const entrada = marketingRequestSchema.parse({ name: "Rosa Quispe", phone: "+51 987 654 321", company: "Sol SAC", interest: "implementation", referralCode: " k7m2qxa " });
  await marketing.createRequest(entrada);
  const fila = await base.marketingConversion.findFirst({ where: { kind: "request" } });
  assert.deepEqual([fila.referralCode, fila.referrerOrgId], [CODE, A]);

  const sinReferido = marketingRequestSchema.parse({ name: "Luis Rojas", phone: "+51 987 654 000", company: "Rojas SAC", interest: "meeting", referralCode: "ZZZZZZZ" });
  await marketing.createRequest(sinReferido);

  const r = await marketing.report(7);
  const porEmpresa = Object.fromEntries(r.conversions.map((c) => [c.company, c.referredBy]));
  assert.deepEqual(porEmpresa, { "Sol SAC": { id: A, name: "Ferretería Lima" }, "Rojas SAC": null });
  assert.equal(await base.billingCredit.count(), 0, "una solicitud no da saldo");
  assert.equal(await base.referral.count(), 0, "ni cuenta como referido hasta que el operador lo ponga");
});

// ── Lo que ve la empresa ────────────────────────────────────

const DAY = 86_400_000;
/** El cobro en línea activo, que es cuando el programa existe. */
const billingOn = { enabled: () => true, currency: () => "USD" } as any;
const conCobro = () => new ReferralsService(prisma, tenant, billingOn);
const suscripcion = (orgId: string, status: string) =>
  base.billingSubscription.create({
    data: { orgId, gateway: "fake", plan: "pro", period: "month", status, periodStart: new Date(Date.now() - 30 * DAY), periodEnd: new Date(Date.now() + (status === "ended" ? -1 : 30) * DAY) },
  });

test("state: el enlace, el saldo, lo ganado y los referidos con solo nombre, fecha y estado", async () => {
  const r = await base.referral.create({ data: { referrerOrgId: A, referredOrgId: B, code: CODE, firstPaidAt: new Date() } });
  await suscripcion(B, "active");
  await base.billingCredit.createMany({
    data: [
      { orgId: A, kind: "reward", cents: 500, referralId: r.id, paymentId: "p1" },
      { orgId: A, kind: "reward", cents: 500, referralId: r.id, paymentId: "p2" },
      { orgId: A, kind: "applied", cents: -300, paymentId: "p3" },
    ],
  });
  const st = await ctx.runInOrg(A, () => conCobro().state());
  const { referrals: lista, ...resto } = st;
  assert.deepEqual(resto, { enabled: true, code: CODE, url: "https://driony.test/?ref=K7M2QXA", codeIsCustom: false, oldCodes: [], retiredCodes: [], codesLeft: 4, currency: "USD", welcomeOfferCents: 500, rewardCentsPerMonth: 500, balanceCents: 700, earnedCents: 1000, welcomeCents: 0, emailInvites: false, invitesLeftToday: 20, invitesSent: 0 });
  assert.equal(lista.length, 1);
  assert.deepEqual(Object.keys(lista[0]!).sort(), ["name", "since", "status"], "del referido, nada más que esto");
  assert.deepEqual([lista[0]!.name, lista[0]!.status], ["Clínica Sonrisa", "paying"]);
  assert.equal(lista[0]!.since, r.createdAt.toISOString());
});

test("state: una empresa no ve los referidos de otra, y la que llegó recomendada ve su bienvenida", async () => {
  const r = await base.referral.create({ data: { referrerOrgId: A, referredOrgId: B, code: CODE } });
  await base.billingCredit.create({ data: { orgId: B, kind: "welcome", cents: 500, referralId: r.id } });
  const st = await ctx.runInOrg(B, () => conCobro().state());
  assert.deepEqual(st.referrals, [], "Clínica Sonrisa no recomendó a nadie");
  assert.deepEqual([st.balanceCents, st.earnedCents, st.welcomeCents], [500, 0, 500]);
  const { normalizeReferralCode } = await import("@crm/shared");
  assert.equal(normalizeReferralCode(st.code), st.code, "se le crea su código al entrar");
  assert.equal(st.url, `https://driony.test/?ref=${st.code}`);
});

test("state: en prueba, pagando, dejó de pagar y en Gratis", async () => {
  const estados: Record<string, { trialEndsAt?: Date; sub?: string; firstPaidAt?: Date }> = {
    "En prueba": { trialEndsAt: new Date(Date.now() + 5 * DAY) },
    Pagando: { sub: "active", firstPaidAt: new Date() },
    "En la gracia": { sub: "past_due", firstPaidAt: new Date() },
    "Dejó de pagar": { sub: "ended", firstPaidAt: new Date() },
    "En Gratis": { trialEndsAt: new Date(Date.now() - 5 * DAY) },
  };
  let n = 0;
  for (const [name, e] of Object.entries(estados)) {
    const id = `ref_x${++n}`;
    await base.organization.create({ data: { id, slug: `referida-${n}`, name, trialEndsAt: e.trialEndsAt ?? null } });
    await base.referral.create({ data: { referrerOrgId: A, referredOrgId: id, code: CODE, firstPaidAt: e.firstPaidAt ?? null } });
    if (e.sub) await suscripcion(id, e.sub);
  }
  const st = await ctx.runInOrg(A, () => conCobro().state());
  assert.deepEqual(Object.fromEntries(st.referrals.map((r) => [r.name, r.status])), {
    "En prueba": "trial",
    Pagando: "paying",
    "En la gracia": "paying",
    "Dejó de pagar": "stopped",
    "En Gratis": "free",
  });
});

test("state: sin cobro en línea el programa no existe, y no se crea ningún código", async () => {
  const off = new ReferralsService(prisma, tenant, { enabled: () => false, currency: () => "USD" } as any);
  const st = await ctx.runInOrg(B, () => off.state());
  assert.deepEqual(st, { enabled: false, code: null, url: null, codeIsCustom: false, oldCodes: [], retiredCodes: [], codesLeft: 0, currency: "USD", welcomeOfferCents: 500, rewardCentsPerMonth: 500, balanceCents: 0, earnedCents: 0, welcomeCents: 0, referrals: [], emailInvites: false, invitesLeftToday: 0, invitesSent: 0 });
  assert.equal((await base.organization.findUnique({ where: { id: B } })).referralCode, null);
});

test("la ruta pública de un código da solo el nombre de quien recomienda y la bienvenida que se ofrece", async () => {
  const { ReferralsController } = await import("../src/modules/referrals/referrals.controller");
  const c = new ReferralsController(conCobro());
  const desde = (ip: string) => ({ ip }) as any;
  assert.deepEqual(await c.byCode("k7m2qxa", desde("10.0.0.1")), { name: "Ferretería Lima", welcomeCents: 500, currency: "USD" });
  for (const code of ["ZZZZZZZ", "B3C4D5E", "../x"]) {
    await assert.rejects(c.byCode(code, desde("10.0.0.1")), (e: any) => e.getStatus?.() === 404, `«${code}» no existe`);
  }
});

test("la ruta pública frena a quien prueba muchos códigos que no existen, sin frenar los aciertos ni a los demás", async () => {
  const { ReferralsController } = await import("../src/modules/referrals/referrals.controller");
  const c = new ReferralsController(conCobro());
  const curioso = { ip: "10.0.0.9" } as any;
  for (let i = 0; i < 60; i++) await assert.rejects(c.byCode(`NOEXISTE${i}`, curioso), (e: any) => e.getStatus?.() === 404);
  await assert.rejects(c.byCode("OTROMAS", curioso), (e: any) => e.getStatus?.() === 429, "al intento 61 tiene que esperar");
  await assert.rejects(c.byCode("k7m2qxa", curioso), (e: any) => e.getStatus?.() === 429, "tampoco un acierto, mientras espera");
  assert.deepEqual(await c.byCode("k7m2qxa", { ip: "10.0.0.2" } as any), { name: "Ferretería Lima", welcomeCents: 500, currency: "USD" }, "otra dirección sigue igual");
  // Muchos aciertos seguidos (la web preguntando por sus visitas) no cuentan.
  for (let i = 0; i < 80; i++) await c.byCode("k7m2qxa", { ip: "10.0.0.3" } as any);
});

// ── Los ajustes del programa: encendido e importes ──────────

/** Una empresa paga un mes de Pro por enlace, con la pasarela simulada. */
const pagaPro = async (orgId: string) => {
  const { BillingService } = await import("../src/modules/billing/billing.service");
  const { FakeGateway } = await import("../src/modules/billing/gateway/fake.gateway");
  const fake = new FakeGateway("https://api.driony.test/api/v1/billing/gateway/fake");
  const billing = new BillingService(prisma, tenant, fake);
  const r = await ctx.runInOrg(orgId, () => billing.startCheckout({ kind: "plan", plan: "pro", period: "month", method: "link" }, `${orgId}_admin`));
  const token = new URL((r as any).url).searchParams.get("token")!;
  fake.payCheckout(token);
  await billing.confirm(token);
};

test("sin ajustes guardados el programa está apagado: el código no lleva a nadie y el alta no deja referido ni saldo", async () => {
  await base.referralSettings.deleteMany({});
  const s = conCobro();
  assert.equal(await s.lookup(CODE), null);
  assert.equal(await s.resolveForSignup(CODE, { email: "nueva@empresa.test", phone: null }), null);
  const { ReferralsController } = await import("../src/modules/referrals/referrals.controller");
  await assert.rejects(new ReferralsController(s).byCode(CODE), (e: any) => e.getStatus?.() === 404, "sin franja para quien llega con un enlace");

  const datos = alta({ referralCode: CODE });
  await orgs().register(datos as any, "10.0.1.1");
  assert.ok(await base.organization.findUnique({ where: { slug: datos.slug } }), "la cuenta se crea igual");
  assert.equal(await base.referral.count(), 0);
  assert.equal(await base.billingCredit.count(), 0);

  const st = await ctx.runInOrg(B, () => s.state());
  assert.deepEqual([st.enabled, st.code, st.url], [false, null, null]);
  assert.equal((await base.organization.findUnique({ where: { id: B } })).referralCode, null, "apagado no se crea ningún código");
});

test("los ajustes: se guardan con quién y cuándo, quedan en el diario y la pestaña los trae", async () => {
  await base.referralSettings.deleteMany({});
  const s = conCobro();
  const { DEFAULT_REFERRAL_SETTINGS } = await import("@crm/shared");
  assert.deepEqual(await s.program(), { available: true, settings: DEFAULT_REFERRAL_SETTINGS, updatedBy: null, updatedAt: null }, "sin guardar nada: los de fábrica");
  assert.equal((await referrals().program()).available, false, "sin cobro en línea el servidor no puede ofrecerlo");

  const nuevos = { enabled: true, welcomeCents: 1000, rewardCentsPerMonth: 750 };
  const guardado = await s.updateSettings(nuevos, OP);
  assert.deepEqual([guardado.available, guardado.settings, guardado.updatedBy], [true, nuevos, OP]);
  assert.ok(Math.abs(new Date(guardado.updatedAt!).getTime() - Date.now()) < 60_000, "con la hora de ahora");
  assert.deepEqual((await s.report()).program, guardado, "la pestaña «Referidos» trae los mismos");
  assert.deepEqual(
    (await diario()).map((d: any) => [d.actorEmail, d.action, d.orgId, d.details.from, d.details.to]),
    [[OP, "referral_settings_changed", null, DEFAULT_REFERRAL_SETTINGS, nuevos]],
  );

  await s.updateSettings(nuevos, OP);
  assert.equal((await diario()).length, 1, "guardar lo mismo no deja otra línea en el diario");

  // Unos ajustes guardados que ya no validan no rompen nada: valen los de fábrica (apagado).
  await ajustes({ enabled: "sí", welcomeCents: -5 });
  assert.deepEqual((await s.program()).settings, DEFAULT_REFERRAL_SETTINGS);
  assert.equal(await s.lookup(CODE), null);
});

test("con otros importes: la bienvenida de un alta nueva y el premio de un pago usan los de ahora, y lo ya dado no cambia", async () => {
  const s = conCobro();
  // Clínica Sonrisa llegó recomendada con los importes de antes.
  const r = await base.referral.create({ data: { referrerOrgId: A, referredOrgId: B, code: CODE } });
  await base.billingCredit.create({ data: { orgId: B, kind: "welcome", cents: 500, referralId: r.id, createdBy: "system" } });

  await s.updateSettings({ enabled: true, welcomeCents: 1000, rewardCentsPerMonth: 750 }, OP);
  assert.equal(await balance(B), 500, "su bienvenida sigue siendo la que recibió");

  const datos = alta({ referralCode: CODE });
  await orgs().register(datos as any, "10.0.1.2");
  const nueva = await base.organization.findUnique({ where: { slug: datos.slug } });
  assert.equal(await balance(nueva.id), 1000, "quien llega ahora recibe la bienvenida nueva");

  await pagaPro(B);
  assert.equal(await balance(A), 750, "y el pago de un referido da el premio nuevo");

  const st = await ctx.runInOrg(A, () => s.state());
  assert.deepEqual([st.welcomeOfferCents, st.rewardCentsPerMonth], [1000, 750], "la empresa ve lo que se ofrece hoy");
  const { ReferralsController } = await import("../src/modules/referrals/referrals.controller");
  assert.equal((await new ReferralsController(s).byCode(CODE)).welcomeCents, 1000, "y quien llega con el enlace, también");
});

test("apagado con referidos que ya existen: sin enlace ni referidos nuevos, pero se ve el saldo y sus pagos siguen dando premio", async () => {
  const s = conCobro();
  const r = await base.referral.create({ data: { referrerOrgId: A, referredOrgId: B, code: CODE, firstPaidAt: new Date() } });
  await base.billingCredit.create({ data: { orgId: A, kind: "reward", cents: 500, referralId: r.id, paymentId: "p_antes", createdBy: "system" } });
  await s.updateSettings({ ...ENCENDIDO, enabled: false }, OP);

  const st = await ctx.runInOrg(A, () => s.state());
  assert.deepEqual([st.enabled, st.code, st.url], [false, null, null], "no hay enlace que compartir");
  assert.deepEqual([st.balanceCents, st.earnedCents, st.referrals.map((x) => x.name)], [500, 500, ["Clínica Sonrisa"]], "su saldo y sus referidos siguen a la vista");

  const datos = alta({ referralCode: CODE });
  await orgs().register(datos as any, "10.0.1.3");
  assert.equal(await base.referral.count(), 1, "no entra ningún referido nuevo");

  await pagaPro(B);
  assert.equal(await balance(A), 1000, "el referido que ya existía sigue dando premio");
});

// ── La consola del operador ─────────────────────────────────

const OP = "operador@driony.test";
const diario = () => base.platformAuditLog.findMany({ orderBy: { createdAt: "asc" } });

test("ajustar saldo: suma y resta con su nota, y queda en el diario con quién lo hizo", async () => {
  const s = conCobro();
  assert.equal((await s.adjustCredit(A, { cents: 1500, note: "Regalo por la feria" }, OP)).balanceCents, 1500);
  const ficha = await s.adjustCredit(A, { cents: -500, note: "Corrección" }, OP);
  assert.equal(ficha.balanceCents, 1000);
  assert.deepEqual(
    ficha.movements.map((m) => [m.kind, m.cents, m.note, m.createdBy]),
    [
      ["adjust", -500, "Corrección", OP],
      ["adjust", 1500, "Regalo por la feria", OP],
    ],
    "lo más nuevo primero",
  );
  assert.deepEqual(
    (await diario()).map((d: any) => [d.actorEmail, d.action, d.orgId, d.details.cents, d.details.note, d.details.balanceCents]),
    [
      [OP, "credit_adjusted", A, 1500, "Regalo por la feria", 1500],
      [OP, "credit_adjusted", A, -500, "Corrección", 1000],
    ],
  );
});

test("ajustar saldo: no puede quedar en negativo, y una empresa que no existe no se ajusta", async () => {
  const s = conCobro();
  await s.adjustCredit(A, { cents: 1500, note: "Regalo" }, OP);
  await assert.rejects(s.adjustCredit(A, { cents: -2000, note: "De más" }, OP), (e: any) => e.getStatus?.() === 400 && /no puede quedar en negativo/.test(e.message));
  assert.equal(await balance(A), 1500, "el saldo no cambió");
  assert.equal((await diario()).length, 1, "ni quedó en el diario");
  await assert.rejects(s.adjustCredit("no_existe", { cents: 500, note: "Nada" }, OP), (e: any) => e.getStatus?.() === 404);
  assert.equal((await s.adjustCredit(A, { cents: -1500, note: "Todo" }, OP)).balanceCents, 0, "dejarlo en cero sí se puede");
});

test("poner un referido a mano: sin saldo de bienvenida, queda quién lo puso y sus pagos siguientes dan premio", async () => {
  const s = conCobro();
  const ficha = await s.setReferrer(B, A, OP);
  assert.deepEqual(ficha.referredBy, { id: A, name: "Ferretería Lima", byOperator: true });
  assert.equal(await base.billingCredit.count(), 0, "ponerlo a mano no da bienvenida");
  const fila = await base.referral.findUnique({ where: { referredOrgId: B } });
  assert.deepEqual([fila.referrerOrgId, fila.code, fila.byOperator], [A, CODE, OP]);
  assert.deepEqual((await diario()).map((d: any) => [d.action, d.orgId, d.details.referrerOrgId]), [["referrer_set", B, A]]);

  // Clínica Sonrisa paga su plan: Ferretería Lima gana su saldo.
  const { BillingService } = await import("../src/modules/billing/billing.service");
  const { FakeGateway } = await import("../src/modules/billing/gateway/fake.gateway");
  const fake = new FakeGateway("https://api.driony.test/api/v1/billing/gateway/fake");
  const billing = new BillingService(prisma, tenant, fake);
  const r = await ctx.runInOrg(B, () => billing.startCheckout({ kind: "plan", plan: "pro", period: "month", method: "link" }, `${B}_admin`));
  const token = new URL((r as any).url).searchParams.get("token")!;
  fake.payCheckout(token);
  await billing.confirm(token);
  assert.equal(await balance(A), 500);
  assert.equal((await s.forOperator(A)).movements[0]!.otherOrgName, "Clínica Sonrisa");
});

test("no se puede recomendar a sí misma, ni cambiar un referido sin quitarlo, ni recomendarse dos empresas entre sí", async () => {
  const s = conCobro();
  const es400 = (re: RegExp) => (e: any) => e.getStatus?.() === 400 && re.test(e.message);
  await assert.rejects(s.setReferrer(A, A, OP), es400(/a sí misma/));
  await assert.rejects(s.setReferrer(B, "no_existe", OP), (e: any) => e.getStatus?.() === 404);
  await assert.rejects(s.setReferrer("no_existe", A, OP), (e: any) => e.getStatus?.() === 404);
  await s.setReferrer(B, A, OP);
  await assert.rejects(s.setReferrer(B, OFF, OP), es400(/quítalo antes/));
  await assert.rejects(s.setReferrer(A, B, OP), es400(/entre sí/));
  assert.equal(await base.referral.count(), 1);
});

test("quitar un referido no toca el saldo ya ganado, y quitar el que no hay no hace nada", async () => {
  const s = conCobro();
  const r = await base.referral.create({ data: { referrerOrgId: A, referredOrgId: B, code: CODE } });
  await base.billingCredit.create({ data: { orgId: A, kind: "reward", cents: 500, referralId: r.id, paymentId: "p1" } });
  const ficha = await s.setReferrer(B, null, OP);
  assert.equal(ficha.referredBy, null);
  assert.equal(await base.referral.count(), 0);
  assert.equal(await balance(A), 500);
  assert.deepEqual((await diario()).map((d: any) => [d.action, d.orgId, d.details.referrerOrgId]), [["referrer_removed", B, A]]);
  await s.setReferrer(B, null, OP);
  assert.equal((await diario()).length, 1);
});

test("forOperator: el enlace, quién la recomendó, a cuántas recomendó, el saldo y cada movimiento con la otra empresa", async () => {
  const s = conCobro();
  const r = await base.referral.create({ data: { referrerOrgId: A, referredOrgId: B, code: CODE } });
  await base.billingCredit.create({ data: { orgId: B, kind: "welcome", cents: 500, referralId: r.id, createdBy: "system" } });
  await base.billingCredit.create({ data: { orgId: A, kind: "reward", cents: 500, referralId: r.id, paymentId: "pago_b", createdBy: "system" } });

  const a = await s.forOperator(A);
  assert.deepEqual([a.code, a.url, a.referredBy, a.referredCount, a.balanceCents, a.currency], [CODE, "https://driony.test/?ref=K7M2QXA", null, 1, 500, "USD"]);
  assert.deepEqual(a.movements.map((m) => [m.kind, m.cents, m.otherOrgName, m.paymentId]), [["reward", 500, "Clínica Sonrisa", "pago_b"]]);

  const b = await s.forOperator(B);
  assert.deepEqual([b.code, b.url, b.referredCount, b.balanceCents], [null, null, 0, 500], "ver la ficha no le crea un código");
  assert.deepEqual(b.referredBy, { id: A, name: "Ferretería Lima", byOperator: false });
  assert.deepEqual(b.movements.map((m) => [m.kind, m.cents, m.otherOrgName]), [["welcome", 500, "Ferretería Lima"]]);
  await assert.rejects(s.forOperator("no_existe"), (e: any) => e.getStatus?.() === 404);
});

test("report: los totales del mes y una fila por referido con lo que le generó a quien lo recomendó", async () => {
  const s = conCobro();
  const now = new Date();
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
  await base.organization.create({ data: { id: "ref_c", slug: "estudio-rojas", name: "Estudio Rojas", trialEndsAt: new Date(Date.now() + 5 * DAY) } });
  const rb = await base.referral.create({ data: { referrerOrgId: A, referredOrgId: B, code: CODE, firstPaidAt: lastMonth, createdAt: lastMonth } });
  const rc = await base.referral.create({ data: { referrerOrgId: A, referredOrgId: "ref_c", code: CODE, byOperator: OP } });
  await suscripcion(B, "active");
  await base.organization.update({ where: { id: B }, data: { plan: "pro" } });
  await base.billingCredit.createMany({
    data: [
      { orgId: A, kind: "reward", cents: 500, referralId: rb.id, paymentId: "p_viejo", createdAt: lastMonth },
      { orgId: A, kind: "reward", cents: 500, referralId: rb.id, paymentId: "p_nuevo" },
      { orgId: "ref_c", kind: "welcome", cents: 500, referralId: rc.id },
      { orgId: A, kind: "applied", cents: -300, paymentId: "p_a" },
    ],
  });
  await base.billingPayment.create({
    data: { id: "p_a", orgId: A, gateway: "fake", kind: "plan", reason: "renewal", plan: "starter", period: "month", amountCents: 1600, listCents: 1900, creditCents: 300, currency: "USD", status: "paid", method: "checkout", paidAt: now },
  });
  // Un pago con saldo que no se completó no cuenta como descontado.
  await base.billingPayment.create({
    data: { id: "p_x", orgId: A, gateway: "fake", kind: "plan", reason: "renewal", plan: "starter", period: "month", amountCents: 1600, listCents: 1900, creditCents: 300, currency: "USD", status: "canceled", method: "checkout" },
  });

  const r = await s.report();
  assert.deepEqual(r.totals, { referrals: 2, paying: 1, rewardedMonthCents: 1000, appliedMonthCents: 300, unusedCents: 1200 });
  assert.equal(r.currency, "USD");
  assert.deepEqual(
    r.rows.map((x) => [x.referrer.name, x.referred.name, x.status, x.plan, x.generatedCents, x.byOperator]),
    [
      ["Ferretería Lima", "Estudio Rojas", "trial", "free", 0, true],
      ["Ferretería Lima", "Clínica Sonrisa", "paying", "pro", 1000, false],
    ],
    "lo más nuevo primero",
  );
});

// ── Invitar por correo ──────────────────────────────────────

/** Un correo del sistema de mentira: guarda lo que sale y falla con las direcciones que se le digan. */
const buzon = (falla: RegExp | null = null) => {
  const sent: { to: string; subject: string; text: string; html: string }[] = [];
  const mailer = {
    enabled: () => true,
    send: async (m: any) => {
      if (falla?.test(m.to)) throw new Error("SMTP caído");
      sent.push(m);
    },
  } as any;
  return { sent, mailer };
};
const conCorreo = (mailer: any, billing: any = billingOn) => new ReferralsService(prisma, tenant, billing, mailer);
const invitadas = async (orgId: string): Promise<string[]> => (await base.referralInvite.findMany({ where: { orgId }, orderBy: { email: "asc" } })).map((i: any) => i.email);
const es400 = (re: RegExp) => (e: any) => e.getStatus?.() === 400 && re.test(e.message);

test("invite: manda a cada dirección el enlace de la empresa, dice quién invita y lo deja apuntado", async () => {
  const { sent, mailer } = buzon();
  const r = await ctx.runInOrg(A, () => conCorreo(mailer).invite({ emails: ["ana@clinica.test", "luis@estudio.test"] }, `${A}_admin`));
  assert.deepEqual(r, { sent: ["ana@clinica.test", "luis@estudio.test"], skipped: [], leftToday: 18 });
  assert.deepEqual(sent.map((m) => m.to).sort(), ["ana@clinica.test", "luis@estudio.test"]);
  for (const m of sent) {
    assert.equal(m.subject, "Ferretería Lima te recomienda Driony");
    assert.match(m.text, /https:\/\/driony\.test\/\?ref=K7M2QXA/, "su enlace");
    assert.match(m.text, /USD 5 menos/, "la bienvenida de hoy");
    assert.match(m.text, /alguien de Ferretería Lima escribió tu dirección/, "de qué empresa viene");
    assert.doesNotMatch(m.text + m.html, /dueno@ferreteria\.test/, "sin el correo de quien invita");
  }
  const filas = await base.referralInvite.findMany({ where: { orgId: A }, orderBy: { email: "asc" } });
  assert.deepEqual(filas.map((f: any) => [f.email, f.sentById]), [["ana@clinica.test", `${A}_admin`], ["luis@estudio.test", `${A}_admin`]]);
});

test("invite: usa los importes de hoy, crea el código si la empresa no tenía y respeta el idioma", async () => {
  await ajustes({ enabled: true, welcomeCents: 1000, rewardCentsPerMonth: 500 });
  const { sent, mailer } = buzon();
  await ctx.runInOrg(B, () => conCorreo(mailer).invite({ emails: ["socio@taller.test"], locale: "en" }, `${B}_admin`));
  const code = (await base.organization.findUnique({ where: { id: B } })).referralCode;
  assert.ok(code, "se le crea el código al invitar");
  assert.equal(sent[0]!.subject, "Clínica Sonrisa recommends Driony");
  assert.match(sent[0]!.text, new RegExp(`\\?ref=${code}`));
  assert.match(sent[0]!.text, /USD 10 off/);
});

test("invite: a una misma dirección no se la invita dos veces, ni a alguien del propio equipo", async () => {
  const { sent, mailer } = buzon();
  const s = conCorreo(mailer);
  await ctx.runInOrg(A, () => s.invite({ emails: ["ana@clinica.test"] }, `${A}_admin`));
  const r = await ctx.runInOrg(A, () => s.invite({ emails: ["ana@clinica.test", "Vendedor@Ferreteria.test", "nueva@tienda.test", "nueva@tienda.test"] }, `${A}_admin`));
  assert.deepEqual(r.sent, ["nueva@tienda.test"]);
  assert.deepEqual(r.skipped, [
    { email: "ana@clinica.test", reason: "already" },
    { email: "vendedor@ferreteria.test", reason: "team" },
  ]);
  assert.equal(r.leftToday, 18);
  assert.deepEqual(sent.map((m) => m.to), ["ana@clinica.test", "nueva@tienda.test"], "ni un correo de más");
  // Para otra empresa, ana es de su propio equipo; cada una lleva las suyas.
  const b = await ctx.runInOrg(B, () => s.invite({ emails: ["ana@clinica.test", "socio@taller.test"] }, `${B}_admin`));
  assert.deepEqual([b.sent, b.skipped], [["socio@taller.test"], [{ email: "ana@clinica.test", reason: "team" }]], "ana es de la propia Clínica Sonrisa");
});

test("invite: las variantes de un mismo buzón (+etiqueta, puntos de Gmail) son la misma dirección", async () => {
  const { sent, mailer } = buzon();
  const s = conCorreo(mailer);
  await ctx.runInOrg(A, () => s.invite({ emails: ["victima@gmail.com"] }, `${A}_admin`));
  const r = await ctx.runInOrg(A, () =>
    s.invite({ emails: ["victima+1@gmail.com", "v.ictima@gmail.com", "v.i.c.t.i.m.a+x@googlemail.com", "otra+1@x.test", "otra+2@x.test", "dueno+yo@ferreteria.test"] }, `${A}_admin`),
  );
  assert.deepEqual(r.sent, ["otra+1@x.test"], "se le escribe a la dirección tal como se escribió");
  assert.deepEqual(r.skipped, [
    { email: "victima+1@gmail.com", reason: "already" },
    { email: "v.ictima@gmail.com", reason: "already" },
    { email: "v.i.c.t.i.m.a+x@googlemail.com", reason: "already" },
    { email: "otra+2@x.test", reason: "already" },
    { email: "dueno+yo@ferreteria.test", reason: "team" },
  ]);
  assert.deepEqual(sent.map((m) => m.to), ["victima@gmail.com", "otra+1@x.test"], "un correo por buzón");
  assert.deepEqual(await invitadas(A), ["otra@x.test", "victima@gmail.com"], "se apunta el buzón, no la variante");
});

test("invite: a un mismo buzón le llega como mucho una invitación a Driony por semana, la mande la empresa que la mande", async () => {
  const hace = (dias: number) => new Date(Date.now() - dias * DAY);
  await base.referralInvite.createMany({
    data: [
      { orgId: B, email: "reciente@x.test", createdAt: hace(2) },
      { orgId: B, email: "antigua@x.test", createdAt: hace(8) },
    ],
  });
  const { sent, mailer } = buzon();
  const r = await ctx.runInOrg(A, () => conCorreo(mailer).invite({ emails: ["reciente+a@x.test", "antigua@x.test"] }, `${A}_admin`));
  assert.deepEqual(r, { sent: ["antigua@x.test"], skipped: [{ email: "reciente+a@x.test", reason: "recent" }], leftToday: 19 });
  assert.deepEqual(sent.map((m) => m.to), ["antigua@x.test"]);
  assert.deepEqual(await invitadas(A), ["antigua@x.test"], "la que no salió no gasta su cupo ni queda apuntada");
});

test("invite: 20 por empresa cada 24 horas; las de antes no cuentan y cada empresa tiene su cupo", async () => {
  const hace = (h: number) => new Date(Date.now() - h * 3_600_000);
  await base.referralInvite.createMany({
    data: [
      ...Array.from({ length: 19 }, (_, i) => ({ orgId: A, email: `hoy${i}@x.test`, createdAt: hace(2) })),
      ...Array.from({ length: 5 }, (_, i) => ({ orgId: A, email: `ayer${i}@x.test`, createdAt: hace(30) })),
    ],
  });
  const { sent, mailer } = buzon();
  const s = conCorreo(mailer);
  assert.equal((await ctx.runInOrg(A, () => s.state())).invitesLeftToday, 1);
  const r = await ctx.runInOrg(A, () => s.invite({ emails: ["uno@x.test", "dos@x.test", "tres@x.test"] }, `${A}_admin`));
  assert.deepEqual(r, { sent: ["uno@x.test"], skipped: [{ email: "dos@x.test", reason: "limit" }, { email: "tres@x.test", reason: "limit" }], leftToday: 0 });
  assert.equal(sent.length, 1);
  const b = await ctx.runInOrg(B, () => s.invite({ emails: ["dos@x.test"] }, `${B}_admin`));
  assert.deepEqual([b.sent, b.leftToday], [["dos@x.test"], 19], "el cupo de una empresa no gasta el de otra");
});

test("invite: muchas peticiones a la vez no se saltan el cupo del día ni escriben dos veces a la misma dirección", async () => {
  const { sent, mailer } = buzon();
  const s = conCorreo(mailer);
  const tanda = (n: number) => Array.from({ length: 10 }, (_, i) => `t${n}-${i}@x.test`);
  // Seis envíos de diez a la vez (60 direcciones) y, además, la misma dirección en todos... en dos de ellos.
  const pedidos = [0, 1, 2, 3, 4, 5].map((n) => ctx.runInOrg(A, () => s.invite({ emails: n < 2 ? ["repetida@x.test", ...tanda(n).slice(1)] : tanda(n) }, `${A}_admin`)));
  const r = await Promise.all(pedidos);
  const enviadas = r.flatMap((x) => x.sent);
  assert.equal(enviadas.length, 20, "ni una más de las 20 del día");
  assert.equal(sent.length, 20, "ni un correo de más");
  assert.equal(new Set(sent.map((m) => m.to)).size, 20, "ninguna dirección recibe dos");
  assert.equal((await invitadas(A)).length, 20);
  assert.ok(r.flatMap((x) => x.skipped).every((k) => k.reason === "limit" || k.reason === "already"));
  assert.equal((await ctx.runInOrg(A, () => s.state())).invitesLeftToday, 0);
});

test("invite: los intentos que fallan también tienen tope, para no martillar el servidor de correo", async () => {
  const roto = buzon(/./);
  const s = conCorreo(roto.mailer);
  const pedir = (n: number) => ctx.runInOrg(A, () => s.invite({ emails: Array.from({ length: 10 }, (_, i) => `f${n}-${i}@x.test`) }, `${A}_admin`));
  for (const n of [0, 1, 2, 3]) assert.equal((await pedir(n)).skipped.filter((k) => k.reason === "failed").length, 10, "cuatro tandas que fallan enteras");
  await assert.rejects(pedir(4), (e: any) => e.getStatus?.() === 429 && /Demasiados intentos/.test(e.message));
  assert.deepEqual(await invitadas(A), [], "nada quedó apuntado");
  // Otra empresa no paga por los intentos de esta.
  const ok = buzon();
  const b = await ctx.runInOrg(B, () => conCorreo(ok.mailer).invite({ emails: ["socio@taller.test"] }, `${B}_admin`));
  assert.deepEqual(b.sent, ["socio@taller.test"]);
});

test("invite: si entre todas las empresas ya salieron demasiadas en una hora, se frena y no manda nada", async () => {
  await base.referralInvite.createMany({ data: Array.from({ length: 300 }, (_, i) => ({ orgId: B, email: `masivo${i}@x.test` })) });
  const { sent, mailer } = buzon();
  await assert.rejects(
    ctx.runInOrg(A, () => conCorreo(mailer).invite({ emails: ["ana@clinica.test"] }, `${A}_admin`)),
    (e: any) => e.getStatus?.() === 429 && /demasiadas invitaciones/.test(e.message),
  );
  assert.equal(sent.length, 0);
  assert.deepEqual(await invitadas(A), []);
});

test("invite: si un correo no sale, esa invitación no queda apuntada y se puede reintentar", async () => {
  const roto = buzon(/malo@/);
  const r = await ctx.runInOrg(A, () => conCorreo(roto.mailer).invite({ emails: ["malo@x.test", "bueno@x.test"] }, `${A}_admin`));
  assert.deepEqual(r, { sent: ["bueno@x.test"], skipped: [{ email: "malo@x.test", reason: "failed" }], leftToday: 19 });
  assert.deepEqual(await invitadas(A), ["bueno@x.test"]);
  const ok = buzon();
  const otra = await ctx.runInOrg(A, () => conCorreo(ok.mailer).invite({ emails: ["malo@x.test"] }, `${A}_admin`));
  assert.deepEqual(otra.sent, ["malo@x.test"]);
});

test("invite: sin correo del sistema, con el programa apagado o sin cobro en línea no se manda nada", async () => {
  const { sent, mailer } = buzon();
  const pedir = (s: any) => ctx.runInOrg(A, () => s.invite({ emails: ["ana@clinica.test"] }, `${A}_admin`));
  await assert.rejects(pedir(conCobro()), es400(/no manda correos/));
  await assert.rejects(pedir(conCorreo({ enabled: () => false, send: mailer.send })), es400(/no manda correos/));
  await assert.rejects(pedir(conCorreo(mailer, { enabled: () => false, currency: () => "USD" })), es400(/no está activo/));
  await ajustes({ ...ENCENDIDO, enabled: false });
  await assert.rejects(pedir(conCorreo(mailer)), es400(/no está activo/));
  assert.equal(sent.length, 0);
  assert.deepEqual(await invitadas(A), []);
  assert.equal((await ctx.runInOrg(A, () => conCorreo(mailer).state())).emailInvites, false, "apagado, tampoco se ofrece");
});

test("invite: quien invita tiene que ser de la empresa", async () => {
  const { sent, mailer } = buzon();
  await assert.rejects(ctx.runInOrg(A, () => conCorreo(mailer).invite({ emails: ["ana@clinica.test"] }, `${B}_admin`)), (e: any) => e.getStatus?.() === 404);
  assert.equal(sent.length, 0);
});

test("state: dice si se puede invitar por correo, cuántas quedan hoy y cuántas lleva; forOperator las cuenta", async () => {
  const { mailer } = buzon();
  const s = conCorreo(mailer);
  await base.referralInvite.createMany({
    data: [
      { orgId: A, email: "hoy@x.test" },
      { orgId: A, email: "vieja@x.test", createdAt: new Date(Date.now() - 40 * DAY) },
      { orgId: B, email: "de-otra@x.test" },
    ],
  });
  const st = await ctx.runInOrg(A, () => s.state());
  assert.deepEqual([st.emailInvites, st.invitesLeftToday, st.invitesSent], [true, 19, 2]);
  assert.equal((await s.forOperator(A)).invitesSent, 2);
  assert.equal((await s.forOperator(OFF)).invitesSent, 0);
});

// ── El código a elección ────────────────────────────────────

test("elegir código: la empresa pasa a «PIERRE», su enlace cambia y el de antes sigue llevando a ella", async () => {
  const s = conCobro();
  const st = await ctx.runInOrg(A, () => s.setCode(" pierre "));
  assert.equal(st.code, "PIERRE");
  assert.equal(st.url, "https://driony.test/?ref=PIERRE");
  assert.equal(st.codeIsCustom, true);
  assert.deepEqual(st.oldCodes, [CODE], "el de antes queda como anterior");
  assert.equal(st.codesLeft, 3, "lleva dos de cinco");
  assert.equal((await base.organization.findUnique({ where: { id: A } })).referralCode, "PIERRE");
  // Los dos llevan a la misma empresa: un video viejo con el enlace de antes sigue contando.
  assert.equal((await s.lookup("pierre"))?.orgId, A);
  assert.equal((await s.lookup(CODE))?.orgId, A);
  // Y quien se registra con el viejo queda referido igual, con el código que usó.
  const nueva = await orgs().register({ ...alta(), referralCode: CODE });
  const ref = await base.referral.findUnique({ where: { referredOrgId: nueva.orgId } });
  assert.deepEqual([ref.referrerOrgId, ref.code], [A, CODE]);
  const otra = await orgs().register({ ...alta(), referralCode: "Pierre" });
  assert.equal((await base.referral.findUnique({ where: { referredOrgId: otra.orgId } })).code, "PIERRE");
  assert.equal(await balance(otra.orgId), 500, "con su saldo de bienvenida");
});

test("elegir código: lo dictado se limpia, y volver a poner el mismo no gasta nada", async () => {
  const s = conCobro();
  assert.equal((await ctx.runInOrg(A, () => s.setCode("José-10"))).code, "JOSE10");
  const again = await ctx.runInOrg(A, () => s.setCode("jose 10"));
  assert.equal(again.code, "JOSE10");
  assert.equal(again.codesLeft, 3);
  assert.equal(await base.referralCode.count({ where: { ownerId: A } }), 2);
});

test("elegir código: no se puede tomar el de otra empresa, ni el de ahora ni uno que dejó atrás", async () => {
  const s = conCobro();
  await ctx.runInOrg(A, () => s.setCode("PIERRE"));
  await ctx.runInOrg(A, () => s.setCode("PIERRE2"));
  // B quiere el de ahora de A, uno anterior de A y el que A tenía al azar.
  for (const taken of ["pierre2", "PIERRE", CODE]) {
    await assert.rejects(ctx.runInOrg(B, () => s.setCode(taken)), (e: any) => e.getStatus?.() === 409 && /ya lo usa otra empresa/.test(e.message), `«${taken}» es de otra`);
  }
  assert.equal((await base.organization.findUnique({ where: { id: B } })).referralCode !== "PIERRE", true);
  // El de una empresa desactivada tampoco se reparte: si vuelve, sus enlaces siguen siendo suyos.
  await assert.rejects(ctx.runInOrg(B, () => s.setCode("B3C4D5E")), (e: any) => e.getStatus?.() === 409);
  // Uno libre, sí.
  assert.equal((await ctx.runInOrg(B, () => s.setCode("sonrisa"))).code, "SONRISA");
});

test("elegir código: lo que no tiene forma o está reservado se rechaza con su motivo, y no cambia nada", async () => {
  const s = conCobro();
  for (const [raw, why] of [["abc", /muy corto/], ["a".repeat(21), /muy largo/], ["pierre!", /Solo letras y números/], ["driony", /reservado/], ["soporte", /reservado/], ["", /Escribe el código/]] as const) {
    await assert.rejects(ctx.runInOrg(A, () => s.setCode(raw)), (e: any) => e.getStatus?.() === 400 && why.test(e.message), `«${raw}»`);
  }
  assert.equal((await base.organization.findUnique({ where: { id: A } })).referralCode, CODE);
  assert.equal(await base.referralCode.count({ where: { ownerId: A, custom: true } }), 0);
});

test("elegir código: cinco como mucho; después solo puede volver a uno de los suyos", async () => {
  const s = conCobro();
  for (const c of ["UNOA", "DOSB", "TRESC", "CUATROD"]) await ctx.runInOrg(A, () => s.setCode(c));
  const st = await ctx.runInOrg(A, () => s.state());
  assert.equal(st.codesLeft, 0);
  assert.deepEqual([...st.oldCodes].sort(), [CODE, "DOSB", "TRESC", "UNOA"].sort());
  await assert.rejects(ctx.runInOrg(A, () => s.setCode("CINCOE")), (e: any) => e.getStatus?.() === 400 && /todos los códigos/.test(e.message));
  // Volver a uno anterior no gasta cupo, y el que deja sigue valiendo.
  const back = await ctx.runInOrg(A, () => s.setCode("unoa"));
  assert.equal(back.code, "UNOA");
  assert.equal((await s.lookup("CUATROD"))?.orgId, A);
  assert.equal(await base.referralCode.count({ where: { ownerId: A } }), 5);
});

test("elegir código: dos empresas a la vez por el mismo, solo una se lo queda", async () => {
  const s = conCobro();
  const results = await Promise.allSettled([ctx.runInOrg(A, () => s.setCode("ELMISMO")), ctx.runInOrg(B, () => s.setCode("ELMISMO"))]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.equal(lost.reason.getStatus?.(), 409);
  assert.equal(await base.referralCode.count({ where: { code: "ELMISMO" } }), 1);
  assert.equal(await base.organization.count({ where: { referralCode: "ELMISMO" } }), 1);
});

test("elegir código: con el programa apagado o sin cobro en línea no se puede", async () => {
  await ajustes({ enabled: false, welcomeCents: 500, rewardCentsPerMonth: 500 });
  await assert.rejects(ctx.runInOrg(A, () => conCobro().setCode("PIERRE")), (e: any) => e.getStatus?.() === 400 && /no está activo/.test(e.message));
  await ajustes(ENCENDIDO);
  await assert.rejects(ctx.runInOrg(A, () => referrals().setCode("PIERRE")), (e: any) => e.getStatus?.() === 400);
  assert.equal(await base.referralCode.count({}), 0);
});

test("checkCode: mientras escribe, si está libre, si es de otra, si está reservado o si ya no le quedan", async () => {
  const s = conCobro();
  await ctx.runInOrg(A, () => s.setCode("PIERRE"));
  const check = (orgId: string, raw: string) => ctx.runInOrg(orgId, () => s.checkCode(raw));
  assert.deepEqual(await check(B, " lola-10 "), { code: "LOLA10", available: true, problem: null });
  assert.deepEqual(await check(B, "pierre"), { code: "PIERRE", available: false, problem: "Ese código ya lo usa otra empresa. Prueba con otro." });
  assert.equal((await check(B, CODE)).available, false, "el anterior de A tampoco");
  assert.equal((await check(A, CODE)).available, true, "a la dueña sí se le deja volver");
  assert.equal((await check(A, "pierre")).available, true, "el suyo de ahora");
  assert.match((await check(B, "ab")).problem!, /muy corto/);
  assert.match((await check(B, "driony")).problem!, /reservado/);
  for (const c of ["DOSB", "TRESC", "CUATROD"]) await ctx.runInOrg(A, () => s.setCode(c));
  assert.match((await check(A, "OTROMAS")).problem!, /todos los códigos/);
  assert.equal(await base.referralCode.count({ where: { code: "LOLA10" } }), 0, "comprobar no reserva nada");
});

test("ensureCode: el código al azar queda también en la tabla de códigos, y dos peticiones a la vez dejan uno solo", async () => {
  const s = referrals();
  const [a, b] = await Promise.all([s.ensureCode(B), s.ensureCode(B)]);
  assert.equal(a, b);
  const rows = await base.referralCode.findMany({ where: { ownerId: B } });
  assert.deepEqual(rows.map((r: any) => [r.code, r.custom]), [[a, false]]);
});

test("un código que la empresa dejó atrás no lleva a nadie si la empresa está desactivada", async () => {
  const s = conCobro();
  await ctx.runInOrg(A, () => s.setCode("PIERRE"));
  await base.organization.update({ where: { id: A }, data: { isActive: false } });
  assert.equal(await s.lookup(CODE), null);
  assert.equal(await s.lookup("PIERRE"), null);
});

test("open: el registro pregunta si hay programa para ofrecer el campo del código; apagado, no lo ofrece", async () => {
  const { ReferralsController } = await import("../src/modules/referrals/referrals.controller");
  const c = new ReferralsController(conCobro());
  assert.deepEqual(await c.open(), { open: true });
  await ajustes({ enabled: false, welcomeCents: 500, rewardCentsPerMonth: 500 });
  assert.deepEqual(await c.open(), { open: false });
});

// ── El operador y los códigos ───────────────────────────────

/** Los códigos de una empresa como los ve el operador: [código, es el de ahora, elegido, retirado, altas con él]. */
const codigos = async (orgId: string) => (await conCobro().forOperator(orgId)).codes.map((c) => [c.code, c.current, c.custom, !!c.retiredAt, c.signups]);
const es = (status: number, re: RegExp) => (e: any) => e.getStatus?.() === status && re.test(e.message);

test("operador: pone el código de una empresa; el que tenía sigue valiendo y queda en el diario", async () => {
  const s = conCobro();
  const ficha = await s.operatorSetCode(A, " pierre ", OP);
  assert.deepEqual([ficha.code, ficha.url], ["PIERRE", "https://driony.test/?ref=PIERRE"]);
  assert.deepEqual(await codigos(A), [
    ["PIERRE", true, true, false, 0],
    [CODE, false, false, false, 0],
  ]);
  assert.equal((await s.lookup("pierre"))?.orgId, A);
  assert.equal((await s.lookup(CODE))?.orgId, A, "el de antes sigue llevando a ella");
  // La empresa lo ve en su panel como elegido, con el de antes como anterior.
  const st = await ctx.runInOrg(A, () => s.state());
  assert.deepEqual([st.code, st.codeIsCustom, st.oldCodes, st.retiredCodes], ["PIERRE", true, [CODE], []]);
  // Poner el que ya tiene no escribe nada.
  await s.operatorSetCode(A, "PIERRE", OP);
  assert.deepEqual(
    (await diario()).map((d: any) => [d.actorEmail, d.action, d.orgId, d.details.from, d.details.to]),
    [[OP, "referral_code_set", A, CODE, "PIERRE"]],
  );
});

test("operador: a una empresa que aún no tenía código se le pone sin crearle uno al azar, y funciona con el programa apagado", async () => {
  const s = conCobro();
  await ajustes({ ...ENCENDIDO, enabled: false });
  const ficha = await s.operatorSetCode(B, "sonrisa", OP);
  assert.equal(ficha.code, "SONRISA");
  assert.deepEqual(await codigos(B), [["SONRISA", true, true, false, 0]]);
  assert.equal((await diario())[0].details.from, null);
  assert.equal(await s.lookup("SONRISA"), null, "apagado, ningún código lleva a nadie");
  await ajustes(ENCENDIDO);
  assert.equal((await s.lookup("SONRISA"))?.orgId, B, "al encenderlo, ya está listo");
});

test("operador: puede dar uno reservado y saltarse el tope, pero no la forma ni el código de otra empresa", async () => {
  const s = conCobro();
  assert.equal((await s.operatorSetCode(A, "driony10", OP)).code, "DRIONY10");
  assert.equal((await s.lookup("DRIONY10"))?.orgId, A);
  const nueva = await orgs().register({ ...alta(), referralCode: "driony10" });
  assert.equal((await base.referral.findUnique({ where: { referredOrgId: nueva.orgId } })).code, "DRIONY10", "quien se registra con él queda referido");
  // La empresa puede irse a otro y volver al reservado, porque ya es suyo. Las demás no pueden pedirlo.
  await ctx.runInOrg(A, () => s.setCode("PIERRE"));
  assert.deepEqual(await ctx.runInOrg(A, () => s.checkCode("driony10")), { code: "DRIONY10", available: true, problem: null });
  assert.equal((await ctx.runInOrg(A, () => s.setCode("driony10"))).code, "DRIONY10");
  await assert.rejects(ctx.runInOrg(B, () => s.setCode("driony10")), es(400, /reservado/));
  assert.match((await ctx.runInOrg(B, () => s.checkCode("driony10"))).problem ?? "", /reservado/);
  // El tope de cinco es de la empresa, no del operador.
  for (const c of ["TRESC", "CUATROD"]) await ctx.runInOrg(A, () => s.setCode(c));
  assert.equal((await ctx.runInOrg(A, () => s.state())).codesLeft, 0);
  assert.equal((await s.operatorSetCode(A, "sexto", OP)).code, "SEXTO");
  assert.equal(await base.referralCode.count({ where: { ownerId: A } }), 6);
  // La forma se le exige igual.
  for (const [raw, why] of [["abc", /muy corto/], ["pierre!", /Solo letras y números/], ["", /Escribe el código/], ["a".repeat(21), /muy largo/]] as const) {
    await assert.rejects(s.operatorSetCode(A, raw, OP), es(400, why), `«${raw}»`);
  }
  // Y no puede quitárselo a otra empresa: ni el de ahora ni uno que dejó atrás.
  for (const deOtra of ["sexto", "PIERRE", CODE]) {
    await assert.rejects(s.operatorSetCode(B, deOtra, OP), es(409, /es de «Ferretería Lima»/), `«${deOtra}»`);
  }
  assert.equal(["SEXTO", "PIERRE", CODE].includes((await base.organization.findUnique({ where: { id: B } })).referralCode), false, "B sigue sin ninguno de los de A");
  await assert.rejects(s.operatorSetCode("no_existe", "LIBRE1", OP), (e: any) => e.getStatus?.() === 404);
});

test("operador: retirar el código de ahora: deja de llevar a nadie, la empresa vuelve a su código al azar y nadie puede elegirlo", async () => {
  const s = conCobro();
  await ctx.runInOrg(A, () => s.setCode("PIERRE"));
  const antes = await orgs().register({ ...alta(), referralCode: "pierre" });
  const ficha = await s.operatorRetireCode(A, " pierre ", true, OP);
  assert.equal(ficha.code, CODE, "vuelve al que le dio Driony");
  assert.equal(ficha.url, "https://driony.test/?ref=K7M2QXA");
  assert.deepEqual(await codigos(A), [
    [CODE, true, false, false, 0],
    ["PIERRE", false, true, true, 1],
  ]);
  const retirado = ficha.codes.find((c) => c.code === "PIERRE")!;
  assert.equal(retirado.retiredBy, OP);
  assert.ok(Date.now() - new Date(retirado.retiredAt!).getTime() < 60_000);
  // Ya no lleva a nadie: ni en la franja, ni al registrarse.
  assert.equal(await s.lookup("PIERRE"), null);
  assert.equal(await s.offer("pierre"), null);
  const despues = await orgs().register({ ...alta(), referralCode: "PIERRE" });
  assert.equal(await base.referral.findUnique({ where: { referredOrgId: despues.orgId } }), null, "la cuenta se crea, sin referido");
  assert.equal(await balance(despues.orgId), 0);
  // Quien ya había entrado con él sigue siendo su referido.
  assert.deepEqual([(await base.referral.findUnique({ where: { referredOrgId: antes.orgId } })).referrerOrgId, await balance(antes.orgId)], [A, 500]);
  // La empresa lo ve como retirado y no puede volver a él; las demás tampoco pueden pedirlo.
  const st = await ctx.runInOrg(A, () => s.state());
  assert.deepEqual([st.code, st.codeIsCustom, st.oldCodes, st.retiredCodes], [CODE, false, [], ["PIERRE"]]);
  await assert.rejects(ctx.runInOrg(A, () => s.setCode("pierre")), es(409, /Driony retiró ese código/));
  assert.match((await ctx.runInOrg(A, () => s.checkCode("pierre"))).problem ?? "", /Driony retiró ese código/);
  await assert.rejects(ctx.runInOrg(B, () => s.setCode("pierre")), es(409, /no está disponible/));
  assert.deepEqual(await ctx.runInOrg(B, () => s.checkCode("pierre")), { code: "PIERRE", available: false, problem: "Ese código no está disponible. Elige otro." });
  await assert.rejects(s.operatorSetCode(B, "pierre", OP), es(409, /es de «Ferretería Lima» \(retirado\)/));
  // Retirarlo otra vez no escribe nada.
  await s.operatorRetireCode(A, "PIERRE", true, OP);
  assert.deepEqual(
    (await diario()).map((d: any) => [d.actorEmail, d.action, d.orgId, d.details.code, d.details.now]),
    [[OP, "referral_code_retired", A, "PIERRE", CODE]],
  );
});

test("operador: retirar uno anterior no toca el de ahora; devolverlo lo hace valer otra vez, sin pasar a ser el de ahora", async () => {
  const s = conCobro();
  await ctx.runInOrg(A, () => s.setCode("PIERRE"));
  const ficha = await s.operatorRetireCode(A, CODE, true, OP);
  assert.equal(ficha.code, "PIERRE");
  assert.equal(await s.lookup(CODE), null);
  assert.equal((await s.lookup("PIERRE"))?.orgId, A);
  assert.deepEqual((await ctx.runInOrg(A, () => s.state())).oldCodes, []);

  const devuelto = await s.operatorRetireCode(A, CODE, false, OP);
  assert.equal(devuelto.code, "PIERRE", "sigue con el suyo");
  assert.deepEqual(await codigos(A), [
    ["PIERRE", true, true, false, 0],
    [CODE, false, false, false, 0],
  ]);
  assert.equal((await s.lookup(CODE))?.orgId, A);
  const st = await ctx.runInOrg(A, () => s.state());
  assert.deepEqual([st.oldCodes, st.retiredCodes], [[CODE], []]);
  await s.operatorRetireCode(A, CODE, false, OP);
  assert.deepEqual(
    (await diario()).map((d: any) => [d.action, d.details.code, d.details.now ?? null]),
    [
      ["referral_code_retired", CODE, null],
      ["referral_code_restored", CODE, null],
    ],
  );
});

test("operador: retirar el único código de una empresa le da uno al azar nuevo; ponérselo otra vez lo devuelve", async () => {
  const s = conCobro();
  await s.operatorSetCode(B, "sonrisa", OP);
  const ficha = await s.operatorRetireCode(B, "sonrisa", true, OP);
  assert.match(ficha.code ?? "", /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{7}$/, "uno al azar, de los de siempre");
  assert.deepEqual(await codigos(B), [
    [ficha.code, true, false, false, 0],
    ["SONRISA", false, true, true, 0],
  ]);
  assert.equal((await s.lookup(ficha.code))?.orgId, B);
  assert.equal(await s.lookup("SONRISA"), null);
  // El operador se lo vuelve a poner: deja de estar retirado y es el de ahora.
  const otraVez = await s.operatorSetCode(B, "Sonrisa", OP);
  assert.equal(otraVez.code, "SONRISA");
  assert.deepEqual(await codigos(B), [
    ["SONRISA", true, true, false, 0],
    [ficha.code, false, false, false, 0],
  ]);
  assert.equal((await s.lookup("sonrisa"))?.orgId, B);
});

test("operador: el código de una empresa de antes de la tabla también se puede retirar", async () => {
  const s = conCobro();
  assert.equal(await base.referralCode.count({ where: { ownerId: A } }), 0, "aún no está apuntado en la tabla");
  const ficha = await s.operatorRetireCode(A, CODE, true, OP);
  assert.notEqual(ficha.code, CODE);
  assert.match(ficha.code ?? "", /^[A-Z0-9]{7}$/);
  assert.equal(await s.lookup(CODE), null);
  assert.equal((await s.lookup(ficha.code))?.orgId, A);
  assert.equal((await base.organization.findUnique({ where: { id: A } })).referralCode, ficha.code);
});

test("operador: retirar un código que la empresa no tiene, que es de otra o que no tiene forma: no existe, y nada cambia", async () => {
  const s = conCobro();
  await ctx.runInOrg(A, () => s.setCode("PIERRE"));
  for (const [org, code] of [[A, "NOEXISTE"], [B, "PIERRE"], [B, CODE], [A, "!!"], [A, ""], ["no_existe", "PIERRE"]] as const) {
    await assert.rejects(s.operatorRetireCode(org, code, true, OP), (e: any) => e.getStatus?.() === 404, `${org} · «${code}»`);
    await assert.rejects(s.operatorRetireCode(org, code, false, OP), (e: any) => e.getStatus?.() === 404, `devolver ${org} · «${code}»`);
  }
  assert.equal((await s.lookup("PIERRE"))?.orgId, A);
  assert.equal((await s.lookup(CODE))?.orgId, A);
  assert.equal((await diario()).length, 0);
});

test("operador: dos retiradas a la vez del mismo código dejan una sola anotación y un solo código de ahora", async () => {
  const s = conCobro();
  await ctx.runInOrg(A, () => s.setCode("PIERRE"));
  const [x, y] = await Promise.all([s.operatorRetireCode(A, "PIERRE", true, OP), s.operatorRetireCode(A, "PIERRE", true, OP)]);
  assert.deepEqual([x.code, y.code], [CODE, CODE]);
  assert.equal((await diario()).length, 1);
  // Y la empresa eligiendo a la vez que el operador retira: no queda de ahora un código retirado.
  await Promise.allSettled([ctx.runInOrg(A, () => s.setCode("LIMA2027")), s.operatorRetireCode(A, "LIMA2027", true, OP), s.operatorRetireCode(A, CODE, true, OP)]);
  const ahora = (await base.organization.findUnique({ where: { id: A } })).referralCode;
  const fila = await base.referralCode.findUnique({ where: { code: ahora } });
  assert.deepEqual([fila.ownerId, fila.retiredAt], [A, null], `el de ahora (${ahora}) vale`);
});

test("las rutas del operador para los códigos anotan quién actúa", async () => {
  const { PlatformReferralsController } = await import("../src/modules/referrals/platform-referrals.controller");
  const c = new PlatformReferralsController(conCobro());
  const req = { platformClaims: { email: "jefa@driony.test" } } as any;
  assert.equal((await c.setCode(A, { code: "lima 2027" }, req)).code, "LIMA2027");
  assert.equal((await c.retireCode(A, "lima2027", { retired: true }, req)).code, CODE);
  assert.deepEqual((await diario()).map((d: any) => [d.actorEmail, d.action]), [
    ["jefa@driony.test", "referral_code_set"],
    ["jefa@driony.test", "referral_code_retired"],
  ]);
});
