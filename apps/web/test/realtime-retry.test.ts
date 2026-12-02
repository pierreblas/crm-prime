/**
 * Tiempo real de la bandeja: cuándo se vuelve a conectar por nuestra cuenta y
 * cuándo hay que pedir de nuevo la bandeja al volver a la pestaña.
 *
 *   npm run test:realtime --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { nextRetry, shouldResync } from "../src/hooks/realtimeRetry";

test("si corta el servidor, se reintenta: socket.io no lo hace solo", () => {
  assert.deepEqual(nextRetry({ reason: "io server disconnect", lastedMs: 60_000, attempt: 3 }), { delayMs: 1_000, attempt: 1 });
});

test("si el servidor la rechaza al momento, se espera cada vez más, sin pasar de un minuto", () => {
  let attempt = 0;
  const delays: number[] = [];
  for (let i = 0; i < 7; i++) {
    const r = nextRetry({ reason: "io server disconnect", lastedMs: 50, attempt });
    assert.ok(r);
    delays.push(r.delayMs);
    attempt = r.attempt;
  }
  assert.deepEqual(delays, [1_000, 3_000, 8_000, 20_000, 60_000, 60_000, 60_000]);
});

test("un corte de red o de pestaña lo reintenta socket.io: no se duplica", () => {
  for (const reason of ["transport close", "ping timeout", "transport error"]) {
    assert.equal(nextRetry({ reason, lastedMs: 60_000, attempt: 0 }), null, reason);
  }
});

test("si la cerramos nosotros (salir de la app), no se reintenta", () => {
  assert.equal(nextRetry({ reason: "io client disconnect", lastedMs: 60_000, attempt: 0 }), null);
});

test("volver a la pestaña tras un rato pide la bandeja de nuevo; un vistazo rápido no", () => {
  assert.equal(shouldResync(5_000), false);
  assert.equal(shouldResync(60_000), true);
  assert.equal(shouldResync(30 * 60_000), true);
});
