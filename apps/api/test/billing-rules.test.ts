/**
 * Reglas de cobro de los planes: meses de calendario, precios en centavos,
 * la diferencia al subir de plan y lo que acepta un pedido de pago.
 *
 *   npm run test:billingrules --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  BILLING_GRACE_DAYS,
  BILLING_MIN_CHARGE_CENTS,
  addCalendarMonths,
  formatCents,
  packPriceCents,
  periodMonths,
  planPriceCents,
  asSentence,
  renewalWindow,
  startCheckoutSchema,
  upgradeCents,
} from "@crm/shared";

const d = (iso: string) => new Date(iso);
const iso = (x: Date) => x.toISOString();

test("sin tarjeta, la renovación se puede pagar en la última semana y avisa en todas las pantallas los últimos 3 días", () => {
  const now = d("2026-12-26T12:00:00Z");
  const sub = (periodEnd: string, more: Partial<Parameters<typeof renewalWindow>[0]> = {}) =>
    renewalWindow({ status: "active", cancelAtPeriodEnd: false, hasCard: false, periodEnd: d(periodEnd), now, ...more });
  assert.equal(sub("2027-01-10T12:00:00Z"), "none", "faltan dos semanas");
  assert.equal(sub("2027-01-02T12:00:00Z"), "open", "faltan 7 días: ya se puede pagar");
  assert.equal(sub("2026-12-29T13:00:00Z"), "open", "faltan 3 días y una hora");
  assert.equal(sub("2026-12-29T12:00:00Z"), "soon", "faltan 3 días: aviso en todas las pantallas");
  assert.equal(sub("2026-12-26T11:00:00Z"), "soon", "ya venció y el barrido aún no pasa");
  assert.equal(sub("2026-12-28T12:00:00Z", { hasCard: true }), "none", "con tarjeta se cobra sola");
  assert.equal(sub("2026-12-28T12:00:00Z", { cancelAtPeriodEnd: true }), "none", "cancelada: no se le pide pagar");
  assert.equal(sub("2026-12-28T12:00:00Z", { status: "past_due" }), "none", "pendiente de pago tiene su propio aviso");
});

test("un motivo se escribe como frase: mayúscula al empezar y punto al final", () => {
  assert.equal(asSentence("tarjeta bloqueada"), "Tarjeta bloqueada.");
  assert.equal(asSentence("  Ya estaba pagado.  "), "Ya estaba pagado.");
  assert.equal(asSentence("¿Seguro?"), "¿Seguro?");
  assert.equal(asSentence(""), "");
});

test("los meses son de calendario: fin de mes se recorta y no se salta ninguno", () => {
  assert.equal(iso(addCalendarMonths(d("2026-11-30T15:00:00Z"), 1)), "2026-12-30T15:00:00.000Z", "conserva la hora");
  assert.equal(iso(addCalendarMonths(d("2027-01-31T00:00:00Z"), 1)), "2027-02-28T00:00:00.000Z");
  assert.equal(iso(addCalendarMonths(d("2028-01-31T00:00:00Z"), 1)), "2028-02-29T00:00:00.000Z", "año bisiesto");
  assert.equal(iso(addCalendarMonths(d("2026-08-31T10:00:00Z"), 6)), "2027-02-28T10:00:00.000Z");
  assert.equal(iso(addCalendarMonths(d("2026-11-30T15:00:00Z"), 12)), "2027-11-30T15:00:00.000Z");
  assert.equal(iso(addCalendarMonths(d("2026-12-15T08:00:00Z"), 1)), "2027-01-15T08:00:00.000Z", "cambio de año");
  assert.deepEqual([periodMonths("month"), periodMonths("half"), periodMonths("year")], [1, 6, 12]);
});

test("precios en centavos, sacados del catálogo de planes y de paquetes", () => {
  assert.equal(planPriceCents("starter", "month"), 1900);
  assert.equal(planPriceCents("pro", "month"), 4900);
  assert.equal(planPriceCents("pro", "half"), 26500);
  assert.equal(planPriceCents("pro", "year"), 47000);
  assert.equal(planPriceCents("business", "year"), 143000);
  assert.equal(planPriceCents("free", "month"), 0);
  assert.equal(packPriceCents("20m"), 1200);
  assert.equal(packPriceCents("60m"), 2900);
  assert.equal(BILLING_GRACE_DAYS, 7);
});

test("subir de plan cobra la diferencia por el tiempo que queda; bajar o repetir, nada", () => {
  const month = { period: "month" as const, periodStart: d("2026-11-01T00:00:00Z"), periodEnd: d("2026-12-01T00:00:00Z") };
  // A mitad exacta del periodo (15 de 30 días): (49 − 19) / 2 = 15.
  assert.equal(upgradeCents({ ...month, from: "starter", to: "pro", now: d("2026-11-16T00:00:00Z") }), 1500);
  assert.equal(upgradeCents({ ...month, from: "pro", to: "starter", now: d("2026-11-16T00:00:00Z") }), 0, "bajar no cobra");
  assert.equal(upgradeCents({ ...month, from: "pro", to: "pro", now: d("2026-11-16T00:00:00Z") }), 0);
  assert.equal(upgradeCents({ ...month, from: "starter", to: "pro", now: d("2026-12-01T00:00:00Z") }), 0, "periodo terminado");
  // Quedan 19 horas de 30 días: 3000 × 19/720 ≈ 79 centavos → menos de un dólar no se cobra.
  assert.equal(upgradeCents({ ...month, from: "starter", to: "pro", now: d("2026-11-30T05:00:00Z") }), 0);
  assert.ok(BILLING_MIN_CHARGE_CENTS === 100);
  // Desde Gratis (una empresa que no pagaba) no es una subida: es un primer pago.
  assert.equal(upgradeCents({ ...month, from: "free", to: "pro", now: d("2026-11-16T00:00:00Z") }), 0);
});

test("los importes se escriben como en la web: punto de miles y coma decimal", () => {
  assert.equal(formatCents(4900, "USD"), "USD 49");
  assert.equal(formatCents(1550, "USD"), "USD 15,50");
  assert.equal(formatCents(143000, "USD"), "USD 1.430");
  assert.equal(formatCents(5, "PEN"), "PEN 0,05");
});

test("un pedido de pago: un plan de pago con su periodo, o un paquete", () => {
  assert.equal(startCheckoutSchema.safeParse({ kind: "plan", plan: "free", period: "month", method: "link" }).success, false);
  assert.equal(startCheckoutSchema.safeParse({ kind: "plan", plan: "pro", period: "week", method: "link" }).success, false);
  assert.equal(startCheckoutSchema.safeParse({ kind: "plan", plan: "pro", period: "year", method: "card" }).success, true);
  assert.equal(startCheckoutSchema.safeParse({ kind: "pack", pack: "60m", method: "link" }).success, true);
  assert.equal(startCheckoutSchema.safeParse({ kind: "pack", pack: "1000m", method: "link" }).success, false);
});
