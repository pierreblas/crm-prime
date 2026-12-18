/**
 * Lo que la web le pasa a la API para la API de conversiones de Meta: la IP de
 * la persona (detrás de Cloudflare), su navegador, las cookies del píxel y la
 * página. Lo que no tiene la forma esperada no se manda.
 *
 *   npm run test:metabrowser --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { clientIp, metaBrowserFrom } from "../src/lib/meta-browser";

const cabeceras = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });
const galletas = (c: Record<string, string>) => ({ get: (n: string) => (c[n] === undefined ? undefined : { value: c[n]! }) });

test("la IP es la de la persona: primero la de Cloudflare, luego la primera del proxy", () => {
  assert.equal(clientIp(cabeceras({ "cf-connecting-ip": "200.48.1.7", "x-forwarded-for": "172.70.1.1", "x-real-ip": "172.70.1.1" })), "200.48.1.7");
  assert.equal(clientIp(cabeceras({ "x-forwarded-for": "2803:a920::1, 172.70.1.1" })), "2803:a920::1");
  assert.equal(clientIp(cabeceras({ "x-real-ip": "10.0.0.5" })), "10.0.0.5");
  assert.equal(clientIp(cabeceras({ "x-forwarded-for": "<script>" })), null);
  assert.equal(clientIp(cabeceras({})), null);
});

test("las cookies del píxel solo si tienen su forma; la página solo si es una dirección", () => {
  const b = metaBrowserFrom(
    cabeceras({ "user-agent": " Mozilla/5.0 ", referer: "https://driony.com/empieza?utm_source=meta", "cf-connecting-ip": "200.48.1.7" }),
    galletas({ _fbp: "fb.1.1765900000000.1234567890", _fbc: "fb.1.1765900000000.IwAR-abc" }),
  );
  assert.deepEqual(b, {
    ip: "200.48.1.7",
    userAgent: "Mozilla/5.0",
    fbp: "fb.1.1765900000000.1234567890",
    fbc: "fb.1.1765900000000.IwAR-abc",
    url: "https://driony.com/empieza?utm_source=meta",
  });
  const raro = metaBrowserFrom(cabeceras({ referer: "javascript:alert(1)" }), galletas({ _fbp: "otra-cosa", _fbc: "fb.1.x.y" }));
  assert.deepEqual(raro, { ip: null, userAgent: null, fbp: null, fbc: null, url: null });
});
