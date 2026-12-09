/**
 * El paso «Esperar» de los flujos: segundos, minutos, horas o días. Sin base de datos.
 *
 * Los segundos son para pausas cortas entre dos mensajes seguidos (que no
 * lleguen pegados). Un flujo guardado antes de que existieran, sin unidad,
 * sigue esperando en minutos.
 *
 *   npm run test:flowdelay --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DELAY_UNIT_LABELS, delayLabel, delayToMs, delayUnits, flowNodeDataSchema } from "@crm/shared";
import { FlowEngineService } from "../src/modules/ai/flow-engine.service";

test("la espera se mide en segundos, minutos, horas o días", () => {
  assert.deepEqual([...delayUnits], ["seconds", "minutes", "hours", "days"]);
  assert.equal(flowNodeDataSchema.safeParse({ delayValue: 5, delayUnit: "seconds" }).success, true);
  assert.equal(flowNodeDataSchema.safeParse({ delayValue: 5, delayUnit: "weeks" }).success, false);
});

test("cada unidad en milisegundos; sin unidad son minutos, como en los flujos de antes", () => {
  assert.equal(delayToMs(5, "seconds"), 5_000);
  assert.equal(delayToMs(10, "minutes"), 600_000);
  assert.equal(delayToMs(2, "hours"), 7_200_000);
  assert.equal(delayToMs(3, undefined), 180_000);
});

test("sin tiempo, en cero o negativo no espera", () => {
  assert.equal(delayToMs(undefined, "seconds"), 0);
  assert.equal(delayToMs(0, "seconds"), 0);
  assert.equal(delayToMs(-4, "minutes"), 0);
});

test("el motor de flujos programa la reanudación con ese tiempo", () => {
  const engine = Object.create(FlowEngineService.prototype) as { delayMs(node: unknown): number };
  assert.equal(engine.delayMs({ data: { delayValue: 5, delayUnit: "seconds" } }), 5_000);
  assert.equal(engine.delayMs({ data: { delayValue: 30, delayUnit: "minutes" } }), 1_800_000);
  assert.equal(engine.delayMs({ data: {} }), 0);
});

test("la etiqueta del paso dice la unidad: «5 s», «10 min», «2 h»", () => {
  assert.equal(delayLabel(5, "seconds"), "5 s");
  assert.equal(delayLabel(10, "minutes"), "10 min");
  assert.equal(delayLabel(2, "hours"), "2 h");
  assert.equal(delayLabel(7, undefined), "7 min");
  assert.deepEqual(Object.keys(DELAY_UNIT_LABELS), ["seconds", "minutes", "hours", "days"]);
  assert.equal(DELAY_UNIT_LABELS.seconds.name, "segundos");
});
