/**
 * El servicio de cobro contra una base real (su propia base de pruebas) y la
 * pasarela simulada: pagar un plan, guardar la tarjeta, la vuelta desde la
 * pasarela, quién puede pagar, renovaciones, gracia y paquetes.
 *
 *   npm run test:billingservice --workspace=apps/api
 *
 * Necesita el contenedor crm-db: crea la base crm_billing_test si falta y le
 * aplica las migraciones. No toca la base de desarrollo.
 */
import "reflect-metadata";
import { execSync } from "node:child_process";
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

const DB = process.env.BILLING_TEST_DATABASE_URL ?? "postgresql://crm:crm@localhost:5433/crm_billing_test";
// El modo y las direcciones se leen al importar los módulos: se fijan antes.
process.env.TENANCY_MODE = "multi";
process.env.DATABASE_URL = DB;
process.env.API_PUBLIC_URL = "https://api.driony.test";
process.env.SAAS_BASE_DOMAIN = "driony.test";
delete process.env.BILLING_CURRENCY;

type Ctx = typeof import("../src/infra/tenant/tenant.context");
let prisma: any;
let base: any;
let ctx: Ctx;
let BillingService: typeof import("../src/modules/billing/billing.service").BillingService;
let FakeGateway: typeof import("../src/modules/billing/gateway/fake.gateway").FakeGateway;
let BillingRenewalsService: typeof import("../src/modules/billing/billing-renewals.service").BillingRenewalsService;

const A = "bill_a";
const B = "bill_b";

before(async () => {
  execSync("node ../../scripts/ensure-test-db.mjs crm_billing_test", { stdio: "ignore" });
  execSync("npx prisma migrate deploy --schema prisma/schema.prisma", { env: { ...process.env, DATABASE_URL: DB }, stdio: "ignore" });
  const { PrismaClient } = await import("@prisma/client");
  const { tenantScopeExtension } = await import("../src/infra/tenant/tenant-scope");
  ctx = await import("../src/infra/tenant/tenant.context");
  ({ BillingService } = await import("../src/modules/billing/billing.service"));
  ({ FakeGateway } = await import("../src/modules/billing/gateway/fake.gateway"));
  ({ BillingRenewalsService } = await import("../src/modules/billing/billing-renewals.service"));
  base = new PrismaClient({ datasources: { db: { url: DB } } });
  prisma = base.$extends(tenantScopeExtension);

  for (const [id, slug, name] of [
    [A, "acme-b", "Acme"],
    [B, "globex-b", "Globex"],
  ]) {
    await base.organization.upsert({ where: { id }, create: { id, slug, name }, update: {} });
    await base.user.upsert({
      where: { id: `${id}_admin` },
      create: { id: `${id}_admin`, orgId: id, email: `admin@${slug}.test`, name: "Admin", role: "ADMIN", passwordHash: "x" },
      update: {},
    });
  }
});

beforeEach(async () => {
  for (const t of ["billing_credits", "referrals", "referral_settings", "billing_events", "billing_payments", "billing_subscriptions", "billing_customers"]) await base.$executeRawUnsafe(`DELETE FROM ${t}`);
  await base.aiPack.deleteMany({ where: { orgId: { in: [A, B] } } });
  // Lo que siembran las pruebas de los correos de la prueba gratis (chats, oportunidades, canal, IA).
  await base.contact.deleteMany({ where: { orgId: { in: [A, B] } } });
  await base.pipeline.deleteMany({ where: { orgId: { in: [A, B] } } });
  await base.whatsappConnection.deleteMany({ where: { orgId: { in: [A, B] } } });
  await base.aiUsage.deleteMany({ where: { orgId: { in: [A, B] } } });
  await base.organization.updateMany({ where: { id: { in: [A, B] } }, data: { plan: "free", planExpiresAt: null, trialEndsAt: null, isActive: true } });
});

after(async () => {
  await base?.$disconnect();
});

const tenant = { orgId: () => ctx.currentOrgId()! } as any;
function setup() {
  const fake = new FakeGateway("https://api.driony.test/api/v1/billing/gateway/fake");
  const svc = new BillingService(prisma, tenant, fake);
  return { fake, svc, inA: <T>(fn: () => Promise<T>) => ctx.runInOrg(A, fn), inB: <T>(fn: () => Promise<T>) => ctx.runInOrg(B, fn) };
}
const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;
const org = (id: string) => base.organization.findUnique({ where: { id }, select: { plan: true, planExpiresAt: true } });
const PRO = { kind: "plan" as const, plan: "pro" as const, period: "month" as const };

test("pago único: la página de la pasarela, y el plan se activa al confirmarse", async () => {
  const s = setup();
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  assert.equal(r.status, "redirect");
  if (r.status !== "redirect") return;
  assert.match(r.url, /^https:\/\/api\.driony\.test\/api\/v1\/billing\/gateway\/fake\/pay\?token=/);
  const pending = await base.billingPayment.findUnique({ where: { id: r.paymentId } });
  assert.deepEqual([pending.status, pending.amountCents, pending.currency, pending.method], ["pending", 4900, "USD", "checkout"]);
  assert.equal((await org(A)).plan, "free", "sin confirmar, nada cambia");

  s.fake.payCheckout(tokenOf(r.url), "Yape");
  const done = await s.svc.confirm(tokenOf(r.url));
  assert.deepEqual(done, { orgSlug: "acme-b", paymentId: r.paymentId });
  const o = await org(A);
  assert.equal(o.plan, "pro");
  assert.ok(o.planExpiresAt > new Date(Date.now() + 27 * 86_400_000));
  const paid = await base.billingPayment.findUnique({ where: { id: r.paymentId } });
  assert.deepEqual([paid.status, paid.mediaLabel], ["paid", "Yape"]);
});

test("pagar durante la prueba: el plan entra ya y el periodo pagado empieza cuando termina la prueba", async () => {
  const s = setup();
  const trialEndsAt = new Date(Date.now() + 10 * 86_400_000);
  await base.organization.update({ where: { id: A }, data: { trialEndsAt } });
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  if (r.status !== "redirect") return assert.fail("debía ir a la página de pago");
  s.fake.payCheckout(tokenOf(r.url));
  await s.svc.confirm(tokenOf(r.url));
  const sub = await base.billingSubscription.findUnique({ where: { orgId: A } });
  assert.equal(sub.periodStart.toISOString(), trialEndsAt.toISOString(), "no se pierden los días de prueba");
  const o = await org(A);
  assert.equal(o.plan, "pro");
  assert.ok(o.planExpiresAt > new Date(trialEndsAt.getTime() + 27 * 86_400_000), "pagado hasta un mes después de la prueba");
});

test("pedir otro pago deja sin efecto el que seguía a medias", async () => {
  const s = setup();
  const first = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  await s.inA(() => s.svc.startCheckout({ kind: "pack", pack: "20m", method: "link" }, `${A}_admin`));
  const p = await base.billingPayment.findUnique({ where: { id: first.paymentId } });
  assert.equal(p.status, "canceled");
});

test("con tarjeta sin guardar: primero se registra y, al volver, se cobra y se activa", async () => {
  const s = setup();
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "card" }, `${A}_admin`));
  assert.equal(r.status, "redirect");
  if (r.status !== "redirect") return;
  assert.match(r.url, /\/fake\/card\?token=/, "va a registrar la tarjeta");
  const returnUrl = s.fake.completeCardRegistration(tokenOf(r.url), { brand: "Visa", last4: "0366" });
  assert.equal(returnUrl, `https://api.driony.test/api/v1/billing/gateway/card-return?p=${r.paymentId}`);

  const back = await s.svc.finishCardRegistration(tokenOf(r.url), { p: r.paymentId });
  assert.deepEqual(back, { orgSlug: "acme-b", paymentId: r.paymentId, ok: true });
  const c = await base.billingCustomer.findFirst({ where: { orgId: A } });
  assert.deepEqual([c.cardBrand, c.cardLast4], ["Visa", "0366"]);
  assert.equal((await org(A)).plan, "pro");
  const state = await s.inA(() => s.svc.state());
  assert.deepEqual(state.card, { brand: "Visa", last4: "0366" });
  assert.equal(state.subscription?.status, "active");
});

test("si la pasarela no deja guardar la tarjeta, se dice por qué y el pago no queda a medias", async () => {
  const s = setup();
  s.fake.startCardRegistration = async () => {
    throw new Error("Customer is blocked");
  };
  await assert.rejects(
    s.inA(() => s.svc.startCheckout({ ...PRO, method: "card" }, `${A}_admin`)),
    (e: any) => e.getStatus?.() === 400 && /^No se pudo continuar con la pasarela de pagos. Customer is blocked.$/.test(e.message),
  );
  const p = await base.billingPayment.findFirst({ where: { orgId: A } });
  assert.deepEqual([p.status, p.failureReason], ["failed", "Customer is blocked"]);
});

test("guardar o quitar la tarjeta: si la pasarela dice que no, se dice por qué (no un error interno)", async () => {
  const s = setup();
  const saveFails = setup();
  saveFails.fake.ensureCustomer = async () => {
    throw new Error("The userEmail is not valid");
  };
  await assert.rejects(
    saveFails.inA(() => saveFails.svc.startCardRegistration(`${A}_admin`)),
    (e: any) => e.getStatus?.() === 400 && /^No se pudo continuar con la pasarela de pagos. The userEmail is not valid.$/.test(e.message),
  );

  const reg = await s.inA(() => s.svc.startCardRegistration(`${A}_admin`));
  s.fake.completeCardRegistration(tokenOf(reg.url));
  await s.svc.finishCardRegistration(tokenOf(reg.url), { c: (await base.billingCustomer.findFirst({ where: { orgId: A } })).id });
  s.fake.removeCard = async () => {
    throw new Error("Customer not found");
  };
  await assert.rejects(
    s.inA(() => s.svc.removeCard(`${A}_admin`)),
    (e: any) => e.getStatus?.() === 400 && /Customer not found/.test(e.message),
  );
  assert.equal((await base.billingCustomer.findFirst({ where: { orgId: A } })).cardLast4, "4242", "la tarjeta sigue guardada");
});

test("una página de tarjeta que quedó abierta y se termina después de otro pago no cobra otra vez", async () => {
  const s = setup();
  const first = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "card" }, `${A}_admin`));
  const second = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "card" }, `${A}_admin`));
  assert.ok(first.status === "redirect" && second.status === "redirect");
  if (first.status !== "redirect" || second.status !== "redirect") return;
  s.fake.completeCardRegistration(tokenOf(second.url));
  await s.svc.finishCardRegistration(tokenOf(second.url), { p: second.paymentId });
  assert.equal((await org(A)).plan, "pro");

  // Alguien termina la primera página, que seguía abierta en otra pestaña.
  s.fake.completeCardRegistration(tokenOf(first.url), { brand: "Visa", last4: "1111" });
  const back = await s.svc.finishCardRegistration(tokenOf(first.url), { p: first.paymentId });
  assert.deepEqual(back, { orgSlug: "acme-b", paymentId: null, ok: true }, "la tarjeta se guarda, pero no hay pago que mirar");
  const paid = await base.billingPayment.findMany({ where: { orgId: A, status: "paid" } });
  assert.equal(paid.length, 1, "un solo cobro");
  const old = await base.billingPayment.findUnique({ where: { id: first.paymentId } });
  assert.deepEqual([old.status, old.failureReason], ["canceled", "Se pidió otro pago"]);
  assert.equal((await base.billingCustomer.findFirst({ where: { orgId: A } })).cardLast4, "1111");
});

test("con tarjeta guardada se cobra al momento; si la rechazan, el plan sigue igual y se dice por qué", async () => {
  const s = setup();
  const reg = await s.inA(() => s.svc.startCardRegistration(`${A}_admin`));
  const c = await base.billingCustomer.findFirst({ where: { orgId: A } });
  assert.equal(reg.url.includes("/fake/card?token="), true);
  assert.equal(new URL(s.fake.completeCardRegistration(tokenOf(reg.url))).searchParams.get("c"), c.id);
  await s.svc.finishCardRegistration(tokenOf(reg.url), { c: c.id });

  s.fake.nextChargeFails = "Tarjeta bloqueada";
  const ko = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "card" }, `${A}_admin`));
  assert.deepEqual([ko.status, (ko as any).message], ["failed", "Tarjeta bloqueada"]);
  assert.equal((await org(A)).plan, "free");

  const ok = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "card" }, `${A}_admin`));
  assert.equal(ok.status, "paid");
  assert.equal((await org(A)).plan, "pro");
});

