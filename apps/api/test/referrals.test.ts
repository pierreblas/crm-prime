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
  for (const t of ["billing_credits", "referrals", "marketing_conversions", "billing_payments", "billing_subscriptions", "platform_audit_log", "referral_settings"]) {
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
  assert.deepEqual(resto, { enabled: true, code: CODE, url: "https://driony.test/?ref=K7M2QXA", currency: "USD", welcomeOfferCents: 500, rewardCentsPerMonth: 500, balanceCents: 700, earnedCents: 1000, welcomeCents: 0 });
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
  assert.deepEqual(st, { enabled: false, code: null, url: null, currency: "USD", welcomeOfferCents: 500, rewardCentsPerMonth: 500, balanceCents: 0, earnedCents: 0, welcomeCents: 0, referrals: [] });
  assert.equal((await base.organization.findUnique({ where: { id: B } })).referralCode, null);
});

test("la ruta pública de un código da solo el nombre de quien recomienda y la bienvenida que se ofrece", async () => {
  const { ReferralsController } = await import("../src/modules/referrals/referrals.controller");
  const c = new ReferralsController(conCobro());
  assert.deepEqual(await c.byCode("k7m2qxa"), { name: "Ferretería Lima", welcomeCents: 500, currency: "USD" });
  for (const code of ["ZZZZZZZ", "B3C4D5E", "../x"]) {
    await assert.rejects(c.byCode(code), (e: any) => e.getStatus?.() === 404, `«${code}» no existe`);
  }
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
