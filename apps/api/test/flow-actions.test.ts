/**
 * Acciones nuevas del bloque «Acción»: avisar a alguien del equipo, dar de
 * baja y volver a suscribir. Sin base de datos.
 *
 *   npm run test:flowactions --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { flowActionTypes } from "@crm/shared";
import { edge, keyword, node, setup } from "./flow-harness";

const flow = (data: Record<string, unknown>) => [{
  id: "f", name: "Aviso", triggers: keyword("hola"),
  nodes: [node("start", "start"), node("a", "action", data), node("m", "sendMessage", { text: "Listo" })],
  edges: [edge("start", "a"), edge("a", "m")],
}];

test("las acciones nuevas existen", () => {
  for (const a of ["notify", "opt_out", "opt_in"]) assert.ok((flowActionTypes as readonly string[]).includes(a), a);
});

test("avisar a una persona concreta: nota en el chat y aviso a esa persona, con variables; el flujo sigue", async () => {
  const t = setup(flow({ action: "notify", notifyUserId: "carla", notifyText: "{{nombre}} pidió una cotización" }), { contact: { name: "Ana" } });
  await t.says("hola");
  const notices = t.events.filter((e) => e.name === "flow.notice");
  assert.deepEqual(notices.map((e) => [e.payload.userId, e.payload.text, e.payload.conversationId, e.payload.contactName]), [["carla", "Ana pidió una cotización", "cv1", "Ana"]]);
  assert.match(t.notes.join("\n"), /avisó a Carla Vega: Ana pidió una cotización/);
  assert.deepEqual(t.sent, ["Listo"]);
});

test("avisar «al responsable del chat»: a quien lo tiene asignado", async () => {
  const t = setup(flow({ action: "notify", notifyUserId: "assigned", notifyText: "Revisa" }), { assignedAgentId: "carla" });
  await t.says("hola");
  assert.deepEqual(t.events.filter((e) => e.name === "flow.notice").map((e) => e.payload.userId), ["carla"]);
});

test("al responsable, sin nadie asignado: a los administradores", async () => {
  const t = setup(flow({ action: "notify", notifyUserId: "assigned", notifyText: "Revisa" }));
  await t.says("hola");
  assert.deepEqual(t.events.filter((e) => e.name === "flow.notice").map((e) => e.payload.userId), ["admin1"]);
  assert.match(t.notes.join("\n"), /avisó a Andrea/);
});

test("sin texto, el aviso dice algo útil", async () => {
  const t = setup(flow({ action: "notify", notifyUserId: "carla" }));
  await t.says("hola");
  assert.equal(t.events.find((e) => e.name === "flow.notice")?.payload.text, "Un flujo te pide revisar este chat");
});

test("dar de baja y volver a suscribir cambian el permiso del contacto, y el flujo sigue", async () => {
  const t = setup(flow({ action: "opt_out" }));
  await t.says("hola");
  assert.equal(t.contact.optIn, false);
  assert.deepEqual(t.sent, ["Listo"]);
  const u = setup(flow({ action: "opt_in" }), { contact: { optIn: false } });
  await u.says("hola");
  assert.equal(u.contact.optIn, true);
});