test("la vuelta de la pasarela no se fía de la petición: referencias ajenas o inventadas no hacen nada", async () => {
  const s = setup();
  // Globex empieza a registrar una tarjeta; la referencia de Acme no sirve para su token.
  const regB = await s.inB(() => s.svc.startCardRegistration(`${B}_admin`));
  s.fake.completeCardRegistration(tokenOf(regB.url));
  await s.inA(() => s.svc.startCardRegistration(`${A}_admin`));
  const cA = await base.billingCustomer.findFirst({ where: { orgId: A } });
  assert.equal(await s.svc.finishCardRegistration(tokenOf(regB.url), { c: cA.id }), null);
  assert.equal((await base.billingCustomer.findFirst({ where: { orgId: A } })).cardLast4, null, "nada guardado en Acme");

  assert.equal(await s.svc.confirm("token-que-no-existe"), null);
  assert.equal(await s.svc.finishCardRegistration("otro-inventado", { p: "pago-inventado" }), null);
  assert.equal(await s.svc.returnTarget("pago-inventado"), "https://driony.test", "vuelve a la web general, no a una empresa");
});

test("la vuelta del navegador confirma el pago y lleva al subdominio de la empresa del pago", async () => {
  const s = setup();
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  s.fake.payCheckout(tokenOf((r as any).url));
  // El aviso de la pasarela no llegó: la vuelta del navegador basta.
  const url = await s.svc.returnTarget(r.paymentId!, tokenOf((r as any).url));
  assert.equal(url, `https://acme-b.driony.test/settings?tab=plan&pago=${r.paymentId}`);
  assert.equal((await org(A)).plan, "pro");
});

test("solo un administrador paga, y hay un tope de intentos por hora", async () => {
  const { BillingController } = await import("../src/modules/billing/billing.controller");
  const { ROLES_KEY } = await import("../src/common/decorators/roles.decorator");
  for (const m of ["state", "checkout", "payment", "startCard", "removeCard", "cancel", "reactivate"] as const) {
    assert.deepEqual(Reflect.getMetadata(ROLES_KEY, (BillingController.prototype as any)[m]), ["ADMIN"], m);
  }
  const s = setup();
  for (let i = 0; i < 10; i++) await s.inA(() => s.svc.startCheckout({ kind: "pack", pack: "20m", method: "link" }, `${A}_admin`));
  await assert.rejects(
    s.inA(() => s.svc.startCheckout({ kind: "pack", pack: "20m", method: "link" }, `${A}_admin`)),
    (e: any) => e.getStatus?.() === 429,
  );
  // El tope es por empresa: Globex sigue pudiendo.
  await s.inB(() => s.svc.startCheckout({ kind: "pack", pack: "20m", method: "link" }, `${B}_admin`));
});

test("quitar la tarjeta y cancelar o reactivar la renovación", async () => {
  const s = setup();
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "card" }, `${A}_admin`));
  s.fake.completeCardRegistration(tokenOf((r as any).url));
  await s.svc.finishCardRegistration(tokenOf((r as any).url), { p: r.paymentId! });

  await s.inA(() => s.svc.cancelRenewal(`${A}_admin`));
  assert.equal((await base.billingSubscription.findFirst({ where: { orgId: A } })).cancelAtPeriodEnd, true);
  await s.inA(() => s.svc.reactivate(`${A}_admin`));
  assert.equal((await base.billingSubscription.findFirst({ where: { orgId: A } })).cancelAtPeriodEnd, false);

  await s.inA(() => s.svc.removeCard(`${A}_admin`));
  const c = await base.billingCustomer.findFirst({ where: { orgId: A } });
  assert.equal(c.cardLast4, null);
  assert.equal(s.fake.hasCard(c.gatewayCustomerId), false, "también en la pasarela");
  assert.equal((await s.inA(() => s.svc.state())).card, null);
});

// ── Renovaciones, gracia, cambios de plan y paquetes ────────

const DAY = 86_400_000;
/** Acme con Pro mensual pagado y, si se pide, con tarjeta guardada. */
async function subscribed(s: ReturnType<typeof setup>, card: boolean) {
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: card ? "card" : "link" }, `${A}_admin`));
  if (card) {
    s.fake.completeCardRegistration(tokenOf((r as any).url), { brand: "Visa", last4: "0366" });
    await s.svc.finishCardRegistration(tokenOf((r as any).url), { p: r.paymentId! });
  } else {
    s.fake.payCheckout(tokenOf((r as any).url));
    await s.svc.confirm(tokenOf((r as any).url));
  }
  return base.billingSubscription.findFirst({ where: { orgId: A } });
}
const subA = () => base.billingSubscription.findFirst({ where: { orgId: A } });

test("renovación con tarjeta: al vencer se cobra sola y el periodo sigue", async () => {
  const s = setup();
  const sub0 = await subscribed(s, true);
  const sweep = new BillingRenewalsService(prisma, s.svc);
  const out = await sweep.sweep(new Date(sub0.periodEnd.getTime() + 60_000));
  assert.equal(out.charged, 1);
  const sub1 = await subA();
  assert.equal(sub1.periodStart.toISOString(), sub0.periodEnd.toISOString());
  assert.ok(sub1.periodEnd > sub0.periodEnd);
  assert.equal((await org(A)).planExpiresAt.toISOString(), sub1.periodEnd.toISOString());
  const renewals = await base.billingPayment.findMany({ where: { orgId: A, reason: "renewal" } });
  assert.deepEqual(renewals.map((p: any) => [p.status, p.method, p.createdBy]), [["paid", "auto", "system"]]);
  // Otra pasada el mismo día no vuelve a cobrar.
  assert.equal((await sweep.sweep(new Date(sub0.periodEnd.getTime() + 120_000))).charged, 0);
});

test("renovación que falla: gracia, reintentos los días 3 y 6 y, sin pago, Gratis el día 7", async () => {
  const s = setup();
  const sub0 = await subscribed(s, true);
  const end = sub0.periodEnd.getTime();
  const sweep = new BillingRenewalsService(prisma, s.svc);

  s.fake.nextChargeFails = "Fondos insuficientes";
  await sweep.sweep(new Date(end + 60_000));
  let sub = await subA();
  assert.equal(sub.status, "past_due");
  assert.equal(sub.graceEndsAt.toISOString(), new Date(end + 7 * DAY).toISOString());
  assert.equal(sub.nextAttemptAt.toISOString(), new Date(end + 3 * DAY).toISOString());
  assert.equal(sub.lastFailure, "Fondos insuficientes");
  assert.equal((await org(A)).plan, "pro", "conserva el plan en la gracia");

  await sweep.sweep(new Date(end + 2 * DAY));
  assert.equal((await subA()).attempts, 1, "antes del día 3 no se reintenta");
  s.fake.nextChargeFails = "Fondos insuficientes";
  await sweep.sweep(new Date(end + 3 * DAY + 60_000));
  sub = await subA();
  assert.equal(sub.attempts, 2);
  assert.equal(sub.nextAttemptAt.toISOString(), new Date(end + 6 * DAY).toISOString());

  s.fake.nextChargeFails = "Fondos insuficientes";
  await sweep.sweep(new Date(end + 6 * DAY + 60_000));
  assert.equal((await subA()).nextAttemptAt, null);
  const out = await sweep.sweep(new Date(end + 7 * DAY + 60_000));
  assert.equal(out.ended, 1);
  assert.equal((await subA()).status, "ended");
  assert.equal((await org(A)).plan, "free", "pasa a Gratis sin borrar nada");
});

test("pagar en la gracia reactiva el plan desde el vencimiento", async () => {
  const s = setup();
  const sub0 = await subscribed(s, false);
  const end = sub0.periodEnd.getTime();
  await new BillingRenewalsService(prisma, s.svc).sweep(new Date(end + 60_000));
  assert.equal((await subA()).status, "past_due", "sin tarjeta, al vencer queda pendiente de pago");

  // No deja cambiar de plan con la deuda pendiente.
  await assert.rejects(s.inA(() => s.svc.startCheckout({ kind: "plan", plan: "business", period: "month", method: "link" }, `${A}_admin`)), /pendiente/);
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  s.fake.payCheckout(tokenOf((r as any).url));
  await s.svc.confirm(tokenOf((r as any).url));
  const sub1 = await subA();
  assert.equal(sub1.status, "active");
  assert.equal(sub1.periodStart.toISOString(), sub0.periodEnd.toISOString());
  assert.equal(sub1.graceEndsAt, null);
});

