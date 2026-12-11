/**
 * Qué hace un pago confirmado con la suscripción y el plan de la empresa, sin
 * base de datos: primer pago, renovación (también en gracia), subida de plan y
 * paquetes de tokens.
 *
 *   npm run test:billinglogic --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { pastDueFields, paymentEffect, planChange, renewalAction, type SubState } from "../src/modules/billing/billing.logic";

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

test("primer pago durante la prueba: el periodo pagado empieza al terminar la prueba, sin perder días", () => {
  const trialEndsAt = d("2026-12-10T12:00:00Z");
  const e = paymentEffect({ sub: null, payment: { kind: "plan", reason: "first", plan: "pro", period: "month" }, paidAt: d("2026-11-30T15:00:00Z"), trialEndsAt });
  assert.equal(e.sub!.periodStart!.toISOString(), "2026-12-10T12:00:00.000Z");
  assert.equal(e.sub!.periodEnd!.toISOString(), "2027-01-10T12:00:00.000Z");
  assert.equal(e.orgPlan, "pro", "el plan pagado entra ya");
  assert.equal(e.orgPaidUntil!.toISOString(), "2027-01-10T12:00:00.000Z");
  // Una prueba que ya terminó no corre nada.
  const late = paymentEffect({ sub: null, payment: { kind: "plan", reason: "first", plan: "pro", period: "month" }, paidAt: d("2026-12-11T00:00:00Z"), trialEndsAt });
  assert.equal(late.sub!.periodStart!.toISOString(), "2026-12-11T00:00:00.000Z");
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

// ── Barrido de renovaciones ─────────────────────────────────

const END = d("2026-12-30T15:00:00Z");
const after = (days: number) => new Date(END.getTime() + days * 86_400_000);

test("qué toca en cada barrido: cobrar, esperar el pago, reintentar o terminar", () => {
  const g = { graceDays: 7 };
  assert.deepEqual(renewalAction({ ...g, sub: sub(), hasCard: true, now: after(-1) }), { kind: "none" }, "aún no vence");
  assert.deepEqual(renewalAction({ ...g, sub: sub(), hasCard: true, now: after(0) }), { kind: "charge", attempt: 1 });
  assert.deepEqual(renewalAction({ ...g, sub: sub(), hasCard: false, now: after(0) }), { kind: "await_link" });
  assert.deepEqual(renewalAction({ ...g, sub: sub({ cancelAtPeriodEnd: true }), hasCard: true, now: after(0) }), { kind: "end", reason: "canceled" });
  const late = sub({ status: "past_due", attempts: 1, graceEndsAt: after(7), nextAttemptAt: after(3) });
  assert.deepEqual(renewalAction({ ...g, sub: late, hasCard: true, now: after(2) }), { kind: "none" });
  assert.deepEqual(renewalAction({ ...g, sub: late, hasCard: true, now: after(3) }), { kind: "charge", attempt: 2 });
  assert.deepEqual(renewalAction({ ...g, sub: late, hasCard: false, now: after(3) }), { kind: "none" }, "sin tarjeta no se reintenta");
  assert.deepEqual(renewalAction({ ...g, sub: late, hasCard: true, now: after(7) }), { kind: "end", reason: "unpaid" });
  assert.deepEqual(renewalAction({ ...g, sub: sub({ status: "ended" }), hasCard: true, now: after(30) }), { kind: "none" });
});

test("tras un cobro fallido: 7 días de gracia y reintentos los días 3 y 6", () => {
  const one = pastDueFields({ periodEnd: END, attempt: 1, graceDays: 7, auto: true, reason: "Tarjeta bloqueada" });
  assert.equal(one.status, "past_due");
  assert.equal(one.graceEndsAt.toISOString(), after(7).toISOString());
  assert.equal(one.nextAttemptAt!.toISOString(), after(3).toISOString());
  assert.equal(one.attempts, 1);
  assert.equal(one.lastFailure, "Tarjeta bloqueada");
  assert.equal(pastDueFields({ periodEnd: END, attempt: 2, graceDays: 7, auto: true, reason: "x" }).nextAttemptAt!.toISOString(), after(6).toISOString());
  assert.equal(pastDueFields({ periodEnd: END, attempt: 3, graceDays: 7, auto: true, reason: "x" }).nextAttemptAt, null, "tres intentos y no más");
  assert.equal(pastDueFields({ periodEnd: END, attempt: 1, graceDays: 7, auto: false, reason: null }).nextAttemptAt, null, "sin tarjeta, nada que reintentar");
});

test("cambiar de plan: subir se cobra ya, bajar o cambiar de periodo espera a la renovación", () => {
  const s0 = sub({ plan: "starter", periodStart: d("2026-11-01T00:00:00Z"), periodEnd: d("2026-12-01T00:00:00Z") });
  const mid = d("2026-11-16T00:00:00Z");
  assert.deepEqual(planChange({ sub: s0, to: "pro", period: "month", now: mid }), { kind: "upgrade", cents: 1500 });
  assert.deepEqual(planChange({ sub: sub(), to: "starter", period: "month", now: mid }), { kind: "at_renewal" });
  assert.deepEqual(planChange({ sub: sub(), to: "pro", period: "year", now: mid }), { kind: "at_renewal" }, "cambiar de periodo");
  assert.deepEqual(planChange({ sub: s0, to: "business", period: "year", now: mid }), { kind: "at_renewal" }, "subir y cambiar de periodo: en la renovación");
  // Quedan 19 horas: la diferencia no llega a un dólar y se aplica sin cobrar.
  assert.deepEqual(planChange({ sub: s0, to: "pro", period: "month", now: d("2026-11-30T05:00:00Z") }), { kind: "upgrade_free" });
  assert.deepEqual(planChange({ sub: sub({ status: "past_due" }), to: "business", period: "month", now: mid }), { kind: "blocked_past_due" });
  assert.deepEqual(planChange({ sub: sub(), to: "pro", period: "month", now: mid }), { kind: "same" });
});

test("con saldo que cubre la renovación: se renueva con saldo, con o sin tarjeta, salvo que se haya cancelado", () => {
  const now = d("2026-12-30T15:10:00Z");
  const due = sub();
  const act = (s: SubState, hasCard: boolean, covered: boolean) => renewalAction({ sub: s, hasCard, now, graceDays: 7, covered });
  assert.deepEqual(act(due, false, true), { kind: "credit" }, "sin tarjeta, el saldo la renueva sola");
  assert.deepEqual(act(due, true, true), { kind: "credit" }, "con tarjeta tampoco se cobra nada");
  assert.deepEqual(act(sub({ cancelAtPeriodEnd: true }), false, true), { kind: "end", reason: "canceled" }, "cancelada: termina y no gasta saldo");
  assert.deepEqual(act(sub({ periodEnd: d("2027-01-30T15:00:00Z") }), false, true), { kind: "none" }, "sin vencer no se toca");

  const inGrace = sub({ status: "past_due", graceEndsAt: d("2027-01-06T15:00:00Z"), nextAttemptAt: null, attempts: 0 });
  assert.deepEqual(act(inGrace, false, true), { kind: "credit" }, "en la gracia, en cuanto el saldo alcanza");
  const graceOver = sub({ status: "past_due", graceEndsAt: d("2026-12-30T15:00:00Z") });
  assert.deepEqual(act(graceOver, false, true), { kind: "credit" }, "antes de bajar a Gratis, se mira el saldo");

  assert.deepEqual(act(due, false, false), { kind: "await_link" }, "sin saldo suficiente, como hoy");
  assert.deepEqual(act(due, true, false), { kind: "charge", attempt: 1 });
  assert.deepEqual(act(graceOver, false, false), { kind: "end", reason: "unpaid" });
});
