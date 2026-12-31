/**
 * El código de referido a elección: lo que se le dice a quien lo elige en
 * Ajustes › Plan, y lo que pasa cuando alguien escribe un código de invitación
 * al registrarse (el que oyó en un video).
 *
 *   npm run test:refcode --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ReferralCodeCheckDto } from "@crm/shared";
import { attemptLimiter } from "../src/lib/attempt-limit";
import { APPLY_MESSAGES, applyReferralCode } from "../src/lib/referral-apply";
import { codeDraft, codesLeftText, retiredCodesText, videoLine } from "../src/features/plans/referralCodeText";

const libre = (code: string): ReferralCodeCheckDto => ({ code, available: true, problem: null });
const ocupado = (code: string): ReferralCodeCheckDto => ({ code, available: false, problem: "Ese código ya lo usa otra empresa. Prueba con otro." });

test("mientras elige su código: vacío, el suyo, mal formado, comprobando, ocupado y libre", () => {
  assert.equal(codeDraft("", "K7M2QXA", null, false).tone, "idle");
  assert.match(codeDraft("  ", "K7M2QXA", null, false).text, /De 4 a 20 letras o números/);
  assert.deepEqual(codeDraft("k7m2qxa", "K7M2QXA", null, false), { tone: "same", text: "Ese es tu código de ahora.", canSave: false });
  assert.deepEqual(codeDraft("ab", "K7M2QXA", null, false).tone, "bad");
  assert.match(codeDraft("ab", "K7M2QXA", null, false).text, /muy corto/);
  assert.match(codeDraft("driony", "K7M2QXA", null, false).text, /reservado/);
  // Bien formado: hasta que el servidor conteste por ESE código, no se puede guardar.
  assert.deepEqual(codeDraft("pierre", "K7M2QXA", null, false), { tone: "checking", text: "Comprobando si está libre…", canSave: false });
  assert.equal(codeDraft("pierre", "K7M2QXA", libre("PIERRE"), true).canSave, false, "con una comprobación en curso, aún no");
  assert.equal(codeDraft("pierre2", "K7M2QXA", libre("PIERRE"), false).canSave, false, "la respuesta era de otro código");
  assert.deepEqual(codeDraft("pierre", "K7M2QXA", ocupado("PIERRE"), false), { tone: "bad", text: "Ese código ya lo usa otra empresa. Prueba con otro.", canSave: false });
  assert.deepEqual(codeDraft(" pi-erre ", "K7M2QXA", libre("PIERRE"), false), { tone: "ok", text: "«PIERRE» está libre.", canSave: true });
});

test("uno de los reservados vale si ya es suyo (se lo dio Driony), y los retirados se dicen", () => {
  const libre = (code: string): ReferralCodeCheckDto => ({ code, available: true, problem: null });
  // Para cualquier otra empresa, DRIONY10 está reservado; para la que ya lo tuvo, es volver a uno suyo.
  assert.match(codeDraft("driony10", "PIERRE", null, false).text, /reservado/);
  assert.deepEqual(codeDraft("driony10", "PIERRE", null, false, ["DRIONY10"]), { tone: "checking", text: "Comprobando si está libre…", canSave: false });
  assert.deepEqual(codeDraft("driony10", "PIERRE", libre("DRIONY10"), false, ["DRIONY10"]), { tone: "ok", text: "«DRIONY10» está libre.", canSave: true });
  assert.match(codeDraft("soporte", "PIERRE", null, false, ["DRIONY10"]).text, /reservado/, "otro reservado que no es suyo, no");
  // Uno que Driony le retiró: el servidor dice que no, y se enseña su motivo.
  const retirado: ReferralCodeCheckDto = { code: "MALO123", available: false, problem: "Driony retiró ese código: ya no se puede usar. Elige otro." };
  assert.deepEqual(codeDraft("malo123", "PIERRE", retirado, false), { tone: "bad", text: retirado.problem!, canSave: false });
  assert.equal(retiredCodesText([]), "");
  assert.equal(retiredCodesText(["MALO123"]), "Driony retiró el código MALO123: ya no vale ni se puede volver a elegir.");
  assert.equal(retiredCodesText(["MALO123", "OTRO99"]), "Driony retiró los códigos MALO123, OTRO99: ya no valen ni se pueden volver a elegir.");
});

test("cuántos códigos le quedan y la frase para decir en un video", () => {
  assert.equal(codesLeftText(3), "Puedes elegir 3 códigos nuevos más.");
  assert.equal(codesLeftText(1), "Puedes elegir 1 código nuevo más.");
  assert.match(codesLeftText(0), /Ya no puedes elegir códigos nuevos, pero sí volver/);
  assert.equal(videoLine("PIERRE", "https://driony.com/?ref=PIERRE"), "«Usa el código PIERRE al crear tu cuenta en driony.com».");
  assert.equal(videoLine("PIERRE", null), "«Usa el código PIERRE al crear tu cuenta en driony.com».");
  assert.equal(videoLine("PIERRE", "no es un enlace"), "«Usa el código PIERRE al crear tu cuenta en driony.com».");
});

const api = (status: number, data: unknown = null) => ({ allow: () => true, lookup: async () => ({ status, data }) });
const oferta = { name: "Ferretería Lima", welcomeCents: 500, currency: "USD" };

test("escribir un código al registrarse: si es de una empresa, se guarda como si hubiera llegado con su enlace", async () => {
  const asked: string[] = [];
  const r = await applyReferralCode(" pi-erre ", { allow: () => true, lookup: async (code) => (asked.push(code), { status: 200, data: oferta }) });
  assert.deepEqual(asked, ["PIERRE"], "a la API se le pregunta ya limpio");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, code: "PIERRE", name: "Ferretería Lima", welcomeCents: 500, currency: "USD" });
  assert.equal(r.cookie, "PIERRE", "queda en la cookie del enlace");
});

test("un código que no existe, mal escrito o con el programa apagado: no se guarda nada y se dice que puede seguir sin él", async () => {
  for (const [raw, deps] of [
    ["NOEXISTE", api(404)],
    ["ab", api(200, oferta)],
    ["", api(200, oferta)],
    [null, api(200, oferta)],
    ["<script>", api(200, oferta)],
    ["PIERRE", api(200, { name: "", welcomeCents: 500, currency: "USD" })],
    ["PIERRE", api(200, { name: "X", welcomeCents: 0, currency: "USD" })],
    ["PIERRE", api(500)],
  ] as const) {
    const r = await applyReferralCode(raw, deps);
    assert.equal(r.status, 404, String(raw));
    assert.equal(r.cookie, null, "sin cookie");
    assert.equal(r.body.ok === false && r.body.error, APPLY_MESSAGES.unknown);
  }
  assert.match(APPLY_MESSAGES.unknown, /tu cuenta se crea igual/);
});

test("si la API no contesta o está frenando, se dice otra cosa y tampoco se guarda nada", async () => {
  const down = await applyReferralCode("PIERRE", { allow: () => true, lookup: async () => Promise.reject(new Error("sin red")) });
  assert.deepEqual([down.status, down.cookie, down.body.ok === false && down.body.error], [502, null, APPLY_MESSAGES.down]);
  const busy = await applyReferralCode("PIERRE", api(429));
  assert.deepEqual([busy.status, busy.cookie], [429, null]);
});

test("quien prueba muchos códigos seguidos tiene que esperar, y a la API ni se le pregunta", async () => {
  const limiter = attemptLimiter(10, 10 * 60_000);
  let asked = 0;
  const deps = (ip: string, now: number) => ({ allow: () => limiter.allow(ip, now), lookup: async () => (asked++, { status: 404, data: null }) });
  const t0 = 1_000_000;
  for (let i = 0; i < 10; i++) assert.equal((await applyReferralCode(`COD${i}XX`, deps("1.1.1.1", t0 + i))).status, 404);
  const blocked = await applyReferralCode("PIERRE", deps("1.1.1.1", t0 + 20));
  assert.deepEqual([blocked.status, blocked.body.ok === false && blocked.body.error], [429, APPLY_MESSAGES.tooMany]);
  assert.equal(asked, 10, "el intento 11 no llega a la API");
  assert.equal((await applyReferralCode("PIERRE", deps("2.2.2.2", t0 + 21))).status, 404, "otra dirección tiene su propia cuenta");
  assert.equal((await applyReferralCode("PIERRE", deps("1.1.1.1", t0 + 10 * 60_000 + 30))).status, 404, "pasados diez minutos, vuelve a poder");
});
