/**
 * Anuncios en el editor de flujos: el aviso cuando una palabra clave es la
 * frase entera de un anuncio, la condición «El anuncio por el que llegó» y lo
 * que dice «Probar» de un flujo que arranca desde un anuncio.
 *
 *   npm run test:flowad --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Edge, Node } from "@xyflow/react";
import type { FlowRule, FlowTrigger } from "@crm/shared";
import { CONDITION_FIELD_BY, OPS_BY_KIND, keywordAdvice, opLabel, ruleSummary } from "../src/features/flows/flowShared";
import { simStart, type SimGraph } from "../src/features/flows/flowSimulator";

const adRule = (op: FlowRule["op"], value = "", key?: string): FlowRule => ({ id: "r", field: "ad" as FlowRule["field"], op, value, key });

test("una frase entera como palabra clave avisa y propone «Llega desde un anuncio» y lo esencial", () => {
  const msg = keywordAdvice(["precio", "¡Hola! Deseo información de MUNA VITAL"]);
  assert.ok(msg, "debería avisar");
  assert.match(msg!, /¡Hola! Deseo información de MUNA VITAL/);
  assert.match(msg!, /Llega desde un anuncio/);
  assert.match(msg!, /«MUNA VITAL»/, "propone lo que está en mayúsculas");
  const sinMayus = keywordAdvice(["hola quiero saber el precio del curso"]);
  assert.ok(sinMayus && !/por ejemplo/.test(sinMayus), "sin mayúsculas no inventa un ejemplo");
});

test("palabras cortas no avisan", () => {
  assert.equal(keywordAdvice(["precio", "hola quiero info", "MUNA VITAL"]), null);
  assert.equal(keywordAdvice([]), null);
});

test("la condición existe con sus comparaciones y textos propios", () => {
  const meta = CONDITION_FIELD_BY["ad"];
  assert.ok(meta, "falta el campo «ad»");
  assert.deepEqual(OPS_BY_KIND[meta!.kind], ["is", "is_not", "contains", "not_contains", "not_empty", "empty"]);
  assert.equal(opLabel("ad" as FlowRule["field"], "empty"), "no llegó por ningún anuncio");
  assert.equal(opLabel("message", "contains"), "contiene", "los demás campos no cambian");
});

test("en el lienzo se lee el título del anuncio, no su id", () => {
  assert.equal(ruleSummary(adRule("is", "120201", "MUNA VITAL · Prueba gratis")), "el anuncio es «MUNA VITAL · Prueba gratis»");
  assert.equal(ruleSummary(adRule("is_not", "120201", "MUNA VITAL · Prueba gratis")), "el anuncio no es «MUNA VITAL · Prueba gratis»");
  assert.equal(ruleSummary(adRule("is", "120201")), "el anuncio es 120201", "sin título, el id");
  assert.equal(ruleSummary(adRule("contains", "muna")), "el texto del anuncio contiene muna");
  assert.equal(ruleSummary(adRule("not_empty")), "llegó por algún anuncio");
});

test("«Probar» con «Llega desde un anuncio» dice que empieza como si llegara por ese anuncio", () => {
  const trigger = {
    id: "t",
    type: "ad_click",
    keywords: [],
    config: {},
    conditions: { match: "all", rules: [adRule("is", "120201", "MUNA VITAL · Prueba gratis")] },
    delayMin: 0,
    activeHours: null,
  } as unknown as FlowTrigger;
  const nodes = [
    { id: "start", type: "start", position: { x: 0, y: 0 }, data: {} },
    { id: "m", type: "sendMessage", position: { x: 0, y: 0 }, data: { text: "Hola" } },
  ] as Node[];
  const g: SimGraph = { name: "MUNA", nodes, edges: [{ id: "e", source: "start", target: "m" }] as Edge[], triggers: [trigger] };
  const s = simStart(g, { name: "Lucía", phone: "+51999" }, "hola!! info");
  const text = s.lines.map((l) => l.text).join("\n");
  assert.match(text, /llega desde un anuncio/i);
  assert.match(text, /MUNA VITAL · Prueba gratis/);
  assert.match(text, /Hola/);
});