test("sin tarjeta se puede pagar la renovación por adelantado en la última semana", async () => {
  const s = setup();
  await subscribed(s, false);
  await base.billingSubscription.update({ where: { orgId: A }, data: { periodEnd: new Date(Date.now() + 5 * DAY) } });
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  assert.equal(r.status, "redirect");
  const p = await base.billingPayment.findUnique({ where: { id: r.paymentId! } });
  assert.equal(p.reason, "renewal");
  // Antes de la última semana sigue sin hacer falta.
  await base.billingSubscription.update({ where: { orgId: A }, data: { periodEnd: new Date(Date.now() + 20 * DAY) } });
  await assert.rejects(s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`)), /Ya tienes este plan/);
});

test("cancelar la renovación termina en Gratis al vencer, sin gracia ni cobro", async () => {
  const s = setup();
  const sub0 = await subscribed(s, true);
  await s.inA(() => s.svc.cancelRenewal(`${A}_admin`));
  const out = await new BillingRenewalsService(prisma, s.svc).sweep(new Date(sub0.periodEnd.getTime() + 60_000));
  assert.deepEqual([out.charged, out.ended], [0, 1]);
  assert.equal((await org(A)).plan, "free");
});

test("subir de plan cobra la diferencia y cambia al momento; bajar queda para la renovación", async () => {
  const s = setup();
  await subscribed(s, true);
  // Mitad del periodo: de Pro (49) a Empresa (149) son unos 50 dólares.
  const now = Date.now();
  await base.billingSubscription.update({ where: { orgId: A }, data: { periodStart: new Date(now - 15 * DAY), periodEnd: new Date(now + 15 * DAY) } });
  const up = await s.inA(() => s.svc.startCheckout({ kind: "plan", plan: "business", period: "month", method: "card" }, `${A}_admin`));
  assert.equal(up.status, "paid");
  const p = await base.billingPayment.findUnique({ where: { id: up.paymentId! } });
  assert.equal(p.reason, "upgrade");
  assert.ok(Math.abs(p.amountCents - 5000) <= 10, `diferencia ${p.amountCents}`);
  assert.equal((await org(A)).plan, "business");
  assert.equal((await subA()).plan, "business");

  const down = await s.inA(() => s.svc.startCheckout({ kind: "plan", plan: "starter", period: "year", method: "card" }, `${A}_admin`));
  assert.equal(down.status, "scheduled");
  const sub = await subA();
  assert.deepEqual([sub.plan, sub.pendingPlan, sub.pendingPeriod], ["business", "starter", "year"]);
  assert.equal((await org(A)).plan, "business", "sigue lo pagado hasta la renovación");

  // En la renovación entra lo pedido, al precio de lo pedido.
  const out = await new BillingRenewalsService(prisma, s.svc).sweep(new Date(sub.periodEnd.getTime() + 60_000));
  assert.equal(out.charged, 1);
  const ren = await base.billingPayment.findFirst({ where: { orgId: A, reason: "renewal" } });
  assert.deepEqual([ren.plan, ren.period, ren.amountCents], ["starter", "year", 18200]);
  assert.equal((await org(A)).plan, "starter");
});

test("tokens extra con tarjeta guardada: un clic y aparecen", async () => {
  const s = setup();
  await subscribed(s, true);
  const r = await s.inA(() => s.svc.startCheckout({ kind: "pack", pack: "20m", method: "card" }, `${A}_admin`));
  assert.equal(r.status, "paid");
  const packs = await base.aiPack.findMany({ where: { orgId: A } });
  assert.equal(packs.length, 1);
  assert.equal(packs[0].tokens, 20_000_000);
  assert.equal(packs[0].priceCents, 1200);
  const days = (packs[0].expiresAt.getTime() - Date.now()) / DAY;
  assert.ok(days > 179 && days < 186, "valen 6 meses");
});

test("el barrido no toca a las empresas llevadas a mano, y pregunta por los pagos que siguen a medias", async () => {
  const s = setup();
  await base.organization.update({ where: { id: B }, data: { plan: "pro", planExpiresAt: new Date(Date.now() - 30 * DAY) } });
  const sweep = new BillingRenewalsService(prisma, s.svc);

  // Un pago único que se pagó en la pasarela pero cuyo aviso nunca llegó.
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  s.fake.payCheckout(tokenOf((r as any).url));
  await base.billingPayment.update({ where: { id: r.paymentId! }, data: { createdAt: new Date(Date.now() - 30 * 60_000) } });
  // Y otro, de otra empresa, abandonado hace más de un día.
  const old = await s.inB(() => s.svc.startCheckout({ kind: "pack", pack: "20m", method: "link" }, `${B}_admin`));
  await base.billingPayment.update({ where: { id: old.paymentId! }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });

  const out = await sweep.sweep(new Date());
  assert.equal(out.rechecked, 2);
  assert.equal((await org(A)).plan, "pro", "el pago confirmado por el barrido activa el plan");
  assert.equal((await base.billingPayment.findUnique({ where: { id: old.paymentId! } })).status, "expired");
  assert.equal((await org(B)).plan, "pro", "una empresa sin suscripción no baja a Gratis");
});

// ── Avisos ──────────────────────────────────────────────────

/** Un correo de prueba que apunta lo que se manda. */
function mailbox() {
  const sent: { to: string; subject: string; text: string }[] = [];
  return {
    sent,
    transport: { sendMail: async (m: { to: string; subject: string; text?: string }) => (sent.push({ to: m.to, subject: m.subject, text: m.text ?? "" }), {}) },
  };
}
async function setupWithMail() {
  const { SystemMailer } = await import("../src/modules/auth/system-mailer");
  const box = mailbox();
  const fake = new FakeGateway("https://api.driony.test/api/v1/billing/gateway/fake");
  const svc = new BillingService(prisma, tenant, fake, new SystemMailer(box.transport));
  return { fake, svc, box, inA: <T>(fn: () => Promise<T>) => ctx.runInOrg(A, fn), inB: <T>(fn: () => Promise<T>) => ctx.runInOrg(B, fn) };
}

test("prueba gratis: un correo 3 días antes de que termine, una sola vez y aunque no haya pasarela; nada si ya paga un plan", async () => {
  const { SystemMailer } = await import("../src/modules/auth/system-mailer");
  const box = mailbox();
  const svc = new BillingService(prisma, tenant, null, new SystemMailer(box.transport));
  const sweep = new BillingRenewalsService(prisma, svc);
  const now = new Date();
  await base.organization.update({ where: { id: A }, data: { trialEndsAt: new Date(now.getTime() + 2.5 * DAY) } });
  await base.organization.update({ where: { id: B }, data: { trialEndsAt: new Date(now.getTime() + 5 * DAY) } });

  await sweep.sweep(now);
  assert.deepEqual(box.sent.map((m) => m.to), ["admin@acme-b.test"], "solo a la que le quedan 3 días o menos");
  assert.match(box.sent[0]!.subject, /Tu prueba de Pro termina el/);
  assert.match(box.sent[0]!.text, /Gratis sin perder nada/);

  await sweep.sweep(new Date(now.getTime() + 60_000));
  assert.equal(box.sent.length, 1, "una sola vez por prueba");

  await base.organization.update({ where: { id: B }, data: { plan: "pro", trialEndsAt: new Date(now.getTime() + 2 * DAY) } });
  await sweep.sweep(new Date(now.getTime() + 120_000));
  assert.equal(box.sent.length, 1, "si ya paga un plan, no se le avisa");
});

/** Una empresa que usó su prueba: un número en coexistencia, dos chats atendidos por la IA y una oportunidad. */
async function seedTrialUse(orgId: string) {
  await base.whatsappConnection.create({ data: { orgId, phoneNumberId: `pn_${orgId}`, accessToken: "x", mode: "coexistence" } });
  const pipeline = await base.pipeline.create({ data: { orgId, name: "Ventas" } });
  const stage = await base.pipelineStage.create({ data: { orgId, pipelineId: pipeline.id, name: "Nuevo", order: 0 } });
  for (const [i, replies] of [3, 1].entries()) {
    const contact = await base.contact.create({ data: { orgId, phone: `+5199900011${i}` } });
    const conv = await base.conversation.create({ data: { orgId, contactId: contact.id } });
    await base.message.create({ data: { orgId, conversationId: conv.id, direction: "INBOUND", type: "TEXT", author: "CONTACT", content: "Hola" } });
    for (let r = 0; r < replies; r++) {
      await base.message.create({ data: { orgId, conversationId: conv.id, direction: "OUTBOUND", type: "TEXT", author: "AI", content: "¡Hola!" } });
    }
    if (i === 0) await base.deal.create({ data: { orgId, contactId: contact.id, stageId: stage.id, title: "Pedido" } });
  }
}
const trialNotice = (orgId: string, kind: string) => base.billingEvent.findFirst({ where: { orgId, kind: "notice", dedupeKey: { startsWith: `notice:${kind}:` } } });

test("prueba gratis: tres correos (3 días antes, el último día y 3 días después), cada uno una vez y con lo que la empresa usó", async () => {
  const { SystemMailer } = await import("../src/modules/auth/system-mailer");
  const box = mailbox();
  const svc = new BillingService(prisma, tenant, null, new SystemMailer(box.transport));
  const sweep = new BillingRenewalsService(prisma, svc);
  const now = new Date();
  const ends = new Date(now.getTime() + 2.9 * DAY);
  await base.organization.update({ where: { id: A }, data: { createdAt: new Date(now.getTime() - 4 * DAY), trialEndsAt: ends } });
  await seedTrialUse(A);

  await sweep.sweep(now);
  assert.equal(box.sent.length, 1);
  assert.match(box.sent[0]!.subject, /^Tu prueba de Pro termina el /);
  assert.match(box.sent[0]!.text, /tu agente de IA atendió 2 chats y envió 4 respuestas, y se creó 1 oportunidad\./, "sus números, contados de sus datos");
  assert.match(box.sent[0]!.text, /por lo que usaste te alcanza con Inicial \(USD 19 al mes\); seguir con Pro cuesta USD 49 al mes/);
  assert.doesNotMatch(box.sent[0]!.text, /periodo pagado/, "sin pasarela no se habla de pagar ahora");
  const first = await trialNotice(A, "trial_ending");
  assert.deepEqual(first.details, { kind: "trial_ending", stage: "used", fit: "starter", to: 1, sent: 1, failed: 0 }, "queda apuntado cómo salió");

  await sweep.sweep(new Date(now.getTime() + 10 * 60_000));
  assert.equal(box.sent.length, 1, "una sola vez");

  const lastDay = new Date(ends.getTime() - 0.4 * DAY);
  await sweep.sweep(lastDay);
  assert.equal(box.sent.length, 2);
  assert.equal(box.sent[1]!.subject, "Último día de tu prueba de Pro");
  assert.match(box.sent[1]!.text, /Esto cambia en Gratis:\n\n- Las difusiones con plantillas dejan de estar disponibles\./);
  await sweep.sweep(new Date(lastDay.getTime() + 10 * 60_000));
  assert.equal(box.sent.length, 2, "el del último día, una sola vez");

  await sweep.sweep(new Date(ends.getTime() + 1 * DAY));
  assert.equal(box.sent.length, 2, "recién terminada no se le escribe");

  await sweep.sweep(new Date(ends.getTime() + 3 * DAY + 3_600_000));
  assert.equal(box.sent.length, 3);
  assert.equal(box.sent[2]!.subject, "Tu prueba de Pro terminó: tu cuenta sigue en Gratis");
  assert.match(box.sent[2]!.text, /Es el último correo sobre tu prueba\./);
  await sweep.sweep(new Date(ends.getTime() + 4 * DAY));
  assert.equal(box.sent.length, 3, "y ninguno más");
  assert.deepEqual(box.sent.map((m) => m.to), ["admin@acme-b.test", "admin@acme-b.test", "admin@acme-b.test"]);
});

test("prueba gratis: si el primer correo no salió a tiempo, el último día sale solo el del último día", async () => {
  const { SystemMailer } = await import("../src/modules/auth/system-mailer");
  const box = mailbox();
  const sweep = new BillingRenewalsService(prisma, new BillingService(prisma, tenant, null, new SystemMailer(box.transport)));
  const now = new Date();
  await base.organization.update({ where: { id: A }, data: { trialEndsAt: new Date(now.getTime() + 0.5 * DAY) } });
  await sweep.sweep(now);
  assert.deepEqual(box.sent.map((m) => m.subject.replace(/:.*/, "")), ["Último día de tu prueba de Pro"]);
});

test("prueba gratis: sin canal conectado sale la versión que ayuda a conectar, no la que pide pagar", async () => {
  const { SystemMailer } = await import("../src/modules/auth/system-mailer");
  const box = mailbox();
  const sweep = new BillingRenewalsService(prisma, new BillingService(prisma, tenant, null, new SystemMailer(box.transport)));
  const now = new Date();
  await base.organization.update({ where: { id: A }, data: { trialEndsAt: new Date(now.getTime() + 2 * DAY) } });
  await base.organization.update({ where: { id: B }, data: { trialEndsAt: new Date(now.getTime() + 2 * DAY) } });
  await base.whatsappConnection.create({ data: { orgId: B, phoneNumberId: "pn_bill_b", accessToken: "x" } });
  await sweep.sweep(now);
  const a = box.sent.find((m) => m.to === "admin@acme-b.test")!;
  assert.match(a.subject, /tu WhatsApp aún no está conectado$/);
  assert.match(a.text, /https:\/\/acme-b\.driony\.test\/settings\?tab=channels/);
  assert.match(a.text, /https:\/\/driony\.test\/diagnostico/);
  assert.doesNotMatch(a.text, /USD/);
  assert.equal((await trialNotice(A, "trial_ending")).details.stage, "no_channel");
  const b = box.sent.find((m) => m.to === "admin@globex-b.test")!;
  assert.match(b.text, /ya conectaste tu canal, pero todavía no entró ningún chat/);
  assert.equal((await trialNotice(B, "trial_ending")).details.stage, "no_chats");
});

test("prueba gratis: ni a quien ya paga, ni a una suspendida, ni a pruebas que terminaron hace tiempo (un despliegue no las despierta)", async () => {
  const { SystemMailer } = await import("../src/modules/auth/system-mailer");
  const box = mailbox();
  const sweep = new BillingRenewalsService(prisma, new BillingService(prisma, tenant, null, new SystemMailer(box.transport)));
  const now = new Date();
  await base.organization.update({ where: { id: A }, data: { trialEndsAt: new Date(now.getTime() - 20 * DAY) } });
  await base.organization.update({ where: { id: B }, data: { plan: "starter", trialEndsAt: new Date(now.getTime() - 3.5 * DAY) } });
  await sweep.sweep(now);
  assert.equal(box.sent.length, 0);
  await base.organization.update({ where: { id: A }, data: { isActive: false, trialEndsAt: new Date(now.getTime() + 2 * DAY) } });
  await sweep.sweep(now);
  assert.equal(box.sent.length, 0, "suspendida");
  // La que terminó hace 3 días y medio y sigue en Gratis sí recibe el de después.
  await base.organization.update({ where: { id: A }, data: { isActive: true, trialEndsAt: new Date(now.getTime() - 3.5 * DAY) } });
  await sweep.sweep(now);
  assert.deepEqual(box.sent.map((m) => m.subject), ["Tu prueba de Pro terminó"]);
});

test("consola › Pruebas: cada prueba con sus correos, si salieron o por qué no, y el que toca después", async () => {
  const { SystemMailer } = await import("../src/modules/auth/system-mailer");
  const now = new Date();
  const ends = new Date(now.getTime() + 2.5 * DAY);
  await base.organization.update({ where: { id: A }, data: { createdAt: new Date(now.getTime() - 4.5 * DAY), trialEndsAt: ends } });
  await base.organization.update({ where: { id: B }, data: { plan: "starter", trialEndsAt: new Date(now.getTime() - 10 * DAY) } });
  await seedTrialUse(A);

  // El servidor de correo falla: queda apuntado con su motivo.
  const broken = new BillingService(prisma, tenant, null, new SystemMailer({ sendMail: async () => Promise.reject(new Error("SMTP caído")) }));
  await new BillingRenewalsService(prisma, broken).sweep(now);
  let d = await broken.operatorTrials(now);
  assert.equal(d.mailer, true);
  let a = d.rows.find((r) => r.org.id === A)!;
  assert.equal(a.state, "trial");
  assert.deepEqual([a.channels, a.chats, a.aiChats], [1, 2, 2]);
  assert.equal(a.emails.length, 1);
  assert.deepEqual(
    { ...a.emails[0], at: "x" },
    { kind: "trial_ending", at: "x", to: 1, sent: 0, failed: 1, error: "SMTP caído", stage: "used" },
  );
  assert.deepEqual(a.next, { kind: "trial_last_day", at: new Date(ends.getTime() - DAY).toISOString() }, "le toca el del último día");
  assert.equal(d.totals.emailsFailed, 1);
  assert.equal(d.totals.emailsSent, 0);
  const b = d.rows.find((r) => r.org.id === B)!;
  assert.equal(b.state, "paid");
  assert.equal(b.planName, "Inicial");
  assert.equal(b.next, null, "a quien ya paga no le toca ninguno");
  assert.ok(d.rows.findIndex((r) => r.org.id === A) < d.rows.findIndex((r) => r.org.id === B), "de la que termina más tarde a la que terminó antes");
  assert.ok(d.totals.running >= 1 && d.totals.paid >= 1);

  // Sin correo del sistema: se apunta que no salió y por qué.
  await base.$executeRawUnsafe("DELETE FROM billing_events");
  const silent = new BillingService(prisma, tenant, null);
  await new BillingRenewalsService(prisma, silent).sweep(now);
  d = await silent.operatorTrials(now);
  assert.equal(d.mailer, false);
  a = d.rows.find((r) => r.org.id === A)!;
  assert.deepEqual([a.emails[0]!.sent, a.emails[0]!.to], [0, 0]);
  assert.match(a.emails[0]!.error!, /no tiene correo del sistema/);

  // Cuando sale bien, y una prueba de hace más de 30 días ya no aparece.
  await base.$executeRawUnsafe("DELETE FROM billing_events");
  await base.organization.update({ where: { id: B }, data: { trialEndsAt: new Date(now.getTime() - 45 * DAY) } });
  const box = mailbox();
  const ok = new BillingService(prisma, tenant, null, new SystemMailer(box.transport));
  await new BillingRenewalsService(prisma, ok).sweep(now);
  d = await ok.operatorTrials(now);
  a = d.rows.find((r) => r.org.id === A)!;
  assert.deepEqual([a.emails[0]!.sent, a.emails[0]!.failed, a.emails[0]!.error], [1, 0, null]);
  assert.equal(d.totals.emailsSent, 1);
  assert.equal(d.rows.some((r) => r.org.id === B), false);
});

test("avisos: pago recibido, cobro fallido y paso a Gratis, a los administradores de la empresa", async () => {
  const s = await setupWithMail();
  const sub0 = await subscribed(s as any, true);
  assert.deepEqual(s.box.sent.map((m) => m.to), ["admin@acme-b.test"]);
  assert.match(s.box.sent[0]!.subject, /Recibimos tu pago/);

  const sweep = new BillingRenewalsService(prisma, s.svc);
  s.fake.nextChargeFails = "Tarjeta bloqueada";
  await sweep.sweep(new Date(sub0.periodEnd.getTime() + 60_000));
  assert.match(s.box.sent.at(-1)!.subject, /No pudimos cobrar/);
  assert.match(s.box.sent.at(-1)!.text, /Volveremos a intentarlo el/, "dice cuándo se reintenta");
  const state = await s.inA(() => s.svc.state());
  assert.ok(state.subscription?.nextAttemptAt, "la pantalla sabe cuándo se reintenta");

  s.fake.nextChargeFails = "Tarjeta bloqueada";
  await sweep.sweep(new Date(sub0.periodEnd.getTime() + 3 * DAY + 60_000));
  s.fake.nextChargeFails = "Tarjeta bloqueada";
  await sweep.sweep(new Date(sub0.periodEnd.getTime() + 6.5 * DAY));
  const lastFail = s.box.sent.filter((m) => /No pudimos cobrar/.test(m.subject)).at(-1)!;
  assert.doesNotMatch(lastFail.text, /Volveremos a intentarlo/, "el último intento no promete otro");
  assert.ok(s.box.sent.some((m) => /último día/i.test(m.subject)), "aviso del último día de gracia");
  await sweep.sweep(new Date(sub0.periodEnd.getTime() + 7 * DAY + 60_000));
  assert.match(s.box.sent.at(-1)!.subject, /Gratis/);
});

test("avisos sin tarjeta: 7 y 3 días antes, una sola vez cada uno; con tarjeta, solo en periodos largos", async () => {
  const s = await setupWithMail();
  const sub0 = await subscribed(s as any, false);
  const sweep = new BillingRenewalsService(prisma, s.svc);
  const end = sub0.periodEnd.getTime();
  const before = s.box.sent.length;

  await sweep.sweep(new Date(end - 6.5 * DAY));
  await sweep.sweep(new Date(end - 6.4 * DAY));
  const sevenDay = s.box.sent.slice(before);
  assert.equal(sevenDay.length, 1, "una sola vez");
  assert.match(sevenDay[0]!.subject, /pagar/i);
  await sweep.sweep(new Date(end - 2.5 * DAY));
  assert.equal(s.box.sent.length, before + 2, "el de 3 días");

  // Con tarjeta: un año avisa 7 días antes; un mes no.
  const t = await setupWithMail();
  await base.billingSubscription.deleteMany({ where: { orgId: A } });
  await base.billingCustomer.deleteMany({ where: { orgId: A } });
  const sub1 = await subscribed(t as any, true);
  const n = t.box.sent.length;
  await new BillingRenewalsService(prisma, t.svc).sweep(new Date(sub1.periodEnd.getTime() - 6 * DAY));
  assert.equal(t.box.sent.length, n, "mensual con tarjeta: sin aviso previo");
  await base.billingSubscription.update({ where: { orgId: A }, data: { period: "year" } });
  await new BillingRenewalsService(prisma, t.svc).sweep(new Date(sub1.periodEnd.getTime() - 6 * DAY));
  assert.equal(t.box.sent.length, n + 1);
  assert.match(t.box.sent.at(-1)!.subject, /se renueva/i);
});

test("sin correo del sistema configurado, los avisos quedan en la bitácora y nada falla", async () => {
  const s = setup();
  await subscribed(s, true);
  const ev = await base.billingEvent.findFirst({ where: { orgId: A, kind: "notice", dedupeKey: { startsWith: "notice:paid:" } } });
  assert.ok(ev, "queda constancia del aviso");
});

test("el plan de la empresa trae el cobro para los administradores, y nada para los vendedores", async () => {
  const s = setup();
  const sub0 = await subscribed(s, true);
  s.fake.nextChargeFails = "Fondos insuficientes";
  await new BillingRenewalsService(prisma, s.svc).sweep(new Date(sub0.periodEnd.getTime() + 60_000));
  const { PlansService } = await import("../src/modules/plans/plans.service");
  const packs = { active: async () => [] } as any;
  const plans = new PlansService(prisma, tenant, packs, s.svc);
  const admin = await s.inA(() => plans.mine("ADMIN"));
  assert.equal(admin.billing?.subscription?.status, "past_due");
  assert.equal(admin.billing?.subscription?.lastFailure, "Fondos insuficientes");
  assert.deepEqual(admin.billing?.card, { brand: "Visa", last4: "0366" });
  const seller = await s.inA(() => plans.mine("AGENT"));
  assert.equal(seller.billing, null);
});

// ── Consola del operador ────────────────────────────────────

test("la consola ve el cobro de una empresa y puede cancelar su renovación, con constancia de quién", async () => {
  const s = setup();
  await subscribed(s, true);
  // Fuera de cualquier empresa, como la consola.
  const before = await s.svc.forOperator(A);
  assert.equal(before?.subscription?.status, "active");
  assert.deepEqual(before?.card, { brand: "Visa", last4: "0366" });
  assert.ok(before!.payments.length >= 1);

  await s.svc.operatorCancel(A, "operador@driony.test");
  assert.equal((await subA()).cancelAtPeriodEnd, true);
  const ev = await base.billingEvent.findFirst({ where: { orgId: A, kind: "renewal_canceled" } });
  assert.equal(ev.details.by, "operador@driony.test");
  assert.equal(ev.details.operator, true);
  assert.equal((await s.svc.forOperator(B))?.subscription, null, "otra empresa, sin suscripción");
});

// ── Cableado de Nest ────────────────────────────────────────

// ── Saldo de referidos ──────────────────────────────────────

/** Saldo puesto a mano, como lo haría el operador. */
const credit = (orgId: string, cents: number) => base.billingCredit.create({ data: { orgId, kind: "adjust", cents, createdBy: "test" } });
const balance = async (orgId: string): Promise<number> => (await base.billingCredit.aggregate({ where: { orgId }, _sum: { cents: true } }))._sum.cents ?? 0;
const pay = (id: string) => base.billingPayment.findUnique({ where: { id } });
const creditRows = (orgId: string, kind: string) => base.billingCredit.findMany({ where: { orgId, kind } });

test("con saldo, el primer pago cobra el resto", async () => {
  const s = setup();
  await credit(A, 1500);
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  assert.equal(r.status, "redirect");
  const p = await pay(r.paymentId!);
  assert.deepEqual([p.status, p.amountCents, p.listCents, p.creditCents, p.method], ["pending", 3400, 4900, 1500, "checkout"]);
  assert.equal(await balance(A), 0, "el saldo queda apartado en el pago");

  s.fake.payCheckout(tokenOf((r as any).url));
  await s.svc.confirm(tokenOf((r as any).url));
  assert.equal((await org(A)).plan, "pro");
  assert.equal(await balance(A), 0);
  const dto = (await s.inA(() => s.svc.state())).payments[0]!;
  assert.deepEqual([dto.amountCents, dto.listCents, dto.creditCents, dto.method], [3400, 4900, 1500, "checkout"]);
});

test("el saldo no se aplica a los paquetes de tokens", async () => {
  const s = setup();
  await credit(A, 1500);
  const r = await s.inA(() => s.svc.startCheckout({ kind: "pack", pack: "20m", method: "link" }, `${A}_admin`));
  const p = await pay(r.paymentId!);
  assert.deepEqual([p.amountCents, p.listCents, p.creditCents], [1200, 1200, 0]);
  assert.equal(await balance(A), 1500);
});

test("pedir otro pago devuelve el saldo del que seguía a medias, y el nuevo lo usa", async () => {
  const s = setup();
  await credit(A, 1500);
  const first = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  const second = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  assert.equal((await pay(first.paymentId!)).status, "canceled");
  assert.deepEqual((await creditRows(A, "returned")).map((c: any) => [c.cents, c.paymentId]), [[1500, first.paymentId]]);
  assert.equal((await pay(second.paymentId!)).creditCents, 1500);
  assert.equal(await balance(A), 0);
});

test("un pago rechazado devuelve el saldo", async () => {
  const s = setup();
  await credit(A, 1500);
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  s.fake.payCheckout(tokenOf((r as any).url), "Tarjeta", false);
  await s.svc.confirm(tokenOf((r as any).url));
  assert.equal((await pay(r.paymentId!)).status, "failed");
  assert.equal(await balance(A), 1500);
  // Un segundo aviso de la pasarela no lo devuelve otra vez.
  await s.svc.confirm(tokenOf((r as any).url));
  assert.equal((await creditRows(A, "returned")).length, 1);
  assert.equal(await balance(A), 1500);
});

test("un pago que nadie termina caduca y devuelve el saldo", async () => {
  const s = setup();
  await credit(A, 1500);
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  await base.billingPayment.update({ where: { id: r.paymentId! }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
  assert.equal(await s.inA(() => s.svc.recheckPayment(r.paymentId!, new Date())), "expired");
  assert.equal(await balance(A), 1500);
  assert.equal((await creditRows(A, "returned")).length, 1);
});

test("un pago con tarjeta que esperaba el registro suelta su saldo al pedir otro", async () => {
  const s = setup();
  await credit(A, 1500);
  const first = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "card" }, `${A}_admin`));
  assert.equal(first.status, "redirect", "sin tarjeta guardada, va a registrarla");
  assert.equal(await balance(A), 0);
  const second = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  assert.deepEqual([(await pay(first.paymentId!)).status, (await pay(first.paymentId!)).failureReason], ["canceled", "Se pidió otro pago"]);
  assert.equal((await pay(second.paymentId!)).creditCents, 1500);
  assert.equal(await balance(A), 0);
});

test("saldo que cubre todo: se paga sin pasar por la pasarela", async () => {
  const s = setup();
  let gatewayCalls = 0;
  const createCheckout = s.fake.createCheckout.bind(s.fake);
  s.fake.createCheckout = async (a) => (gatewayCalls++, createCheckout(a));
  await credit(A, 5000);
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  assert.equal(r.status, "paid");
  const p = await pay(r.paymentId!);
  assert.deepEqual([p.status, p.method, p.amountCents, p.listCents, p.creditCents, p.mediaLabel], ["paid", "credit", 0, 4900, 4900, "Saldo"]);
  assert.equal(gatewayCalls, 0, "no se le pide nada a la pasarela");
  const o = await org(A);
  assert.equal(o.plan, "pro");
  assert.ok(o.planExpiresAt > new Date(Date.now() + 27 * DAY));
  assert.equal(await balance(A), 100, "lo que sobra queda para el siguiente pago");
});

test("saldo que cubre todo con «con tarjeta»: tampoco pide registrar la tarjeta", async () => {
  const s = setup();
  await credit(A, 4900);
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "card" }, `${A}_admin`));
  assert.equal(r.status, "paid");
  assert.equal((await org(A)).plan, "pro");
  assert.equal(await base.billingCustomer.count({ where: { orgId: A } }), 0);
});

test("un resto menor de un dólar no se cobra", async () => {
  const s = setup();
  await credit(A, 4850);
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  assert.equal(r.status, "paid");
  const p = await pay(r.paymentId!);
  assert.deepEqual([p.amountCents, p.creditCents, p.method], [0, 4850, "credit"]);
  assert.equal(await balance(A), 0);
});

test("sin saldo, el pago es el de siempre y no deja movimientos", async () => {
  const s = setup();
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  const p = await pay(r.paymentId!);
  assert.deepEqual([p.amountCents, p.listCents, p.creditCents, p.method], [4900, 4900, 0, "checkout"]);
  s.fake.payCheckout(tokenOf((r as any).url));
  await s.svc.confirm(tokenOf((r as any).url));
  assert.equal(await base.billingCredit.count(), 0);
});

test("dos pagos a la vez no gastan el mismo saldo", async () => {
  const s = setup();
  await credit(A, 1500);
  const start = () => s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  await Promise.allSettled([start(), start()]);
  const pending = await base.billingPayment.findMany({ where: { orgId: A, status: "pending" } });
  const held = pending.reduce((n: number, p: any) => n + p.creditCents, 0);
  assert.ok(held <= 1500, `apartado ${held} de 1500`);
  assert.ok((await balance(A)) >= 0, "el saldo nunca queda en negativo");
  assert.equal(held + (await balance(A)), 1500, "ni se pierde ni se duplica");
});

test("apartar saldo espera al candado de la empresa: no se lee un saldo que otro está gastando", async () => {
  const s = setup();
  const { lockCredit } = await import("../src/modules/billing/billing-credit");
  // El punto exacto donde se aparta el saldo.
  class Probe extends BillingService {
    create() {
      return this.createPayment(A, { kind: "plan", reason: "first", plan: "pro", period: "month", amountCents: 4900 }, "checkout", "test");
    }
  }
  const probe = new Probe(prisma, tenant, s.fake);
  await credit(A, 1500);

  // Otra operación tiene el candado y, antes de soltarlo, gasta el saldo.
  const order: string[] = [];
  let release!: () => void;
  const waiting = new Promise<void>((r) => (release = r));
  const other = base.$transaction(
    async (tx: any) => {
      await lockCredit(tx, A);
      order.push("candado tomado");
      await waiting;
      await tx.billingCredit.create({ data: { orgId: A, kind: "adjust", cents: -1500, createdBy: "test" } });
      order.push("saldo gastado por otro");
    },
    { timeout: 15_000 },
  );
  while (!order.length) await new Promise((r) => setTimeout(r, 10));

  const creating = ctx.runInOrg(A, () => probe.create()).then((p: any) => (order.push("pago creado"), p));
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(order, ["candado tomado"], "el pago no lee el saldo mientras otro tiene el candado");
  release();
  await other;
  const p = await creating;
  assert.deepEqual(order, ["candado tomado", "saldo gastado por otro", "pago creado"]);
  assert.equal(p.creditCents, 0, "ve el saldo ya gastado");
  assert.equal(await balance(A), 0, "el saldo no queda en negativo");
});

// ── Renovaciones con saldo y la cifra antes de pagar ────────

test("renovación cubierta por saldo y sin tarjeta: se renueva sola, sin pedir el pago", async () => {
  const s = await setupWithMail();
  const sub0 = await subscribed(s as any, false);
  await credit(A, 4900);
  s.box.sent.length = 0;
  const sweep = new BillingRenewalsService(prisma, s.svc);
  const out = await sweep.sweep(new Date(sub0.periodEnd.getTime() + 60_000));
  assert.equal(out.charged, 1);
  const sub1 = await subA();
  assert.equal(sub1.status, "active");
  assert.equal(sub1.periodStart.toISOString(), sub0.periodEnd.toISOString());
  assert.ok(sub1.periodEnd > sub0.periodEnd);
  const renewals = await base.billingPayment.findMany({ where: { orgId: A, reason: "renewal" } });
  assert.deepEqual(renewals.map((p: any) => [p.status, p.method, p.amountCents, p.creditCents]), [["paid", "credit", 0, 4900]]);
  assert.equal(await balance(A), 0);
  assert.deepEqual(s.box.sent.map((m) => m.subject), ["Tu plan Pro se pagó con tu saldo"], "ni «toca pagar» ni «USD 0»");
  // Otra pasada no la renueva otra vez.
  assert.equal((await sweep.sweep(new Date(sub0.periodEnd.getTime() + 120_000))).charged, 0);
});

test("con saldo que cubre la renovación no se mandan avisos de «toca pagar»", async () => {
  const s = await setupWithMail();
  const sub0 = await subscribed(s as any, false);
  await credit(A, 4900);
  s.box.sent.length = 0;
  const sent = await s.svc.sendReminders(new Date(sub0.periodEnd.getTime() - 2 * DAY));
  assert.equal(sent, 0);
  assert.deepEqual(s.box.sent, []);
});

test("con saldo parcial y sin tarjeta, «toca pagar» pide solo el resto", async () => {
  const s = await setupWithMail();
  const sub0 = await subscribed(s as any, false);
  await credit(A, 1500);
  s.box.sent.length = 0;
  await s.svc.sendReminders(new Date(sub0.periodEnd.getTime() - 2 * DAY));
  assert.equal(s.box.sent.length, 1);
  assert.match(s.box.sent[0]!.text, /paga USD 34 desde Driony/);
  assert.match(s.box.sent[0]!.text, /USD 15 de tu saldo de referidos/);
});

test("renovación cancelada: termina en Gratis y no gasta saldo", async () => {
  const s = setup();
  const sub0 = await subscribed(s, false);
  await credit(A, 4900);
  await s.inA(() => s.svc.cancelRenewal(`${A}_admin`));
  const sweep = new BillingRenewalsService(prisma, s.svc);
  assert.equal((await sweep.sweep(new Date(sub0.periodEnd.getTime() + 60_000))).ended, 1);
  assert.equal((await org(A)).plan, "free");
  assert.equal(await balance(A), 4900);
});

test("con tarjeta y saldo parcial, la renovación cobra el resto", async () => {
  const s = setup();
  const sub0 = await subscribed(s, true);
  await credit(A, 1500);
  const charged: number[] = [];
  const chargeSavedCard = s.fake.chargeSavedCard.bind(s.fake);
  s.fake.chargeSavedCard = async (a) => (charged.push(a.amountCents), chargeSavedCard(a));
  const sweep = new BillingRenewalsService(prisma, s.svc);
  assert.equal((await sweep.sweep(new Date(sub0.periodEnd.getTime() + 60_000))).charged, 1);
  assert.deepEqual(charged, [3400]);
  const renewal = await base.billingPayment.findFirst({ where: { orgId: A, reason: "renewal" } });
  assert.deepEqual([renewal.status, renewal.amountCents, renewal.listCents, renewal.creditCents], ["paid", 3400, 4900, 1500]);
  assert.equal(await balance(A), 0);
});

test("una renovación con tarjeta que falla devuelve el saldo, y el reintento lo vuelve a usar", async () => {
  const s = setup();
  const sub0 = await subscribed(s, true);
  await credit(A, 1500);
  const sweep = new BillingRenewalsService(prisma, s.svc);
  s.fake.nextChargeFails = "Fondos insuficientes";
  assert.equal((await sweep.sweep(new Date(sub0.periodEnd.getTime() + 60_000))).failed, 1);
  assert.equal(await balance(A), 1500, "el saldo vuelve al fallar el cobro");
  assert.equal((await sweep.sweep(new Date(sub0.periodEnd.getTime() + 3 * DAY + 60_000))).charged, 1);
  assert.equal(await balance(A), 0);
  assert.equal((await subA()).status, "active");
});

test("quote: la cifra antes de pagar, sin escribir nada", async () => {
  const s = setup();
  await credit(A, 1500);
  const q = await s.inA(() => s.svc.quote({ ...PRO, method: "link" }));
  assert.deepEqual(q, { action: "pay", description: "Plan Pro, 1 mes", priceCents: 4900, creditCents: 1500, chargeCents: 3400, currency: "USD", message: null });
  assert.equal(await base.billingPayment.count(), 0);
  assert.equal(await balance(A), 1500);

  const pack = await s.inA(() => s.svc.quote({ kind: "pack", pack: "20m", method: "link" }));
  assert.deepEqual([pack.priceCents, pack.creditCents, pack.chargeCents], [1200, 0, 1200], "a los tokens no se les aplica saldo");
});

test("quote: cuenta el saldo apartado por un pago a medias, que se soltará al pagar", async () => {
  const s = setup();
  await credit(A, 1500);
  await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${A}_admin`));
  assert.equal(await balance(A), 0);
  const q = await s.inA(() => s.svc.quote({ ...PRO, method: "link" }));
  assert.deepEqual([q.priceCents, q.creditCents, q.chargeCents], [4900, 1500, 3400]);
});

