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
