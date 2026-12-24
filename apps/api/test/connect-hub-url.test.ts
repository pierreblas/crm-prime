/**
 * La dirección del conector de WhatsApp: qué ventana de Meta abre cada elección.
 *
 * En el panel se elige entre «el número que ya uso en mi celular» (coexistencia)
 * y «un número nuevo, solo para Driony» (API). Lo elegido viaja en la dirección
 * del conector, y el plan manda por encima: sin coexistencia en el plan, la
 * ventana es siempre la del registro normal.
 *
 *   npm run test:connecturl --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { connectorUrl } from "../src/modules/whatsapp/connect-hub.rules";

const params = (url: string) => new URL(url).searchParams;

test("con coexistencia en el plan y sin elegir, se abre la ventana que deja el número en el celular", () => {
  const url = connectorUrl("driony.com", "pase", { planAllows: true, wantsApi: false });
  assert.equal(params(url).get("coexistence"), "1");
  assert.equal(params(url).get("available"), null);
});

test("quien elige «un número nuevo» abre el registro normal aunque su plan tenga coexistencia", () => {
  const url = connectorUrl("driony.com", "pase", { planAllows: true, wantsApi: true });
  assert.equal(params(url).get("coexistence"), "0");
  // El conector sabe que la otra opción existe: no manda a cambiar de plan.
  assert.equal(params(url).get("available"), "1");
});

test("sin coexistencia en el plan, el registro normal y sin prometer la otra opción", () => {
  for (const wantsApi of [true, false]) {
    const url = connectorUrl("driony.com", "pase", { planAllows: false, wantsApi });
    assert.equal(params(url).get("coexistence"), "0");
    assert.equal(params(url).get("available"), null);
  }
});

test("la dirección es la del conector del dominio raíz y lleva el pase tal cual", () => {
  const pase = "eyJhbGciOi.J9-_x.y+z/w=";
  const url = new URL(connectorUrl("driony.com", pase, { planAllows: true, wantsApi: false }));
  assert.equal(url.origin, "https://driony.com");
  assert.equal(url.pathname, "/connect/whatsapp");
  assert.equal(url.searchParams.get("ticket"), pase);
});

test("en local va por http", () => {
  const url = connectorUrl("localhost:3000", "pase", { planAllows: true, wantsApi: false });
  assert.ok(url.startsWith("http://localhost:3000/connect/whatsapp?"));
});
