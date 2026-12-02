/**
 * Los correos del cobro: qué dice cada uno.
 *
 *   npm run test:billingservice --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { BILLING_NOTICE_KINDS, billingEmail } from "../src/modules/billing/billing-emails";

const data = {
  orgName: "Acme",
  planName: "Pro",
  amount: "USD 49",
  date: "30 de diciembre",
  reason: "Tarjeta bloqueada",
  url: "https://acme.driony.test/settings?tab=plan",
};

test("cada aviso del cobro dice el importe o la fecha, en español y con el botón a Ajustes › Plan", () => {
  for (const kind of BILLING_NOTICE_KINDS) {
    const m = billingEmail(kind, data);
    assert.ok(m.subject.length > 5, kind);
    assert.match(m.text, /USD 49|30 de diciembre/, `${kind}: importe o fecha`);
    assert.match(m.html, /settings\?tab=plan/, `${kind}: enlace a Ajustes › Plan`);
    assert.doesNotMatch(`${m.subject} ${m.text}`, /token|undefined|null/i, kind);
  }
  assert.match(billingEmail("charge_failed", data).text, /y no se pudo\. Tarjeta bloqueada\./, "el cobro fallido dice por qué, como frase");
  assert.match(billingEmail("downgraded", data).subject, /Gratis/);
  assert.match(billingEmail("paid", data).subject, /Recibimos tu pago/);
});

test("cobro fallido: dice cuándo se reintenta, y si ya no hay más intentos, no promete otro", () => {
  const withRetry = billingEmail("charge_failed", { ...data, retryDate: "5 de enero" }).text;
  assert.match(withRetry, /Volveremos a intentarlo el 5 de enero/);
  const last = billingEmail("charge_failed", data).text;
  assert.doesNotMatch(last, /Volveremos a intentarlo/, "sin reintento pendiente no se promete otro");
  assert.match(last, /30 de diciembre/, "dice hasta cuándo conserva el plan");
  assert.match(last, /paga/i, "y que puede pagar");
});

test("el correo de un paquete de tokens habla de los tokens y su vencimiento, no del plan", () => {
  const m = billingEmail("paid", { ...data, planName: "Tokens extra, 20 M", amount: "USD 12", date: "31 de mayo", isPack: true });
  assert.match(m.text, /tokens/i);
  assert.match(m.text, /31 de mayo/);
  assert.doesNotMatch(m.text, /plan está pagado/);
});
