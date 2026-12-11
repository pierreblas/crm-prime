/**
 * Consola › Referidos › «Ajustes del programa»: lo que el operador escribe en
 * dólares («5», «7,50») se guarda en centavos enteros, y cada cambio se lee en
 * el diario con lo de antes y lo de ahora.
 *
 *   npm run test:refsettings --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { amountToCents, centsToAmount, describeAudit } from "../src/features/platform/platformFormat";

test("amountToCents: dólares con coma o punto, hasta dos decimales", () => {
  assert.equal(amountToCents("5"), 500);
  assert.equal(amountToCents(" 7,50 "), 750);
  assert.equal(amountToCents("7.5"), 750);
  assert.equal(amountToCents("0,99"), 99);
  assert.equal(amountToCents("19.99"), 1999, "sin errores de coma flotante");
  assert.equal(amountToCents("50"), 5000);
});

test("amountToCents: lo que no es un importe es null, no un número raro", () => {
  for (const raro of ["", " ", "cinco", "5 dólares", "-5", "+5", "5,555", "1.000,50", "5e2", "0x10", ",5", "5,"]) {
    assert.equal(amountToCents(raro), null, `«${raro}»`);
  }
});

test("centsToAmount: como se escribe a mano, sin decimales de sobra", () => {
  assert.equal(centsToAmount(500), "5");
  assert.equal(centsToAmount(750), "7,50");
  assert.equal(centsToAmount(1999), "19,99");
  assert.equal(centsToAmount(5), "0,05");
  for (const cents of [100, 250, 505, 1999, 5000]) assert.equal(amountToCents(centsToAmount(cents)), cents, "ida y vuelta");
});

test("el diario cuenta qué cambió en los ajustes del programa", () => {
  const entry = (from: object, to: object) =>
    describeAudit({ id: "1", actorEmail: "op@driony.test", action: "referral_settings_changed", orgId: null, orgName: null, details: { from, to }, createdAt: "2026-12-11T00:00:00.000Z" } as never);
  const base = { enabled: false, welcomeCents: 500, rewardCentsPerMonth: 500 };
  assert.equal(entry(base, { ...base, enabled: true }), "Encendió el programa de referidos");
  assert.equal(entry({ ...base, enabled: true }, base), "Apagó el programa de referidos");
  assert.equal(
    entry({ ...base, enabled: true }, { enabled: true, welcomeCents: 1000, rewardCentsPerMonth: 750 }),
    "Cambió los referidos: bienvenida de USD 5 a USD 10, premio por mes de USD 5 a USD 7,50",
  );
  assert.equal(entry(base, { enabled: true, welcomeCents: 500, rewardCentsPerMonth: 800 }), "Encendió el programa de referidos: premio por mes de USD 5 a USD 8");
});
