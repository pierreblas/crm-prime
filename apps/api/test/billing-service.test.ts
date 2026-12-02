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
  for (const t of ["billing_events", "billing_payments", "billing_subscriptions", "billing_customers"]) await base.$executeRawUnsafe(`DELETE FROM ${t}`);
  await base.aiPack.deleteMany({ where: { orgId: { in: [A, B] } } });
  await base.organization.updateMany({ where: { id: { in: [A, B] } }, data: { plan: "free", planExpiresAt: null, trialEndsAt: null } });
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