test("quote: bajar de plan no se cobra y no deja el cambio pedido", async () => {
  const s = setup();
  await subscribed(s, false);
  const q = await s.inA(() => s.svc.quote({ kind: "plan", plan: "starter", period: "month", method: "link" }));
  assert.deepEqual([q.action, q.chargeCents, q.message], ["scheduled", 0, "El cambio se aplica en tu próxima renovación."]);
  assert.equal((await subA()).pendingPlan, null, "preguntar no cambia nada");
  // Pedirlo de verdad sí lo deja pedido, como siempre.
  await s.inA(() => s.svc.startCheckout({ kind: "plan", plan: "starter", period: "month", method: "link" }, `${A}_admin`));
  assert.equal((await subA()).pendingPlan, "starter");
});

test("quote: subir de plan dice la diferencia, menos el saldo", async () => {
  const s = setup();
  const sub0 = await subscribed(s, false);
  await credit(A, 1000);
  const q = await s.inA(() => s.svc.quote({ kind: "plan", plan: "business", period: "month", method: "link" }));
  assert.equal(q.action, "pay");
  assert.equal(q.description, "Cambio a Empresa");
  assert.ok(q.priceCents > 9000 && q.priceCents <= 10000, `casi todo el mes por delante: ${q.priceCents}`);
  assert.equal(q.creditCents, 1000);
  assert.equal(q.chargeCents, q.priceCents - 1000);
  assert.equal((await subA()).plan, sub0.plan);
});

