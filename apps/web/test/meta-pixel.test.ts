/**
 * El píxel de Meta de la web pública: solo con su número y sin romper nada
 * cuando un bloqueador de anuncios no lo deja cargar.
 *
 *   npm run test:metapixel --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { metaPixelId, newEventId, trackMeta } from "../src/lib/meta-pixel";

test("el número del píxel: solo cifras; vacío o raro, no hay píxel", () => {
  assert.equal(metaPixelId(undefined), null);
  assert.equal(metaPixelId(""), null);
  assert.equal(metaPixelId("   "), null);
  assert.equal(metaPixelId("abc"), null);
  assert.equal(metaPixelId(" 1234567890 "), "1234567890");
});

test("sin el píxel cargado (bloqueador), avisar no lanza", () => {
  delete (globalThis as { fbq?: unknown }).fbq;
  trackMeta("Lead", "e-1");
});

test("con el píxel, manda el evento con su eventID", () => {
  const calls: unknown[][] = [];
  (globalThis as { fbq?: unknown }).fbq = (...args: unknown[]) => calls.push(args);
  try {
    trackMeta("CompleteRegistration", "e-2");
    assert.deepEqual(calls, [["track", "CompleteRegistration", {}, { eventID: "e-2" }]]);
  } finally {
    delete (globalThis as { fbq?: unknown }).fbq;
  }
});

test("cada conversión lleva un id de evento distinto", () => {
  const a = newEventId();
  assert.match(a, /^[0-9a-f-]{36}$/);
  assert.notEqual(a, newEventId());
});
