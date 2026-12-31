/**
 * El enlace de referido con el que llega una visita a la web pública
 * (`?ref=CÓDIGO`): se guarda en una cookie propia (30 días) y la leen el alta,
 * el formulario de la landing y la franja «Te recomienda…».
 *
 *   npm run test:reftouch --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { REFERRAL_COOKIE_DAYS, REFERRAL_PARAM, newReferralCode, normalizeReferralCode } from "@crm/shared";
import { REF_COOKIE, REF_COOKIE_DAYS, REF_PARAM, nextReferral, readRefCookie } from "../src/lib/referral-touch";

const url = (q: string, path = "/") => new URL(`https://driony.com${path}${q}`);

test("un enlace válido gana al anterior; uno raro o ninguno no borra lo que había", () => {
  assert.equal(nextReferral(url("?ref=k7m2qxa"), null), "K7M2QXA", "se guarda en mayúsculas");
  assert.equal(nextReferral(url("?ref=B3C4D5E", "/precios"), "K7M2QXA"), "B3C4D5E", "gana el último enlace");
  assert.equal(nextReferral(url("?ref=../x"), "K7M2QXA"), null, "uno raro no toca la cookie");
  assert.equal(nextReferral(url(""), "K7M2QXA"), null, "sin enlace no se toca");
  assert.equal(nextReferral(url("?ref=K7M2QXA"), "K7M2QXA"), null, "el mismo no se reescribe");
  assert.equal(nextReferral(url("?utm_source=meta"), null), null);
});

test("lo que no tiene forma de código no se guarda", () => {
  for (const raw of ["", "K7M", "x".repeat(40), "A".repeat(21), "K7M2Q%F0%9F%99%82A", "<script>", "PIERRE!"]) {
    assert.equal(nextReferral(url(`?ref=${raw}`), null), null, raw);
  }
});

test("un código elegido por la empresa también vale en el enlace, escrito como sea", () => {
  assert.equal(nextReferral(url("?ref=pierre"), null), "PIERRE");
  assert.equal(nextReferral(url("?ref=LOLA10", "/empieza"), "K7M2QXA"), "LOLA10", "con O, L, 0 y 1");
  assert.equal(nextReferral(url(`?ref=${encodeURIComponent("josé-10")}`), null), "JOSE10", "sin tildes ni guiones");
  assert.equal(readRefCookie("PIERRE"), "PIERRE");
});

test("readRefCookie: solo devuelve un código con forma válida", () => {
  assert.equal(readRefCookie("K7M2QXA"), "K7M2QXA");
  assert.equal(readRefCookie(" k7m2qxa "), "K7M2QXA");
  for (const raw of [undefined, "", "../../etc", "x".repeat(40), "%7B%22a%22%3A1%7D"]) assert.equal(readRefCookie(raw), null, String(raw));
});

test("la web y @crm/shared dicen lo mismo: parámetro, días y forma del código", () => {
  assert.equal(REF_PARAM, REFERRAL_PARAM);
  assert.equal(REF_COOKIE_DAYS, REFERRAL_COOKIE_DAYS);
  assert.equal(REF_COOKIE, "drn_ref");
  for (let i = 0; i < 200; i++) {
    const code = newReferralCode();
    assert.equal(readRefCookie(code), code, `un código recién creado vale: ${code}`);
  }
  for (const raw of ["K7M2QX", "K7M2QXA9", "k7m2qxa", "K7M2QXO", "K7M2QXL", "K7M2QX1", "pierre", "José-10", "Peña.Tech", "abc", "a".repeat(20), "a".repeat(21), "pierre!", "mi código", ""]) {
    assert.equal(readRefCookie(raw) ?? null, normalizeReferralCode(raw), `«${raw}»: la web y el servidor entienden lo mismo`);
  }
});