test("state: el saldo y lo que se cobrará en la próxima renovación", async () => {
  const s = setup();
  await subscribed(s, false);
  await credit(A, 1500);
  const st = await s.inA(() => s.svc.state());
  assert.equal(st.creditCents, 1500);
  assert.equal(st.subscription?.nextChargeCents, 3400);
  await credit(A, 4000);
  assert.equal((await s.inA(() => s.svc.state())).subscription?.nextChargeCents, 0, "el saldo cubre la renovación");
});

// ── El premio a quien recomendó ─────────────────────────────

/** Acme recomendó a Globex. */
const refer = () => base.referral.create({ data: { referrerOrgId: A, referredOrgId: B, code: "K7M2QXA" } });
/** La empresa paga por enlace lo que pide, hasta confirmarse. */
async function pays(s: ReturnType<typeof setup>, who: "A" | "B", input: Record<string, unknown> = PRO) {
  const id = who === "A" ? A : B;
  const run = who === "A" ? s.inA : s.inB;
  const r = await run(() => s.svc.startCheckout({ ...(input as any), method: "link" }, `${id}_admin`));
  if (r.status === "redirect") {
    s.fake.payCheckout(tokenOf(r.url));
    await s.svc.confirm(tokenOf(r.url));
  }
  return r;
}

