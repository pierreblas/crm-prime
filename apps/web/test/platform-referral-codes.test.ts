/**
 * Ficha de una empresa › sus códigos de referido: cómo se lee cada código y
 * lo que se le pregunta al operador antes de cambiar, retirar o devolver uno.
 *
 *   npm run test:platformcodes --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PlatformAuditEntry, PlatformReferralCodeDto } from "@crm/shared";
import { describeAudit } from "../src/features/platform/platformFormat";
import { adminCodeDraft, codeMeta, codeTag, restoreMessage, retireFallback, retireMessage, setMessage } from "../src/features/platform/referralCodesAdminText";

const c = (code: string, o: Partial<PlatformReferralCodeDto> = {}): PlatformReferralCodeDto => ({
  code,
  current: false,
  custom: true,
  createdAt: "2026-12-20T12:00:00.000Z",
  signups: 0,
  retiredAt: null,
  retiredBy: null,
  ...o,
});
const AZAR = c("K7M2QXA", { custom: false, createdAt: "2026-12-01T12:00:00.000Z" });
const AHORA = c("PIERRE", { current: true, signups: 3 });
const VIEJO = c("LIMA2026", { createdAt: "2026-12-10T12:00:00.000Z", signups: 1 });
const RETIRADO = c("MALO123", { retiredAt: "2026-12-30T12:00:00.000Z", retiredBy: "jefa@driony.test" });

test("cada código dice si es el de ahora, uno anterior que sigue valiendo o uno retirado", () => {
  assert.deepEqual(codeTag(AHORA), { label: "el de ahora", tone: "now" });
  assert.deepEqual(codeTag(VIEJO), { label: "anterior · sigue valiendo", tone: "old" });
  assert.equal(codeTag(RETIRADO).tone, "off");
  assert.match(codeTag(RETIRADO).label, /^retirado el 30 dic/);
  assert.equal(codeMeta(AHORA), "elegido · 3 altas con él");
  assert.equal(codeMeta(VIEJO), "elegido · 1 alta con él");
  assert.equal(codeMeta(AZAR), "al azar · sin altas");
  assert.equal(codeMeta(RETIRADO), "elegido · sin altas · lo retiró jefa@driony.test");
});

test("al retirar el de ahora, la empresa vuelve a su último código al azar que siga valiendo, o a uno nuevo", () => {
  assert.equal(retireFallback([AHORA, VIEJO, AZAR, RETIRADO], "PIERRE"), "K7M2QXA");
  assert.equal(retireFallback([AHORA, VIEJO], "PIERRE"), null, "sin uno al azar: se le da uno nuevo");
  assert.equal(retireFallback([AHORA, c("B3C4D5E", { custom: false, retiredAt: "2026-12-29T12:00:00.000Z" })], "PIERRE"), null, "uno al azar retirado no cuenta");
  const nuevoAzar = c("Z9Y8X7W", { custom: false, createdAt: "2026-12-25T12:00:00.000Z" });
  assert.equal(retireFallback([AHORA, AZAR, nuevoAzar], "PIERRE"), "Z9Y8X7W", "el más reciente");
  assert.equal(retireFallback([{ ...AZAR, current: true }], "K7M2QXA"), null, "retirar el propio código al azar: uno nuevo");
});

test("antes de retirar se dice qué deja de pasar, a qué código pasa y qué no cambia", () => {
  const ahora = retireMessage(AHORA, [AHORA, VIEJO, AZAR]);
  assert.match(ahora, /^¿Retirar el código PIERRE\? Dejará de valer/);
  assert.match(ahora, /nadie más podrá elegirlo/);
  assert.match(ahora, /Es su código de ahora: pasará a usar K7M2QXA\./);
  assert.match(ahora, /Las 3 empresas que ya se registraron con él siguen siendo sus referidas\./);
  assert.match(ahora, /Queda en el diario y se puede devolver\.$/);
  assert.match(retireMessage(AHORA, [AHORA]), /pasará a usar uno nuevo al azar\./);
  const viejo = retireMessage(VIEJO, [AHORA, VIEJO, AZAR]);
  assert.doesNotMatch(viejo, /Es su código de ahora/);
  assert.match(viejo, /La empresa que ya se registró con él sigue siendo su referida\./);
  assert.doesNotMatch(retireMessage(AZAR, [AHORA, AZAR]), /siguen? siendo/, "sin altas, no se habla de referidas");
  assert.equal(restoreMessage(RETIRADO), "¿Devolver el código MALO123? Volverá a valer como código anterior de esta empresa; no pasa a ser el de ahora.");
  assert.equal(setMessage("LOLA10", "PIERRE"), "¿Poner LOLA10 como código de esta empresa? Su enlace pasará a llevarlo. El de ahora (PIERRE) seguirá valiendo.");
  assert.equal(setMessage("LOLA10", null), "¿Poner LOLA10 como código de esta empresa? Su enlace pasará a llevarlo.");
});

test("mientras el operador escribe el código nuevo: la forma, los suyos de antes y los reservados", () => {
  const codes = [AHORA, VIEJO, AZAR, RETIRADO];
  assert.deepEqual([adminCodeDraft("", codes).tone, adminCodeDraft("  ", codes).canSave], ["idle", false]);
  assert.match(adminCodeDraft("", codes).text, /De 4 a 20 letras o números/);
  assert.deepEqual(adminCodeDraft("ab", codes), { code: "AB", tone: "bad", text: "Es muy corto: usa al menos 4 letras o números.", canSave: false });
  assert.equal(adminCodeDraft("lola!", codes).tone, "bad");
  assert.deepEqual(adminCodeDraft("pierre", codes), { code: "PIERRE", tone: "bad", text: "Ese es su código de ahora.", canSave: false });
  assert.deepEqual(adminCodeDraft("lima 2026", codes), { code: "LIMA2026", tone: "note", text: "LIMA2026 es uno de sus anteriores: pasa a ser el de ahora.", canSave: true });
  assert.match(adminCodeDraft("malo123", codes).text, /era suyo y está retirado: al guardarlo vuelve a valer/);
  assert.equal(adminCodeDraft("malo123", codes).canSave, true);
  // Uno reservado: la empresa no puede, el operador sí, y se le avisa.
  assert.deepEqual(adminCodeDraft("driony10", codes), { code: "DRIONY10", tone: "note", text: "DRIONY10 es de los reservados: la empresa no podría elegirlo por su cuenta, tú sí.", canSave: true });
  assert.equal(adminCodeDraft("soporte", codes).canSave, true);
  assert.deepEqual(adminCodeDraft("José-10", codes), { code: "JOSE10", tone: "note", text: "Quedará como JOSE10.", canSave: true });
});

test("el diario cuenta en palabras cada cambio de código", () => {
  const e = (action: string, details: Record<string, unknown>) => describeAudit({ action, details } as unknown as PlatformAuditEntry);
  assert.equal(e("referral_code_set", { from: "K7M2QXA", to: "PIERRE" }), "Cambió su código de referido de K7M2QXA a PIERRE");
  assert.equal(e("referral_code_set", { from: null, to: "PIERRE" }), "Le puso el código de referido PIERRE");
  assert.equal(e("referral_code_retired", { code: "PIERRE", now: "K7M2QXA" }), "Retiró su código de referido PIERRE (ahora usa K7M2QXA)");
  assert.equal(e("referral_code_retired", { code: "LIMA2026" }), "Retiró su código de referido LIMA2026");
  assert.equal(e("referral_code_restored", { code: "LIMA2026" }), "Devolvió su código de referido LIMA2026");
});
