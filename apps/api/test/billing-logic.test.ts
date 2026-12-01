/**
 * Qué hace un pago confirmado con la suscripción y el plan de la empresa, sin
 * base de datos: primer pago, renovación (también en gracia), subida de plan y
 * paquetes de tokens.
 *
 *   npm run test:billinglogic --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { paymentEffect, type SubState } from "../src/modules/billing/billing.logic";

const d = (iso: string) => new Date(iso);

function sub(over: Partial<SubState> = {}): SubState {
  return {
    plan: "pro",
    period: "month",
    status: "active",
    periodStart: d("2026-11-30T15:00:00Z"),
    periodEnd: d("2026-12-30T15:00:00Z"),
    cancelAtPeriodEnd: false,
    pendingPlan: null,
    pendingPeriod: null,
    graceEndsAt: null,
    nextAttemptAt: null,
    attempts: 0,
    lastFailure: null,
    ...over,
  };
}

test("primer pago: el periodo empieza el día del pago y el plan queda pagado hasta su fin", () => {
  const e = paymentEffect({ sub: null, payment: { kind: "plan", reason: "first", plan: "pro", period: "month" }, paidAt: d("2026-11-30T15:00:00Z") });
  assert.equal(e.sub!.status, "active");
  assert.equal(e.sub!.periodStart!.toISOString(), "2026-11-30T15:00:00.000Z");
  assert.equal(e.sub!.periodEnd!.toISOString(), "2026-12-30T15:00:00.000Z");
  assert.equal(e.orgPlan, "pro");
  assert.equal(e.orgPaidUntil!.toISOString(), "2026-12-30T15:00:00.000Z");
  assert.equal(e.pack, null);
  // Un año.
  const y = paymentEffect({ sub: null, payment: { kind: "plan", reason: "first", plan: "starter", period: "year" }, paidAt: d("2026-11-30T15:00:00Z") });
  assert.equal(y.sub!.periodEnd!.toISOString(), "2027-11-30T15:00:00.000Z");
});

test("una suscripción terminada que vuelve a pagar empieza de nuevo el día del pago", () => {
  const e = paymentEffect({
    sub: sub({ status: "ended", periodEnd: d("2026-10-01T00:00:00Z") }),
    payment: { kind: "plan", reason: "first", plan: "pro", period: "month" },
    paidAt: d("2026-11-30T15:00:00Z"),
  });
  assert.equal(e.sub!.periodStart!.toISOString(), "2026-11-30T15:00:00.000Z");
});

test("renovación pagada en la gracia: el periodo nuevo cuenta desde el vencimiento, no desde el pago", () => {
  const e = paymentEffect({
    sub: sub({ status: "past_due", graceEndsAt: d("2027-01-06T15:00:00Z"), nextAttemptAt: d("2027-01-02T15:00:00Z"), attempts: 1, lastFailure: "Tarjeta bloqueada" }),
    payment: { kind: "plan", reason: "renewal", plan: "pro", period: "month" },
    paidAt: d("2027-01-03T09:00:00Z"),
  });
  assert.equal(e.sub!.status, "active");
  assert.equal(e.sub!.periodStart!.toISOString(), "2026-12-30T15:00:00.000Z");
  assert.equal(e.sub!.periodEnd!.toISOString(), "2027-01-30T15:00:00.000Z");
  assert.equal(e.sub!.graceEndsAt, null);
  assert.equal(e.sub!.nextAttemptAt, null);
  assert.equal(e.sub!.attempts, 0);
  assert.equal(e.sub!.lastFailure, null);
  assert.equal(e.orgPaidUntil!.toISOString(), "2027-01-30T15:00:00.000Z");
});

test("renovación con un cambio pedido: entra el plan y el periodo nuevos y se olvida lo pendiente", () => {
  const e = paymentEffect({
    sub: sub({ pendingPlan: "starter", pendingPeriod: "year" }),
    payment: { kind: "plan", reason: "renewal", plan: "starter", period: "year" },
    paidAt: d("2026-12-30T15:00:00Z"),
  });
  assert.equal(e.sub!.plan, "starter");
  assert.equal(e.sub!.period, "year");
  assert.equal(e.sub!.periodEnd!.toISOString(), "2027-12-30T15:00:00.000Z");
  assert.equal(e.sub!.pendingPlan, null);
  assert.equal(e.sub!.pendingPeriod, null);
  assert.equal(e.orgPlan, "starter");
});

test("renovación de un periodo que empezó un 31: el siguiente es el último día del mes", () => {
  const e = paymentEffect({
    sub: sub({ periodStart: d("2026-12-31T10:00:00Z"), periodEnd: d("2027-01-31T10:00:00Z") }),
    payment: { kind: "plan", reason: "renewal", plan: "pro", period: "month" },
    paidAt: d("2027-01-31T10:05:00Z"),
  });
  assert.equal(e.sub!.periodEnd!.toISOString(), "2027-02-28T10:00:00.000Z");
});

test("subir de plan: cambia el plan al momento y la fecha de renovación sigue igual", () => {
  const e = paymentEffect({
    sub: sub({ plan: "starter" }),
    payment: { kind: "plan", reason: "upgrade", plan: "business", period: "month" },
    paidAt: d("2026-12-10T00:00:00Z"),
  });
  assert.equal(e.sub!.plan, "business");
  assert.equal(e.sub!.periodEnd, undefined, "la fecha no se toca");
  assert.equal(e.orgPlan, "business");
  assert.equal(e.orgPaidUntil!.toISOString(), "2026-12-30T15:00:00.000Z");
});

test("un paquete de tokens no toca la suscripción ni el plan", () => {
  const e = paymentEffect({ sub: sub(), payment: { kind: "pack", reason: "pack", pack: "60m" }, paidAt: d("2026-12-10T00:00:00Z") });
  assert.deepEqual(e, { sub: null, orgPlan: null, orgPaidUntil: null, pack: { tokens: 60_000_000 } });
});
