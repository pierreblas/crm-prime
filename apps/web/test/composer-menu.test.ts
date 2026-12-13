/**
 * El cuadro de escribir en el celular: con seis botones en fila la caja de
 * texto quedaba de 52 px y la ayuda se partía letra a letra. En un cuadro
 * angosto la barra deja solo «+», la caja, la IA y enviar; lo demás (emojis,
 * respuestas rápidas, copiloto) pasa al menú «+», con su nombre.
 *
 *   npm run test:composer --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { composerMenu, isCompactComposer } from "../src/features/inbox/composerMenu";

const base = { uploading: false, hasAttachment: false, channelKind: "whatsapp" as const, windowOpen: true };
const ids = (entries: { id: string }[]) => entries.map((e) => e.id);

test("angosto por debajo de 560 px: todos los celulares; sin medir todavía (0), como en la computadora", () => {
  assert.equal(isCompactComposer(360), true);
  assert.equal(isCompactComposer(412), true);
  assert.equal(isCompactComposer(559), true);
  assert.equal(isCompactComposer(560), false);
  assert.equal(isCompactComposer(1100), false);
  assert.equal(isCompactComposer(0), false);
});

test("en la computadora el «+» no cambia: adjuntar, plantilla y botones", () => {
  assert.deepEqual(ids(composerMenu({ ...base, compact: false, copilot: { ready: true, busy: false } })), ["attach", "template", "buttons"]);
});

test("en el celular el «+» suma respuestas rápidas, emojis y el copiloto", () => {
  const menu = composerMenu({ ...base, compact: true, copilot: { ready: true, busy: false } });
  assert.deepEqual(ids(menu), ["attach", "quick", "emoji", "copilot", "template", "buttons"]);
  assert.ok(menu.every((e) => e.labelKey && e.hintKey), "cada opción dice qué es y para qué sirve");
  assert.ok(menu.filter((e) => e.id !== "template" && e.id !== "buttons").every((e) => !e.disabled));
});

test("sin copiloto (no se ofrece en ese chat) no aparece en el menú", () => {
  assert.deepEqual(ids(composerMenu({ ...base, compact: true })), ["attach", "quick", "emoji", "template", "buttons"]);
});

test("el copiloto sin clave de IA, o mientras reescribe, sale apagado y dice por qué", () => {
  const sinClave = composerMenu({ ...base, compact: true, copilot: { ready: false, busy: false } }).find((e) => e.id === "copilot")!;
  assert.equal(sinClave.disabled, true);
  assert.equal(sinClave.disabledHintKey, "inbox.copilotNoKey");
  const ocupado = composerMenu({ ...base, compact: true, copilot: { ready: true, busy: true } }).find((e) => e.id === "copilot")!;
  assert.equal(ocupado.disabled, true);
  assert.equal(ocupado.disabledHintKey, "inbox.copilotRewriting");
});

test("adjuntar se apaga mientras sube o si ya hay un archivo; plantilla solo en WhatsApp; botones solo dentro de las 24 h", () => {
  const off = (o: Partial<Parameters<typeof composerMenu>[0]>, id: string) =>
    composerMenu({ ...base, compact: true, ...o }).find((e) => e.id === id)!.disabled;
  assert.equal(off({ uploading: true }, "attach"), true);
  assert.equal(off({ hasAttachment: true }, "attach"), true);
  assert.equal(off({}, "attach"), false);
  assert.equal(off({ channelKind: "instagram" }, "template"), true);
  assert.equal(off({ windowOpen: false }, "buttons"), true);
  // Mientras sube un archivo, lo demás del menú sigue a mano.
  assert.equal(off({ uploading: true }, "quick"), false);
  assert.equal(off({ uploading: true }, "emoji"), false);
});
