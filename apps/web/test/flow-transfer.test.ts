/**
 * Duplicar, exportar e importar flujos. Sin red: lo que se manda a crear y lo
 * que se descarga.
 *
 *   npm run test:flowtransfer --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { FlowDto } from "@crm/shared";
import { duplicateFlowInput, flowExportFile, parseFlowImport } from "../src/features/flows/flowTransfer";

const flow = {
  id: "f1",
  name: "Bienvenida",
  isActive: true,
  channelId: "ch1",
  triggers: [{ id: "t1", type: "keyword", keywords: ["hola"], config: {}, conditions: { match: "all", rules: [] }, delayMin: 0, activeHours: null }],
  nodes: [
    { id: "start", type: "start", position: { x: 0, y: 0 }, data: {} },
    { id: "m", type: "sendMessage", position: { x: 300, y: 0 }, data: { text: "Hola {{nombre}}" } },
  ],
  edges: [{ id: "e1", source: "start", target: "m", sourceHandle: null }],
} as unknown as FlowDto;

test("duplicar: una copia inactiva con el mismo contenido y «(copia)» en el nombre", () => {
  const copy = duplicateFlowInput(flow);
  assert.equal(copy.name, "Bienvenida (copia)");
  assert.equal(copy.isActive, false, "inactiva: dos flujos con la misma palabra clave compiten");
  assert.equal(copy.channelId, "ch1");
  assert.deepEqual(copy.nodes, flow.nodes);
  assert.deepEqual(copy.edges, flow.edges);
  assert.deepEqual(copy.triggers, flow.triggers);
});

test("el nombre de la copia no pasa de 120 caracteres", () => {
  assert.equal(duplicateFlowInput({ ...flow, name: "x".repeat(120) }).name.length, 120);
});

test("exportar: un archivo .json con el flujo, sin el número de WhatsApp (es de tu cuenta)", () => {
  const file = flowExportFile(flow);
  assert.equal(file.fileName, "flujo-bienvenida.json");
  const data = JSON.parse(file.content);
  assert.equal(data.driony, "flujo");
  assert.equal(data.version, 1);
  assert.equal(data.name, "Bienvenida");
  assert.deepEqual(data.nodes, flow.nodes);
  assert.equal("channelId" in data, false);
  assert.equal("id" in data, false);
});

test("importar lo exportado: se crea inactivo, para cualquier número, con «(importado)»", () => {
  const r = parseFlowImport(flowExportFile(flow).content);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.input.name, "Bienvenida (importado)");
  assert.equal(r.input.isActive, false);
  assert.equal(r.input.channelId, null);
  assert.equal(r.input.nodes.length, 2);
});

test("importar algo que no es un flujo dice por qué", () => {
  const notJson = parseFlowImport("hola");
  assert.equal(notJson.ok, false);
  assert.match(!notJson.ok ? notJson.error : "", /no es un archivo JSON/);
  const notFlow = parseFlowImport(JSON.stringify({ driony: "flujo", version: 1, name: "X", nodes: [{ id: "a" }], edges: [] }));
  assert.equal(notFlow.ok, false);
  assert.match(!notFlow.ok ? notFlow.error : "", /no tiene el formato de un flujo/);
  const other = parseFlowImport(JSON.stringify({ foo: 1 }));
  assert.equal(other.ok, false);
});