test("el pago del referido da USD 5 de saldo a quien lo recomendó", async () => {
  const s = setup();
  const referral = await refer();
  const r = await pays(s, "B");
  assert.equal((await org(B)).plan, "pro");
  assert.deepEqual((await creditRows(A, "reward")).map((c: any) => [c.cents, c.paymentId, c.referralId]), [[500, r.paymentId, referral.id]]);
  assert.equal(await balance(A), 500);
  assert.equal(await balance(B), 0, "el referido no gana nada por pagar");
  assert.ok((await base.referral.findUnique({ where: { id: referral.id } })).firstPaidAt, "queda cuándo pagó por primera vez");
});

test("el premio es por cada mes que cubre el pago: 6 meses, USD 30; un año, USD 60", async () => {
  for (const [period, cents] of [["half", 3000], ["year", 6000]] as const) {
    for (const t of ["billing_credits", "referrals", "billing_events", "billing_payments", "billing_subscriptions"]) await base.$executeRawUnsafe(`DELETE FROM ${t}`);
    await base.organization.updateMany({ where: { id: { in: [A, B] } }, data: { plan: "free", planExpiresAt: null } });
    const s = setup();
    await refer();
    await pays(s, "B", { kind: "plan", plan: "pro", period });
    assert.equal(await balance(A), cents, period);
  }
});

test("un aviso repetido de la pasarela no da dos premios", async () => {
  const s = setup();
  await refer();
  const r = await s.inB(() => s.svc.startCheckout({ ...PRO, method: "link" }, `${B}_admin`));
  s.fake.payCheckout(tokenOf((r as any).url));
  await Promise.all([s.svc.confirm(tokenOf((r as any).url)), s.svc.confirm(tokenOf((r as any).url))]);
  await s.svc.confirm(tokenOf((r as any).url));
  assert.equal((await creditRows(A, "reward")).length, 1);
  assert.equal(await balance(A), 500);
});

test("la subida de plan y los paquetes de tokens no dan premio", async () => {
  const s = setup();
  await refer();
  await pays(s, "B");
  assert.equal(await balance(A), 500);
  const up = await pays(s, "B", { kind: "plan", plan: "business", period: "month" });
  assert.equal((await pay(up.paymentId!)).reason, "upgrade");
  assert.equal((await org(B)).plan, "business");
  await pays(s, "B", { kind: "pack", pack: "20m" });
  assert.equal(await balance(A), 500, "solo el pago del plan dio premio");
});

test("el premio cuenta aunque el referido pague con su propio saldo", async () => {
  const s = setup();
  await refer();
  await credit(B, 4900);
  const r = await pays(s, "B");
  assert.equal(r.status, "paid");
  assert.equal((await pay(r.paymentId!)).method, "credit");
  assert.equal(await balance(A), 500);
});

test("el premio usa el periodo del pago que se confirma, no el que tenía la suscripción", async () => {
  const s = setup();
  await refer();
  await pays(s, "B");
  assert.equal(await balance(A), 500);
  // Globex pide pasar a pago anual y renueva en su última semana, sin tarjeta.
  await base.billingSubscription.update({ where: { orgId: B }, data: { pendingPeriod: "year", periodEnd: new Date(Date.now() + 2 * DAY) } });
  const renewal = await pays(s, "B", { kind: "plan", plan: "pro", period: "year" });
  assert.deepEqual([(await pay(renewal.paymentId!)).reason, (await pay(renewal.paymentId!)).period], ["renewal", "year"]);
  assert.equal(await balance(A), 500 + 6000);
});

test("quien recomendó está desactivada: el pago del referido se confirma igual y no hay premio", async () => {
  const s = setup();
  await refer();
  await base.organization.update({ where: { id: A }, data: { isActive: false } });
  await pays(s, "B");
  assert.equal((await org(B)).plan, "pro");
  assert.equal(await base.billingCredit.count({ where: { kind: "reward" } }), 0);
});

test("un fallo al dar el premio no cambia el pago del referido", async () => {
  class Broken extends BillingService {
    protected async awardReferral(): Promise<boolean> {
      throw new Error("premio roto");
    }
  }
  const fake = new FakeGateway("https://api.driony.test/api/v1/billing/gateway/fake");
  const svc = new Broken(prisma, tenant, fake);
  await refer();
  const r = await ctx.runInOrg(B, () => svc.startCheckout({ ...PRO, method: "link" }, `${B}_admin`));
  fake.payCheckout(tokenOf((r as any).url));
  assert.deepEqual(await svc.confirm(tokenOf((r as any).url)), { orgSlug: "globex-b", paymentId: r.paymentId });
  assert.equal((await pay(r.paymentId!)).status, "paid");
  assert.equal((await org(B)).plan, "pro");
});

test("el barrido da el premio que faltó, una sola vez, y no premia pagos anteriores al referido", async () => {
  const s = setup();
  const paid = (id: string, paidAt: Date) =>
    base.billingPayment.create({
      data: { id, orgId: B, gateway: "fake", kind: "plan", reason: "renewal", plan: "pro", period: "month", amountCents: 4900, listCents: 4900, currency: "USD", status: "paid", method: "checkout", paidAt },
    });
  await paid("bp_antes", new Date(Date.now() - 3 * DAY));
  await refer();
  await paid("bp_despues", new Date(Date.now() + 60_000));
  const sweep = new BillingRenewalsService(prisma, s.svc);
  const out = await sweep.sweep(new Date(Date.now() + 120_000));
  assert.equal(out.rewarded, 1);
  assert.deepEqual((await creditRows(A, "reward")).map((c: any) => [c.cents, c.paymentId]), [[500, "bp_despues"]]);
  assert.equal((await sweep.sweep(new Date(Date.now() + 180_000))).rewarded, 0, "no lo repite");
  assert.equal(await balance(A), 500);
});

test("premio que llega en la gracia y salda la deuda: el siguiente barrido renueva a quien recomendó", async () => {
  const s = setup();
  await refer();
  const STARTER = { kind: "plan", plan: "starter", period: "month" };
  await pays(s, "A", STARTER);
  const sub0 = await subA();
  // Vence sin tarjeta y sin pago: queda pendiente, en la gracia.
  const sweep = new BillingRenewalsService(prisma, s.svc);
  await sweep.sweep(new Date(sub0.periodEnd.getTime() + 60_000));
  assert.equal((await subA()).status, "past_due");
  await credit(A, 1500);
  // Su referido paga: con USD 5 más, el saldo ya cubre los USD 19 que debe.
  await pays(s, "B");
  assert.equal(await balance(A), 2000);
  // El siguiente barrido la renueva, aunque la gracia no haya terminado ni toque reintento.
  assert.equal((await sweep.sweep(new Date(sub0.periodEnd.getTime() + DAY))).charged, 1);
  const sub1 = await subA();
  assert.equal(sub1.status, "active");
  assert.equal(sub1.periodStart.toISOString(), sub0.periodEnd.toISOString(), "el periodo nuevo cuenta desde el vencimiento");
  assert.equal(await balance(A), 100);
  assert.equal((await org(A)).plan, "starter");
});

test("un solo correo a quien recomendó, la primera vez que su referido paga", async () => {
  const s = await setupWithMail();
  await refer();
  await pays(s as any, "B");
  const avisos = () => s.box.sent.filter((m) => /ya paga su plan/.test(m.subject));
  assert.deepEqual(avisos().map((m) => m.to), ["admin@acme-b.test"], "a los administradores de quien recomendó");
  assert.match(avisos()[0]!.subject, /^Globex ya paga su plan: ganaste USD 5 de saldo$/);
  assert.match(avisos()[0]!.text, /USD 5 por cada mes que siga pagando/);
  // Su siguiente pago da saldo, pero no otro correo.
  await base.billingSubscription.update({ where: { orgId: B }, data: { periodEnd: new Date(Date.now() + 2 * DAY) } });
  await pays(s as any, "B");
  assert.equal(await balance(A), 1000);
  assert.equal(avisos().length, 1);
});

test("con otros importes en los ajustes del programa, el premio y su correo usan los de ahora, también con el programa apagado", async () => {
  // Apagado solo cierra la entrada de referidos nuevos: el que ya existe sigue dando premio.
  await base.referralSettings.create({ data: { id: "default", settings: { enabled: false, welcomeCents: 1000, rewardCentsPerMonth: 750 } } });
  const s = await setupWithMail();
  await refer();
  await pays(s as any, "B", { kind: "plan", plan: "pro", period: "half" });
  assert.equal(await balance(A), 4500, "USD 7.50 por cada uno de los 6 meses");
  const aviso = s.box.sent.find((m) => /ya paga su plan/.test(m.subject))!;
  assert.match(aviso.subject, /ganaste USD 45 de saldo$/);
  assert.match(aviso.text, /USD 7,50 por cada mes que siga pagando/);
});

test("saldo que llega en la gracia por un ajuste o una devolución: el siguiente barrido renueva, sin «último día para pagar»", async () => {
  const s = await setupWithMail();
  const r = await s.inA(() => s.svc.startCheckout({ kind: "plan", plan: "starter", period: "month", method: "link" }, `${A}_admin`));
  s.fake.payCheckout(tokenOf((r as any).url));
  await s.svc.confirm(tokenOf((r as any).url));
  const sub0 = await subA();
  const sweep = new BillingRenewalsService(prisma, s.svc);
  await sweep.sweep(new Date(sub0.periodEnd.getTime() + 60_000));
  assert.equal((await subA()).status, "past_due", "venció sin tarjeta y sin pago");

  // El operador le suma saldo que cubre lo que debe (no es un premio: nadie llama a la renovación).
  await credit(A, 1900);
  s.box.sent.length = 0;
  // El último día de la gracia: antes de avisar de nada, el barrido la renueva con su saldo.
  const lastDay = new Date(sub0.periodEnd.getTime() + 6.5 * DAY);
  const out = await sweep.sweep(lastDay);
  assert.equal(out.charged, 1);
  const sub1 = await subA();
  assert.equal(sub1.status, "active");
  assert.equal(sub1.periodStart.toISOString(), sub0.periodEnd.toISOString());
  assert.equal(await balance(A), 0);
  assert.deepEqual(s.box.sent.map((m) => m.subject), ["Tu plan Inicial se pagó con tu saldo"], "ni «último día para pagar» ni «toca pagar»");
});

