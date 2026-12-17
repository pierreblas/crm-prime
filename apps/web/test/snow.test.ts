/**
 * La nieve de Navidad de la portada: temporada, cantidad de copos y cómo se amontona.
 *
 *   npm run test:snow --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { flakeCount, isSnowSeason, settle, type Pile } from "../src/features/marketing/snow";

test("nieva del 1 de diciembre al 6 de enero, y después se apaga sola", () => {
  assert.equal(isSnowSeason(new Date(2026, 10, 30, 23, 59)), false);
  assert.equal(isSnowSeason(new Date(2026, 11, 1)), true);
  assert.equal(isSnowSeason(new Date(2026, 11, 31, 23, 59)), true);
  assert.equal(isSnowSeason(new Date(2027, 0, 6, 23, 59)), true);
  assert.equal(isSnowSeason(new Date(2027, 0, 7)), false);
  assert.equal(isSnowSeason(new Date(2027, 5, 15)), false);
  assert.equal(isSnowSeason(new Date(2027, 11, 24)), true);
});

test("en el celular caen pocos copos y en una pantalla enorme hay un tope", () => {
  assert.ok(flakeCount(390, 844) <= 45);
  assert.ok(flakeCount(1440, 900) > flakeCount(390, 844));
  assert.equal(flakeCount(5120, 2880), 190);
  assert.equal(flakeCount(200, 200), 26);
});

test("la nieve posada crece, pero nunca pasa de su tope ni se sale del borde", () => {
  const pile: Pile = { h: new Float32Array(12), max: new Float32Array(12).fill(8) };
  pile.max[0] = 0;
  settle(pile, 5, 2);
  assert.ok(pile.h[5]! > pile.h[7]! && pile.h[7]! > 0);
  for (let n = 0; n < 5_000; n++) settle(pile, n % 12, 3);
  assert.equal(pile.h[0], 0, "donde resbala no se queda");
  assert.ok([...pile.h].every((h, i) => h >= 0 && h <= pile.max[i]!));
});
