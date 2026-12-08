/**
 * Avisos del editor de flujos para el bloque «Enviar mensaje».
 *
 * Con avisos un flujo no se puede activar, así que un aviso de más impide
 * algo que sí funciona: mandar solo una imagen, un video, un audio o un
 * archivo. El motor ya los envía sin texto (la imagen sale sin pie).
 *
 *   npm run test:flowissues --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Edge, Node } from "@xyflow/react";
import { computeIssues } from "../src/features/flows/flowGraph";

const node = (id: string, type: string, data: Record<string, unknown> = {}): Node => ({ id, type, position: { x: 0, y: 0 }, data });
const edge = (source: string, target: string): Edge => ({ id: `${source}-${target}`, source, target });
/** Los avisos de un «Enviar mensaje» conectado a Inicio. */
const issuesOf = (data: Record<string, unknown>) =>
  computeIssues([node("start", "start"), node("m", "sendMessage", data)], [edge("start", "m")]).get("m") ?? [];

test("un mensaje con solo un adjunto vale: imagen, video, audio o archivo, sin texto", () => {
  for (const mediaKind of ["IMAGE", "VIDEO", "AUDIO", "DOCUMENT"]) {
    assert.deepEqual(issuesOf({ mediaUrl: "storage://a", mediaKind }), [], mediaKind);
  }
  assert.deepEqual(issuesOf({ mediaUrl: "storage://a", mediaKind: "IMAGE", text: "   " }), [], "un texto en blanco no cuenta como falta");
});

test("un mensaje con solo texto vale, como siempre", () => {
  assert.deepEqual(issuesOf({ text: "Hola, ¿en qué te ayudo?" }), []);
});

test("sin texto ni adjunto sigue avisando, y dice las dos formas de arreglarlo", () => {
  assert.deepEqual(issuesOf({}), ["Falta el texto del mensaje o un adjunto"]);
  assert.deepEqual(issuesOf({ text: "   " }), ["Falta el texto del mensaje o un adjunto"]);
});
