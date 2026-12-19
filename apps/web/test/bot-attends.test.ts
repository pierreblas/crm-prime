/**
 * «Dónde contesta» del agente: el resumen de la lista y de la ficha, lo que
 * dice cada fila y qué se manda al guardar.
 *
 *   npm run test:botattends --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_BOT_ATTENDS, type BotTargets } from "@crm/shared";
import { attendsText, changedAttends, ownSummary, targetHint, toggleTarget } from "../src/features/bots/attends";

const lia = { id: "lia", name: "Lia" };
const max = { id: "max", name: "Max" };
const targets: BotTargets = {
  whatsapp: [
    { id: "n1", name: "Ventas · +51 900 000 001", bot: lia },
    { id: "n2", name: "+51 900 000 002", bot: max },
    { id: "n3", name: "+51 900 000 003", bot: null },
  ],
  messenger: [{ id: "p1", name: "Driony", bot: null }],
  instagram: [{ id: "p1", name: "@driony", bot: max }],
  tiktok: [],
  pipelines: [{ id: "e1", name: "Ventas", bot: null }],
};
const attends = (over: Partial<typeof EMPTY_BOT_ATTENDS>) => ({ ...EMPTY_BOT_ATTENDS, ...over });

test("un sitio de un tipo se nombra; varios se cuentan", () => {
  assert.deepEqual(ownSummary(attends({ whatsapp: ["n1"], instagram: ["p1"] }), targets), ["WhatsApp Ventas · +51 900 000 001", "Instagram @driony"]);
  assert.deepEqual(ownSummary(attends({ whatsapp: ["n1", "n2", "n3"], pipelines: ["e1"] }), targets), ["3 números de WhatsApp", "embudo Ventas"]);
});

test("un sitio marcado que ya no está en uso no cuenta", () => {
  assert.deepEqual(ownSummary(attends({ whatsapp: ["desconectado"] }), targets), []);
  assert.deepEqual(attendsText({ attends: attends({ whatsapp: ["desconectado"] }), targets, principal: false }), { text: "En ningún sitio", none: true });
});

test("la frase: sin nada, con lo suyo y el principal", () => {
  assert.deepEqual(attendsText({ attends: attends({}), targets, principal: false }), { text: "En ningún sitio", none: true });
  assert.equal(attendsText({ attends: attends({ whatsapp: ["n1"], messenger: ["p1"], pipelines: ["e1"] }), targets, principal: false }).text, "WhatsApp Ventas · +51 900 000 001, Messenger Driony y embudo Ventas");
  assert.deepEqual(attendsText({ attends: attends({}), targets, principal: true }), { text: "Todo lo que no tiene agente propio", none: false });
  assert.equal(attendsText({ attends: attends({ whatsapp: ["n1", "n2"] }), targets, principal: true }).text, "Todo lo que no tiene agente propio, y 2 números de WhatsApp");
});

test("cada fila dice quién contesta hoy y qué pasa al marcarla", () => {
  const base = { botId: "lia", principal: false, principalName: "Max" };
  const n = (id: string) => targets.whatsapp.find((t) => t.id === id)!;
  // De otro agente: marcarlo se lo quita, y la fila lo avisa.
  assert.deepEqual(targetHint({ ...base, kind: "whatsapp", target: n("n2"), checked: false }), { text: "Ahora contesta Max", tone: "muted" });
  assert.deepEqual(targetHint({ ...base, kind: "whatsapp", target: n("n2"), checked: true }), { text: "Se lo quitas a Max", tone: "warn" });
  // Suyo.
  assert.deepEqual(targetHint({ ...base, kind: "whatsapp", target: n("n1"), checked: true }), { text: "Contesta este agente", tone: "on" });
  // Suyo y desmarcado: al guardar queda sin agente propio.
  assert.deepEqual(targetHint({ ...base, kind: "whatsapp", target: n("n1"), checked: false }), { text: "Lo contesta Max, el principal", tone: "muted" });
  // Sin agente: lo cubre el principal, que puede ser este mismo.
  assert.deepEqual(targetHint({ ...base, kind: "whatsapp", target: n("n3"), checked: false }), { text: "Lo contesta Max, el principal", tone: "muted" });
  assert.deepEqual(targetHint({ ...base, principal: true, kind: "whatsapp", target: n("n3"), checked: false }), { text: "Lo contesta este agente por ser el principal", tone: "on" });
  assert.deepEqual(targetHint({ ...base, principalName: null, kind: "whatsapp", target: n("n3"), checked: false }), { text: "No lo contesta ningún agente", tone: "warn" });
  // Un embudo sin agente no cae en el principal: decide el canal.
  assert.deepEqual(targetHint({ ...base, principal: true, kind: "pipelines", target: targets.pipelines[0]!, checked: false }), { text: "Sin agente propio: decide el canal", tone: "muted" });
  // Agente nuevo (sin id): todo lo que tiene agente es de otro.
  assert.equal(targetHint({ ...base, botId: null, kind: "whatsapp", target: n("n1"), checked: true }).text, "Se lo quitas a Lia");
});

test("marcar y desmarcar deja la lista ordenada y sin repetidos", () => {
  let a = attends({ whatsapp: ["n2"] });
  a = toggleTarget(a, "whatsapp", "n1", true);
  a = toggleTarget(a, "whatsapp", "n1", true);
  assert.deepEqual(a.whatsapp, ["n1", "n2"]);
  assert.deepEqual(toggleTarget(a, "whatsapp", "n2", false).whatsapp, ["n1"]);
  assert.deepEqual(a.instagram, [], "los demás tipos no se tocan");
});

test("al guardar solo viajan los tipos que cambiaron", () => {
  const before = attends({ whatsapp: ["n1", "n2"], instagram: ["p1"] });
  assert.deepEqual(changedAttends(before, attends({ whatsapp: ["n2", "n1"], instagram: ["p1"] })), {}, "el orden no es un cambio");
  assert.deepEqual(changedAttends(before, attends({ whatsapp: ["n1"], instagram: ["p1"] })), { whatsapp: ["n1"] });
  assert.deepEqual(changedAttends(before, attends({ whatsapp: ["n1", "n2"] })), { instagram: [] }, "soltarlo todo también viaja");
});