test("en la gracia y con saldo que cubre lo que debe no se manda «último día para pagar USD 0»", async () => {
  const s = await setupWithMail();
  const sub0 = await subscribed(s as any, false);
  const graceEndsAt = new Date(sub0.periodEnd.getTime() + 7 * DAY);
  await base.billingSubscription.update({ where: { orgId: A }, data: { status: "past_due", graceEndsAt } });
  await credit(A, 4900);
  s.box.sent.length = 0;
  assert.equal(await s.svc.sendReminders(new Date(graceEndsAt.getTime() - 12 * 3_600_000)), 0);
  assert.deepEqual(s.box.sent, []);
});

// ── Se cobra lo que se mostró ───────────────────────────────

test("si el importe cambió desde que se mostró, no se crea el pago: se dice el importe de ahora", async () => {
  const s = setup();
  await credit(A, 1500);
  const q = await s.inA(() => s.svc.quote({ ...PRO, method: "link" }));
  assert.equal(q.chargeCents, 3400);
  // Entre que vio la cifra y el clic, el saldo cambió (otro administrador, el operador, una renovación).
  await credit(A, -1500);
  await assert.rejects(
    s.inA(() => s.svc.startCheckout({ ...PRO, method: "link", expectedChargeCents: q.chargeCents }, `${A}_admin`)),
    (e: any) => e.getStatus?.() === 409 && /El importe cambió: ahora son USD 49\./.test(e.message),
  );
  assert.equal(await base.billingPayment.count(), 0, "no queda ningún pago creado");
  assert.equal(await balance(A), 0, "ni saldo apartado");
  // Con la cifra que ve ahora, sí.
  const r = await s.inA(() => s.svc.startCheckout({ ...PRO, method: "link", expectedChargeCents: 4900 }, `${A}_admin`));
  assert.equal(r.status, "redirect");
});

test("vio «Pagar con mi saldo» y el saldo ya no alcanza: no se le cobra la tarjeta guardada", async () => {
  const s = setup();
  const reg = await s.inA(() => s.svc.startCardRegistration(`${A}_admin`));
  s.fake.completeCardRegistration(tokenOf(reg.url));
  await s.svc.finishCardRegistration(tokenOf(reg.url), { c: (await base.billingCustomer.findFirst({ where: { orgId: A } })).id });
  let charges = 0;
  const chargeSavedCard = s.fake.chargeSavedCard.bind(s.fake);
  s.fake.chargeSavedCard = async (a) => (charges++, chargeSavedCard(a));

  await credit(A, 4900);
  const q = await s.inA(() => s.svc.quote({ ...PRO, method: "card" }));
  assert.equal(q.chargeCents, 0);
  await credit(A, -4900);
  await assert.rejects(
    s.inA(() => s.svc.startCheckout({ ...PRO, method: "card", expectedChargeCents: 0 }, `${A}_admin`)),
    (e: any) => e.getStatus?.() === 409 && /El importe cambió/.test(e.message),
  );
  assert.equal(charges, 0, "la tarjeta no se tocó");
  assert.equal((await org(A)).plan, "free");
});

test("el importe cambió a favor: el saldo ahora cubre todo, y tampoco se paga sin que lo vea", async () => {
  const s = setup();
  const q = await s.inA(() => s.svc.quote({ ...PRO, method: "link" }));
  assert.equal(q.chargeCents, 4900);
  await credit(A, 4900);
  await assert.rejects(
    s.inA(() => s.svc.startCheckout({ ...PRO, method: "link", expectedChargeCents: 4900 }, `${A}_admin`)),
    (e: any) => e.getStatus?.() === 409 && /tu saldo ya cubre este pago/.test(e.message),
  );
  assert.equal((await org(A)).plan, "free");
  assert.equal(await balance(A), 4900);
});

test("cada parámetro opcional de los servicios del cobro dice qué se inyecta", async () => {
  // Escrito «Servicio | null», Nest lo ve como Object y lo deja vacío en
  // silencio (la pantalla de planes se quedaba sin el cobro). Las pruebas no lo
  // notan: corren con esbuild, que no genera esos metadatos. Se revisa el código.
  const { readFileSync } = await import("node:fs");
  for (const f of [
    "src/modules/billing/billing.service.ts",
    "src/modules/billing/billing-renewals.service.ts",
    "src/modules/billing/billing-public.controller.ts",
    "src/modules/plans/plans.service.ts",
    "src/modules/platform/platform.service.ts",
  ]) {
    const src = readFileSync(f, "utf8");
    const bare = src.match(/@Optional\(\)\s+(?!@Inject\()[^\n]*/g) ?? [];
    assert.deepEqual(bare, [], `${f}: opcional sin @Inject`);
  }
});

// ── La lista general de pagos de la consola ─────────────────────────────

const DIC = { from: new Date("2026-12-01T00:00:00.000Z"), to: new Date("2027-01-01T00:00:00.000Z") };
let nPago = 0;
/** Un pago puesto directo en la base, con sus fechas. */
function pago(orgId: string, o: Record<string, unknown> = {}) {
  nPago += 1;
  return base.billingPayment.create({
    data: {
      orgId,
      gateway: "fake",
      kind: "plan",
      reason: "first",
      plan: "pro",
      period: "month",
      amountCents: 4900,
      currency: "USD",
      status: "paid",
      method: "checkout",
      gatewayToken: `lista-${Date.now()}-${nPago}`,
      ...o,
    },
  });
}

test("la consola ve los pagos de todas las empresas en el periodo, del más reciente al más antiguo, con su empresa y los totales", async () => {
  const s = setup();
  const d = (iso: string) => new Date(iso);
  await pago(A, { createdAt: d("2026-12-05T15:00:00Z"), paidAt: d("2026-12-05T15:02:00Z"), mediaLabel: "Yape" });
  await pago(B, { createdAt: d("2026-12-08T10:00:00Z"), paidAt: d("2026-12-08T10:01:00Z"), listCents: 4900, creditCents: 500, amountCents: 4400, mediaLabel: "Visa" });
  await pago(A, { createdAt: d("2026-12-09T09:00:00Z"), status: "failed", method: "auto", reason: "renewal", failureReason: "Fondos insuficientes" });
  await pago(B, { createdAt: d("2026-12-10T12:00:00Z"), status: "pending", kind: "pack", reason: "pack", plan: null, period: null, pack: "20m", amountCents: 1900 });
  await pago(B, { createdAt: d("2026-12-02T08:00:00Z"), status: "canceled" });
  // Se pidió en noviembre y se confirmó ya en diciembre: cuenta en diciembre.
  await pago(A, { createdAt: d("2026-11-30T23:50:00Z"), paidAt: d("2026-12-01T00:10:00Z") });
  // Fuera del periodo.
  await pago(A, { createdAt: d("2026-11-20T10:00:00Z"), paidAt: d("2026-11-20T10:01:00Z") });
  await pago(B, { createdAt: d("2027-01-01T00:00:00Z"), paidAt: d("2027-01-01T00:01:00Z") });

  // Fuera de cualquier empresa: es la consola.
  const r = await s.svc.operatorPayments(DIC);
  assert.deepEqual(
    r.rows.map((p: any) => [p.org.name, p.status, p.amountCents, p.description]),
    [
      ["Globex", "pending", 1900, "Tokens extra, 20 M"],
      ["Acme", "failed", 4900, "Plan Pro, 1 mes"],
      ["Globex", "paid", 4400, "Plan Pro, 1 mes"],
      ["Acme", "paid", 4900, "Plan Pro, 1 mes"],
      ["Globex", "canceled", 4900, "Plan Pro, 1 mes"],
      ["Acme", "paid", 4900, "Plan Pro, 1 mes"],
    ],
  );
  const conSaldo = r.rows[2];
  assert.deepEqual([conSaldo.org.id, conSaldo.listCents, conSaldo.creditCents, conSaldo.mediaLabel], [B, 4900, 500, "Visa"]);
  assert.equal(r.rows[1].failureReason, "Fondos insuficientes");
  assert.equal(r.rows[3].listCents, 4900, "sin precio guardado, el precio es lo cobrado");
  assert.deepEqual(r.totals, { paidCents: 14200, paidCount: 3, creditCents: 500, failedCount: 1, pendingCount: 1 });
  assert.deepEqual([r.available, r.currency, r.truncated, r.from, r.to], [true, "USD", false, DIC.from.toISOString(), DIC.to.toISOString()]);
});

test("la lista de pagos de la consola tiene tope: da los más recientes, lo avisa y los totales cuentan todos", async () => {
  const s = setup();
  for (const dia of ["03", "04", "05"]) await pago(A, { createdAt: new Date(`2026-12-${dia}T10:00:00Z`), paidAt: new Date(`2026-12-${dia}T10:01:00Z`) });
  const r = await s.svc.operatorPayments(DIC, 2);
  assert.deepEqual(r.rows.map((p: any) => p.paidAt.slice(0, 10)), ["2026-12-05", "2026-12-04"]);
  assert.equal(r.truncated, true);
  assert.deepEqual([r.totals.paidCount, r.totals.paidCents], [3, 14700]);
});

test("la lista de pagos de la consola, sin periodo, es el mes en curso", async () => {
  const s = setup();
  const ahora = new Date();
  await pago(A, { createdAt: ahora, paidAt: ahora });
  await pago(B, { createdAt: new Date(ahora.getTime() - 40 * 86_400_000), paidAt: new Date(ahora.getTime() - 40 * 86_400_000) });
  const r = await s.svc.operatorPayments();
  assert.deepEqual(r.rows.map((p: any) => p.org.name), ["Acme"]);
  const inicio = new Date(Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth(), 1));
  const fin = new Date(Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth() + 1, 1));
  assert.deepEqual([r.from, r.to], [inicio.toISOString(), fin.toISOString()]);
});

test("sin pasarela en el servidor, la consola sigue viendo los pagos que hubo y sabe que el cobro no está activo", async () => {
  await pago(A, { createdAt: new Date("2026-12-05T15:00:00Z"), paidAt: new Date("2026-12-05T15:02:00Z") });
  const sinPasarela = new BillingService(prisma, tenant, null);
  const r = await sinPasarela.operatorPayments(DIC);
  assert.equal(r.available, false);
  assert.equal(r.rows.length, 1);
});

// ── Consola › Correos ───────────────────────────────────────

const TODO = { days: 30, status: "all", group: "all", limit: 50 } as const;
let nAviso = 0;
/** Un aviso apuntado en la bitácora, hace `minutesAgo` minutos. `details: null` = sin nada apuntado. */
const aviso = (orgId: string, kind: string, minutesAgo: number, details: Record<string, unknown> | null, now: Date) =>
  base.billingEvent.create({
    data: {
      orgId,
      kind: "notice",
      dedupeKey: `notice:${kind}:prueba-${++nAviso}`,
      ...(details === null ? {} : { details: { kind, ...details } }),
      createdAt: new Date(now.getTime() - minutesAgo * 60_000),
    },
  });
const OK1 = { to: 1, sent: 1, failed: 0 };

test("consola › Correos: cada aviso con a cuántos iba, a cuántos salió y por qué falló, del más nuevo al más viejo", async () => {
  const { svc } = setup();
  const now = new Date();
  await aviso(A, "trial_ending", 10, { ...OK1, stage: "used", fit: "starter" }, now);
  await aviso(B, "charge_failed", 20, { to: 2, sent: 0, failed: 2, error: "Connection timeout" }, now);
  await aviso(A, "paid", 30, { to: 3, sent: 2, failed: 1, error: "550 buzón lleno" }, now);
  await aviso(B, "referral_first_paid", 40, { to: 0, sent: 0, failed: 0, error: "Este servidor no tiene correo del sistema." }, now);
  await aviso(A, "trial_ended", 50, {}, now); // anterior a que se apuntara la entrega
  // Lo que NO es un aviso por correo no entra: el resto de la bitácora del cobro.
  await base.billingEvent.create({ data: { orgId: A, kind: "payment_created", details: { sent: 1 } } });

  const d = await svc.operatorEmails(TODO, now);
  assert.deepEqual(
    d.rows.map((r) => [r.org.name, r.kind, r.to, r.sent, r.failed, r.error, r.stage]),
    [
      ["Acme", "trial_ending", 1, 1, 0, null, "used"],
      ["Globex", "charge_failed", 2, 0, 2, "Connection timeout", null],
      ["Acme", "paid", 3, 2, 1, "550 buzón lleno", null],
      ["Globex", "referral_first_paid", 0, 0, 0, "Este servidor no tiene correo del sistema.", null],
      ["Acme", "trial_ended", null, null, null, null, null],
    ],
  );
  assert.deepEqual(d.rows[0]!.org, { id: A, name: "Acme", slug: "acme-b" });
  assert.equal(d.rows[0]!.at, new Date(now.getTime() - 10 * 60_000).toISOString());
  assert.deepEqual(d.totals, { all: 5, sent: 1, failed: 3, unknown: 1, byGroup: { trial: 2, billing: 2, referral: 1 } }, "el que salió a medias cuenta como fallo");
  assert.deepEqual([d.days, d.nextCursor, d.mailer, d.sweep], [30, null, false, true]);
});

