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
  inviteMailboxKey,
  newReferralCode,
  normalizeReferralCode,
  parseInviteEmails,
  parseReferralSettings,
  referralInviteSchema,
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

// ── Invitar por correo ──────────────────────────────────────

test("parseInviteEmails: separa por comas, punto y coma, tabuladores, espacios o saltos; en minúsculas y sin repetir", () => {
  const r = parseInviteEmails("Ana@Clinica.test, luis@estudio.test;\tmaria@tienda.test\n luis@estudio.test  pedro@taller.test");
  assert.deepEqual(r, { valid: ["ana@clinica.test", "luis@estudio.test", "maria@tienda.test", "pedro@taller.test"], invalid: [] });
});

test("parseInviteEmails: pegado desde la libreta de contactos, se queda con la dirección y no con el nombre", () => {
  const r = parseInviteEmails("Ana Ruiz <ana@clinica.test>, \"Luis Rojas\" <LUIS@estudio.test>");
  assert.deepEqual(r, { valid: ["ana@clinica.test", "luis@estudio.test"], invalid: [] });
});

test("parseInviteEmails: lo que no es un correo se devuelve aparte, tal como se escribió, y lo vacío no cuenta", () => {
  const r = parseInviteEmails(" ana@clinica.test, luis@, @estudio.test, sin-arroba, a@b, dos@@x.test, ana@clinica.test ,, ");
  assert.deepEqual(r.valid, ["ana@clinica.test"]);
  assert.deepEqual(r.invalid, ["luis@", "@estudio.test", "sin-arroba", "a@b", "dos@@x.test"]);
  assert.deepEqual(parseInviteEmails("  \n , ; "), { valid: [], invalid: [] });
  assert.deepEqual(parseInviteEmails(`${"x".repeat(250)}@larga.test`).valid, [], "una dirección imposible de larga no es válida");
});

test("parseInviteEmails: lo que da por válido lo acepta también la API, y lo que la API rechazaría no pasa", () => {
  const r = parseInviteEmails("ok+etiqueta@x.test, a..b@x.test, .a@x.test, josé@x.test, a@-x.test, Nombre.Apellido@sub.dominio.test, a@x.test.");
  assert.deepEqual(r.valid, ["ok+etiqueta@x.test", "nombre.apellido@sub.dominio.test"]);
  assert.deepEqual(r.invalid, ["a..b@x.test", ".a@x.test", "josé@x.test", "a@-x.test", "a@x.test."]);
  assert.equal(referralInviteSchema.safeParse({ emails: r.valid }).success, true);
  for (const raro of r.invalid) assert.equal(referralInviteSchema.safeParse({ emails: [raro] }).success, false, raro);
});

test("parseInviteEmails: una lista pegada de «Nombre <correo>» no pierde direcciones aunque venga sin comas", () => {
  assert.deepEqual(parseInviteEmails("Ana Ruiz <ana@clinica.test> Luis Rojas <luis@estudio.test>"), { valid: ["ana@clinica.test", "luis@estudio.test"], invalid: [] });
  assert.deepEqual(parseInviteEmails("Ana Ruiz <ana@clinica.test>\nLuis Rojas <luis@estudio.test>\n"), { valid: ["ana@clinica.test", "luis@estudio.test"], invalid: [] });
  assert.deepEqual(parseInviteEmails("Ruiz, Ana <ana@clinica.test>"), { valid: ["ana@clinica.test"], invalid: [] }, "el nombre con coma no bloquea el envío");
  assert.deepEqual(parseInviteEmails("maria@tienda.test <luis@estudio.test>"), { valid: ["maria@tienda.test", "luis@estudio.test"], invalid: [] }, "la suelta tampoco se pierde");
  assert.deepEqual(parseInviteEmails("Ana <ana@>, luis@"), { valid: [], invalid: ["ana@", "luis@"] }, "lo que lleva arroba y no es un correo sí se avisa");
});

test("inviteMailboxKey: las variantes que llegan al mismo buzón dan la misma clave", () => {
  assert.equal(inviteMailboxKey("Ana+Promo@Clinica.test"), "ana@clinica.test");
  assert.equal(inviteMailboxKey("ana.ruiz@clinica.test"), "ana.ruiz@clinica.test", "fuera de Gmail los puntos cuentan");
  for (const variante of ["victima@gmail.com", "v.i.c.tima@gmail.com", "Victima+1@Gmail.com", "vic.tima+otra+mas@googlemail.com"]) {
    assert.equal(inviteMailboxKey(variante), "victima@gmail.com", variante);
  }
  assert.equal(inviteMailboxKey("+solo@x.test"), "+solo@x.test", "sin nombre antes del + no se toca");
});

test("referralInviteSchema: de 1 a 10 correos válidos, en minúsculas, y el idioma del correo", () => {
  const ok = referralInviteSchema.parse({ emails: [" Ana@Clinica.test "], locale: "en" });
  assert.deepEqual(ok, { emails: ["ana@clinica.test"], locale: "en" });
  assert.equal(referralInviteSchema.safeParse({ emails: ["ana@clinica.test"] }).success, true, "sin idioma, en español");
  assert.equal(referralInviteSchema.safeParse({ emails: [] }).success, false, "sin correos no hay nada que mandar");
  assert.equal(referralInviteSchema.safeParse({ emails: ["no-es-correo"] }).success, false);
  assert.equal(referralInviteSchema.safeParse({ emails: Array.from({ length: 11 }, (_, i) => `a${i}@x.test`) }).success, false, "más de 10 por envío");
  assert.equal(referralInviteSchema.safeParse({ emails: ["ana@clinica.test"], locale: "fr" }).success, false);
  assert.equal(referralInviteSchema.safeParse({ emails: "ana@clinica.test" }).success, false);
});
