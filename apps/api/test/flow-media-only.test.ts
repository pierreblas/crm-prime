/**
 * «Enviar mensaje» con solo un adjunto. Sin base de datos.
 *
 * El editor de flujos deja activar un mensaje sin texto si lleva un adjunto,
 * porque el motor lo manda así: la imagen o el video sin pie, y el audio solo.
 * Esta prueba fija esa parte, que es de la que depende el editor.
 *
 *   npm run test:flowmedia --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { FlowEngineService } from "../src/modules/ai/flow-engine.service";

type Row = Record<string, unknown>;

/** Lo que el motor manda por un bloque «Enviar mensaje» con esos datos. */
async function sentBy(data: Row): Promise<Row[]> {
  const sent: Row[] = [];
  const engine = Object.create(FlowEngineService.prototype) as Row & { sendMessageNode(c: string, node: unknown, vars: Row): Promise<void> };
  engine.messaging = { queueOutbound: async (dto: Row) => sent.push(dto) };
  engine.send = async (_conversationId: string, text: string) => sent.push({ texto: text });
  await engine.sendMessageNode("cv1", { id: "m", type: "sendMessage", data }, {});
  return sent;
}

test("solo una imagen o un video: sale el adjunto, sin pie y sin un texto aparte", async () => {
  assert.deepEqual(await sentBy({ mediaUrl: "storage://foto", mediaKind: "IMAGE" }), [{ conversationId: "cv1", type: "IMAGE", mediaUrl: "storage://foto" }]);
  assert.deepEqual(await sentBy({ mediaUrl: "storage://demo", mediaKind: "VIDEO", text: "   " }), [{ conversationId: "cv1", type: "VIDEO", mediaUrl: "storage://demo" }]);
});

test("solo un audio: sale el audio y nada más", async () => {
  assert.deepEqual(await sentBy({ mediaUrl: "storage://nota", mediaKind: "AUDIO" }), [{ conversationId: "cv1", type: "AUDIO", mediaUrl: "storage://nota" }]);
});

test("con texto sigue igual: de pie en la imagen, y después del audio en su propio mensaje", async () => {
  assert.deepEqual(await sentBy({ mediaUrl: "storage://foto", mediaKind: "IMAGE", text: "Mira el modelo" }), [
    { conversationId: "cv1", type: "IMAGE", mediaUrl: "storage://foto", caption: "Mira el modelo" },
  ]);
  assert.deepEqual(await sentBy({ mediaUrl: "storage://nota", mediaKind: "AUDIO", text: "Escúchalo" }), [
    { conversationId: "cv1", type: "AUDIO", mediaUrl: "storage://nota" },
    { texto: "Escúchalo" },
  ]);
});