test("consola › Correos: los filtros de estado y de familia acotan la lista, no las cifras", async () => {
  const { svc } = setup();
  const now = new Date();
  await aviso(A, "trial_ending", 10, OK1, now);
  await aviso(B, "charge_failed", 20, { to: 1, sent: 0, failed: 1, error: "x" }, now);
  await aviso(A, "paid", 30, { to: 3, sent: 2, failed: 1 }, now);
  await aviso(B, "trial_last_day", 40, {}, now);
  const kinds = async (q: Record<string, unknown>) => (await svc.operatorEmails({ ...TODO, ...q } as any, now)).rows.map((r) => r.kind);
  assert.deepEqual(await kinds({ status: "sent" }), ["trial_ending"], "solo los que salieron a todos");
  assert.deepEqual(await kinds({ status: "failed" }), ["charge_failed", "paid"], "los que no salieron y los que salieron a medias");
  assert.deepEqual(await kinds({ group: "trial" }), ["trial_ending", "trial_last_day"]);
  assert.deepEqual(await kinds({ group: "billing" }), ["charge_failed", "paid"]);
  assert.deepEqual(await kinds({ group: "referral" }), []);
  assert.deepEqual(await kinds({ group: "billing", status: "sent" }), []);
  const filtrado = await svc.operatorEmails({ ...TODO, status: "failed", group: "billing" }, now);
  assert.deepEqual(filtrado.totals, { all: 4, sent: 1, failed: 2, unknown: 1, byGroup: { trial: 2, billing: 2, referral: 0 } }, "las cifras siguen siendo las del periodo");
});

test("consola › Correos: el periodo, y buscar por nombre o subdominio de la empresa", async () => {
  const { svc } = setup();
  const now = new Date();
  const HORA = 60;
  await aviso(A, "paid", 7 * 24 * HORA - 60, OK1, now); // hace 7 días menos una hora
  await aviso(A, "canceled", 7 * 24 * HORA + 60, OK1, now); // hace 7 días y una hora
  await aviso(B, "downgraded", 40 * 24 * HORA, OK1, now);
  await aviso(B, "pay_due", 100 * 24 * HORA, OK1, now);
  const kinds = async (q: Record<string, unknown>) => (await svc.operatorEmails({ ...TODO, ...q } as any, now)).rows.map((r) => r.kind);
  assert.deepEqual(await kinds({ days: 7 }), ["paid"]);
  assert.deepEqual(await kinds({ days: 30 }), ["paid", "canceled"]);
  assert.deepEqual(await kinds({ days: 90 }), ["paid", "canceled", "downgraded"]);
  // Buscar: nombre o subdominio, sin distinguir mayúsculas; las cifras son de lo buscado.
  assert.deepEqual(await kinds({ days: 90, q: "ACME" }), ["paid", "canceled"]);
  assert.deepEqual(await kinds({ days: 90, q: "globex-b" }), ["downgraded"]);
  assert.equal((await svc.operatorEmails({ ...TODO, days: 90, q: "glob" }, now)).totals.all, 1);
  // Los comodines escritos se buscan tal cual: no traen todo.
  for (const q of ["%", "_", "a%e", "\\"]) assert.deepEqual(await kinds({ days: 90, q }), [], `«${q}»`);
  assert.deepEqual(await kinds({ days: 90, q: "no-existe" }), []);
});

test("consola › Correos: de página en página, sin repetir ni saltarse ninguno aunque varios tengan la misma hora", async () => {
  const { svc } = setup();
  const now = new Date();
  for (let i = 0; i < 7; i++) await aviso(i % 2 ? A : B, "paid", i < 4 ? 15 : 15 + i, OK1, now); // cuatro con la misma hora exacta
  const todos = (await svc.operatorEmails(TODO, now)).rows.map((r) => r.id);
  assert.equal(todos.length, 7);
  const vistos: string[] = [];
  let cursor: string | undefined;
  let paginas = 0;
  do {
    const p = await svc.operatorEmails({ ...TODO, limit: 3, cursor }, now);
    vistos.push(...p.rows.map((r) => r.id));
    assert.equal(p.totals.all, 7, "las cifras no dependen de la página");
    cursor = p.nextCursor ?? undefined;
    paginas++;
  } while (cursor && paginas < 10);
  assert.equal(paginas, 3);
  assert.deepEqual(vistos, todos, "el mismo orden y los mismos avisos que de una vez");
  // Con lo justo para una página no se ofrece otra.
  assert.equal((await svc.operatorEmails({ ...TODO, limit: 7 }, now)).nextCursor, null);
  // Un cursor que no es de esta lista se rechaza: no vuelve a la primera página en silencio.
  for (const malo of ["x", "2026-12-31~", "~abc", "no-es-fecha~abc", "2026-12-31T00:00:00.000Z~a b"]) {
    await assert.rejects(svc.operatorEmails({ ...TODO, cursor: malo }, now), (e: any) => e.getStatus?.() === 400, `«${malo}»`);
  }
});

test("consola › Correos: un aviso con datos raros o sin datos no rompe la lista", async () => {
  const { svc } = setup();
  const now = new Date();
  await aviso(A, "paid", 10, null, now);
  await aviso(A, "paid", 20, { to: "3", sent: "3", failed: "cero", error: 42, stage: "inventada" }, now);
  await base.billingEvent.create({ data: { orgId: B, kind: "notice", dedupeKey: "notice:raro", details: ["no", "es", "un", "objeto"], createdAt: new Date(now.getTime() - 30 * 60_000) } });
  const d = await svc.operatorEmails(TODO, now);
  assert.deepEqual(
    d.rows.map((r) => [r.kind, r.to, r.sent, r.failed, r.error, r.stage]),
    [
      ["", null, null, null, null, null],
      ["paid", null, null, null, null, null],
      ["", null, null, null, null, null],
    ],
  );
  assert.deepEqual(d.totals, { all: 3, sent: 0, failed: 0, unknown: 3, byGroup: { trial: 0, billing: 1, referral: 0 } });
  assert.deepEqual((await svc.operatorEmails({ ...TODO, status: "failed" }, now)).rows, []);
});

test("consola › Correos: el periodo y las páginas no dependen de la zona horaria del servidor de la base", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const { tenantScopeExtension } = await import("../src/infra/tenant/tenant-scope");
  const lima = new PrismaClient({ datasources: { db: { url: `${DB}${DB.includes("?") ? "&" : "?"}options=-c%20timezone%3DAmerica%2FLima` } } });
  try {
    assert.equal((await lima.$queryRaw<Array<{ tz: string }>>`SELECT current_setting('TimeZone') AS tz`)[0]!.tz, "America/Lima");
    const svc = new BillingService(lima.$extends(tenantScopeExtension) as any, tenant, null);
    const now = new Date();
    await aviso(A, "paid", 7 * 24 * 60 - 60, OK1, now);
    await aviso(A, "canceled", 7 * 24 * 60 + 60, OK1, now);
    await aviso(B, "downgraded", 5, OK1, now);
    const d = await svc.operatorEmails({ ...TODO, days: 7 }, now);
    assert.deepEqual(d.rows.map((r) => r.kind), ["downgraded", "paid"], "ni entra el de hace 7 días y una hora ni se cae el de hace 7 días menos una hora");
    assert.equal(d.rows[0]!.at, new Date(now.getTime() - 5 * 60_000).toISOString(), "la hora sale la que se guardó");
    const p1 = await svc.operatorEmails({ ...TODO, days: 7, limit: 1 }, now);
    const p2 = await svc.operatorEmails({ ...TODO, days: 7, limit: 1, cursor: p1.nextCursor! }, now);
    assert.deepEqual([p1.rows[0]!.kind, p2.rows[0]!.kind, p2.nextCursor], ["downgraded", "paid", null]);
  } finally {
    await lima.$disconnect();
  }
});

test("consola › Correos: lo que manda el barrido de verdad aparece con su resultado, salga o falle", async () => {
  const { SystemMailer } = await import("../src/modules/auth/system-mailer");
  const now = new Date();
  await base.organization.update({ where: { id: A }, data: { trialEndsAt: new Date(now.getTime() + 2.5 * DAY) } });
  const broken = new BillingService(prisma, tenant, null, new SystemMailer({ sendMail: async () => Promise.reject(new Error("SMTP caído")) }));
  await new BillingRenewalsService(prisma, broken).sweep(now);
  let d = await broken.operatorEmails(TODO);
  assert.deepEqual(d.rows.map((r) => [r.org.id, r.kind, r.to, r.sent, r.failed, r.error, r.stage]), [[A, "trial_ending", 1, 0, 1, "SMTP caído", "no_channel"]]);
  assert.deepEqual([d.mailer, d.totals.failed, d.totals.sent], [true, 1, 0]);

  await base.$executeRawUnsafe("DELETE FROM billing_events");
  const box = mailbox();
  const ok = new BillingService(prisma, tenant, null, new SystemMailer(box.transport));
  await new BillingRenewalsService(prisma, ok).sweep(now);
  d = await ok.operatorEmails(TODO);
  assert.deepEqual(d.rows.map((r) => [r.kind, r.to, r.sent, r.failed, r.error]), [["trial_ending", 1, 1, 0, null]]);
  assert.deepEqual([d.totals.sent, d.totals.failed, d.totals.byGroup.trial], [1, 0, 1]);
  assert.equal(box.sent.length, 1);
});

test("consola › Correos: todo aviso que el cobro sabe mandar está en una familia, y lo que llega en la dirección se valida", async () => {
  const { BILLING_NOTICE_KINDS } = await import("../src/modules/billing/billing-emails");
  const { PLATFORM_EMAIL_GROUPS, platformEmailGroupOf, platformEmailsQuerySchema, platformEmailStatus } = await import("@crm/shared");
  for (const k of BILLING_NOTICE_KINDS) assert.ok(platformEmailGroupOf(k), `«${k}» no está en ninguna familia de Consola › Correos`);
  const enFamilias = Object.values(PLATFORM_EMAIL_GROUPS).flat();
  assert.equal(new Set(enFamilias).size, enFamilias.length, "ninguno en dos familias");
  assert.deepEqual([...enFamilias].sort(), [...BILLING_NOTICE_KINDS].sort(), "y ninguna familia nombra un aviso que no existe");
  assert.equal(platformEmailGroupOf("inventado"), null);

  assert.deepEqual(platformEmailsQuerySchema.parse({}), { days: 30, status: "all", group: "all", limit: 50 });
  assert.deepEqual(platformEmailsQuerySchema.parse({ days: "7", status: "failed", group: "trial", q: "  acme ", limit: "20", cursor: "c" }), { days: 7, status: "failed", group: "trial", q: "acme", limit: 20, cursor: "c" });
  for (const malo of [{ days: 5 }, { days: "abc" }, { status: "raro" }, { group: "otra" }, { limit: 0 }, { limit: 201 }, { q: "x".repeat(81) }]) {
    assert.equal(platformEmailsQuerySchema.safeParse(malo).success, false, JSON.stringify(malo));
  }
  assert.deepEqual(
    [{ sent: null, failed: null }, { sent: 0, failed: 0 }, { sent: 0, failed: 2 }, { sent: 2, failed: 1 }, { sent: 2, failed: 0 }, { sent: 1, failed: null }].map(platformEmailStatus),
    ["unknown", "failed", "failed", "partial", "sent", "sent"],
  );
});
