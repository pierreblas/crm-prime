/**
 * Reglas de los referidos y del saldo, sin base de datos: cuánto saldo se
 * aplica a un pago, cuánto premio da un pago, la forma del código y el estado
 * de un referido.
 *
 *   npm run test:referralrules --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_REFERRAL_SETTINGS,
  REFERRAL_CODE_ALPHABET,
  adjustCreditSchema,
  applyCredit,
  newReferralCode,
  normalizeReferralCode,
  parseReferralSettings,
  referralRewardCents,
  referralSettingsSchema,
  referralStatus,
  registerOrgSchema,
  setReferrerSchema,
  startCheckoutSchema,
} from "@crm/shared";

test("de fábrica el programa está apagado, con USD 5 de bienvenida y USD 5 por mes", () => {
  assert.deepEqual(DEFAULT_REFERRAL_SETTINGS, { enabled: false, welcomeCents: 500, rewardCentsPerMonth: 500 });
});

test("los ajustes del programa: importes enteros entre USD 1 y USD 50", () => {
  const ok = { enabled: true, welcomeCents: 1000, rewardCentsPerMonth: 750 };
  assert.deepEqual(referralSettingsSchema.parse(ok), ok);
  assert.equal(referralSettingsSchema.safeParse({ ...ok, welcomeCents: 100, rewardCentsPerMonth: 5000 }).success, true, "los dos extremos valen");
  for (const [campo, valor, motivo] of [
    ["welcomeCents", 99, "menos de un dólar"],
    ["welcomeCents", 0, "cero"],
    ["rewardCentsPerMonth", 5001, "más de cincuenta dólares"],
    ["rewardCentsPerMonth", 50000, "un cero de más al teclear"],
    ["welcomeCents", 7.5, "centavos con decimales"],
    ["rewardCentsPerMonth", "500", "un texto"],
    ["enabled", "sí", "el interruptor es sí o no"],
  ] as const) {
    assert.equal(referralSettingsSchema.safeParse({ ...ok, [campo]: valor }).success, false, motivo);
  }
  assert.equal(referralSettingsSchema.safeParse({ enabled: true }).success, false, "los tres campos van siempre");
});

test("parseReferralSettings: lo guardado si valida; si no hay o está roto, lo de fábrica, sin lanzar", () => {
  const guardado = { enabled: true, welcomeCents: 1000, rewardCentsPerMonth: 300 };
  assert.deepEqual(parseReferralSettings(guardado), guardado);
  for (const roto of [null, undefined, "x", 12, [], {}, { enabled: true, welcomeCents: -5, rewardCentsPerMonth: 500 }]) {
    assert.deepEqual(parseReferralSettings(roto), DEFAULT_REFERRAL_SETTINGS, JSON.stringify(roto) ?? "undefined");
  }
});

test("applyCredit: resta el saldo y nunca cobra menos de un dólar", () => {
  assert.deepEqual(applyCredit({ priceCents: 4900, balanceCents: 1500 }), { creditCents: 1500, chargeCents: 3400 });
  assert.deepEqual(applyCredit({ priceCents: 1900, balanceCents: 2000 }), { creditCents: 1900, chargeCents: 0 }, "el saldo cubre todo y sobra");
  assert.deepEqual(applyCredit({ priceCents: 1900, balanceCents: 1850 }), { creditCents: 1850, chargeCents: 0 }, "quedan 50 centavos: no se cobran");
  assert.deepEqual(applyCredit({ priceCents: 1900, balanceCents: 1800 }), { creditCents: 1800, chargeCents: 100 }, "un dólar justo sí se cobra");
  assert.deepEqual(applyCredit({ priceCents: 1900, balanceCents: 0 }), { creditCents: 0, chargeCents: 1900 }, "sin saldo, como hoy");
  assert.deepEqual(applyCredit({ priceCents: 1900, balanceCents: -300 }), { creditCents: 0, chargeCents: 1900 }, "un saldo negativo no sube el precio");
});

test("referralRewardCents: el importe por mes, por cada mes que cubre el pago", () => {
  const periodos = ["month", "half", "year"] as const;
  assert.deepEqual(periodos.map((p) => referralRewardCents(p, 500)), [500, 3000, 6000]);
  assert.deepEqual(periodos.map((p) => referralRewardCents(p, 750)), [750, 4500, 9000], "con otro importe en los ajustes");
});

test("normalizeReferralCode: acepta lo razonable e ignora lo raro", () => {
  assert.equal(normalizeReferralCode(" k7m2qxa "), "K7M2QXA");
  assert.equal(normalizeReferralCode("K7M2QX"), "K7M2QX", "6 caracteres valen");
  assert.equal(normalizeReferralCode("K7M2QXA9"), "K7M2QXA9", "8 caracteres valen");
  for (const raw of ["", "K7M", "K7M2QXA9Z", "K7M2QX0", "K7M2QXI", "../../etc", "x".repeat(40), "K7M2Q🙂A", "K7M 2QX", null, 12, undefined, {}]) {
    assert.equal(normalizeReferralCode(raw), null, `«${String(raw)}» no es un código`);
  }
});

test("newReferralCode: 7 caracteres del alfabeto, y es un código válido", () => {
  for (let i = 0; i < 50; i++) {
    const c = newReferralCode();
    assert.equal(c.length, 7);
    assert.ok([...c].every((ch) => REFERRAL_CODE_ALPHABET.includes(ch)));
    assert.equal(normalizeReferralCode(c), c);
  }
  assert.equal(newReferralCode(() => 0), "AAAAAAA", "usa el azar que se le pasa");
});

test("referralStatus: pagando, en prueba, dejó de pagar o en Gratis", () => {
  const paid = new Date("2026-12-01T00:00:00Z");
  assert.equal(referralStatus({ subStatus: "active", inTrial: false, firstPaidAt: paid }), "paying");
  assert.equal(referralStatus({ subStatus: "past_due", inTrial: false, firstPaidAt: paid }), "paying", "en la gracia sigue con su plan");
  assert.equal(referralStatus({ subStatus: "active", inTrial: true, firstPaidAt: paid }), "paying", "pagó durante la prueba");
  assert.equal(referralStatus({ subStatus: null, inTrial: true, firstPaidAt: null }), "trial");
  assert.equal(referralStatus({ subStatus: "ended", inTrial: false, firstPaidAt: paid }), "stopped");
  assert.equal(referralStatus({ subStatus: null, inTrial: false, firstPaidAt: null }), "free");
});

test("lo que acepta la consola: un ajuste entero y con nota, y a quién poner de referido", () => {
  assert.equal(adjustCreditSchema.safeParse({ cents: 500, note: "Regalo por la feria" }).success, true);
  assert.equal(adjustCreditSchema.safeParse({ cents: -500, note: "Corrección" }).success, true);
  assert.equal(adjustCreditSchema.safeParse({ cents: 0, note: "Nada" }).success, false, "cero no es un ajuste");
  assert.equal(adjustCreditSchema.safeParse({ cents: 12.5, note: "Decimal" }).success, false, "centavos enteros");
  assert.equal(adjustCreditSchema.safeParse({ cents: 500, note: " " }).success, false, "la nota es obligatoria");
  assert.equal(setReferrerSchema.safeParse({ referrerOrgId: "org_1" }).success, true);
  assert.equal(setReferrerSchema.safeParse({ referrerOrgId: null }).success, true, "null: quitarlo");
  assert.equal(setReferrerSchema.safeParse({ referrerOrgId: "" }).success, false);
});

test("el alta acepta el código de referido y no falla si viene raro", () => {
  const base = { companyName: "Clínica Sonrisa", slug: "clinica-sonrisa", adminName: "Ana", adminEmail: "ana@clinica.test", adminPhone: "+51999000222", password: "secreto123" };
  assert.equal(registerOrgSchema.safeParse({ ...base, referralCode: "K7M2QXA" }).success, true);
  assert.equal(registerOrgSchema.safeParse({ ...base, referralCode: "../../etc" }).success, true, "la forma la decide la API, no el esquema");
  assert.equal(registerOrgSchema.safeParse(base).success, true, "sin código, como hoy");
  assert.equal(registerOrgSchema.safeParse({ ...base, referralCode: "x".repeat(65) }).success, false, "un texto enorme no entra");
});

test("un pedido de pago puede decir el importe que se le mostró: entero y nunca negativo", () => {
  const pedido = { kind: "plan", plan: "pro", period: "month", method: "link" };
  assert.equal(startCheckoutSchema.safeParse(pedido).success, true, "sin él, como siempre");
  assert.equal(startCheckoutSchema.parse({ ...pedido, expectedChargeCents: 3400 }).expectedChargeCents, 3400);
  assert.equal(startCheckoutSchema.safeParse({ ...pedido, expectedChargeCents: 0 }).success, true, "cero: lo cubre el saldo");
  assert.equal(startCheckoutSchema.safeParse({ ...pedido, expectedChargeCents: -1 }).success, false);
  assert.equal(startCheckoutSchema.safeParse({ ...pedido, expectedChargeCents: 34.5 }).success, false);
});
