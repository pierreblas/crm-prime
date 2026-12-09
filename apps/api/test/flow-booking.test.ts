/**
 * Bloque «Agendar cita»: ofrece los próximos horarios libres de un servicio
 * como una lista y reserva el que elige el cliente. Sin base de datos: la
 * agenda es de mentira.
 *
 *   npm run test:flowbooking --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { edge, keyword, node, setup, type Row } from "./flow-harness";

const slot = (date: string, time: string, staff = "Carla") => ({ start: `${date}T${time}:00.000Z`, end: "", date, time, staff: { id: staff.toLowerCase(), name: staff } });
const SLOTS = [slot("2026-12-10", "10:00"), slot("2026-12-10", "11:00", "Bruno"), slot("2026-12-11", "09:30")];

function agenda(slots = SLOTS, failFirst = false) {
  const calls: Row[] = [];
  let failed = false;
  return {
    calls,
    flowSlots: async (q: Row) => (calls.push({ slots: q }), slots),
    flowBook: async (contactId: string, conversationId: string, serviceId: string, userId: string | null, start: string) => {
      calls.push({ book: { contactId, conversationId, serviceId, userId, start } });
      if (failFirst && !failed) {
        failed = true;
        throw new Error("Esa hora ya no está libre");
      }
      return "Limpieza dental, jueves 10 de diciembre, 10:00 con Carla";
    },
  };
}
const flow = (withNone = true) => [{
  id: "f", name: "Citas", triggers: keyword("cita"),
  nodes: [
    node("start", "start"),
    node("b", "booking", { serviceId: "svc1", text: "¿Qué horario te queda mejor?", bookingDays: 5, bookingSlots: 2 }),
    node("ok", "sendMessage", { text: "Listo: {{cita}}" }),
    node("none", "sendMessage", { text: "No tengo horarios esta semana" }),
  ],
  edges: [edge("start", "b"), edge("b", "ok"), ...(withNone ? [edge("b", "none", "none")] : [])],
}];

test("ofrece los próximos horarios libres como una lista (los primeros N) y espera", async () => {
  const a = agenda();
  const t = setup(flow(), { bookings: a });
  await t.says("quiero una cita");
  assert.deepEqual(a.calls[0], { slots: { serviceId: "svc1", userId: undefined, days: 5 } });
  const list = t.interactive[0]!;
  assert.equal(list.body, "¿Qué horario te queda mejor?");
  assert.equal(list.list.rows.length, 2);
  assert.match(list.list.rows[0].title, /10:00$/);
  assert.ok(list.list.rows[0].title.length <= 24);
  assert.equal(t.session()?.currentNodeId, "b");
});

test("al elegir un horario, reserva ese y sigue por la salida normal con {{cita}}", async () => {
  const a = agenda();
  const t = setup(flow(), { bookings: a });
  await t.says("cita");
  const row = t.interactive[0]!.list.rows[1];
  await t.says(row.title, row.id);
  assert.deepEqual(a.calls.find((c) => c.book)?.book, { contactId: "ct1", conversationId: "cv1", serviceId: "svc1", userId: "bruno", start: "2026-12-10T11:00:00.000Z" });
  assert.equal(t.sent.at(-1), "Listo: Limpieza dental, jueves 10 de diciembre, 10:00 con Carla");
});

test("también vale escribir el número de la opción", async () => {
  const a = agenda();
  const t = setup(flow(), { bookings: a });
  await t.says("cita");
  await t.says("1");
  assert.equal(a.calls.find((c) => c.book)?.book.start, "2026-12-10T10:00:00.000Z");
});

test("sin horarios libres sigue por «sin horarios»; sin conectarla, deja nota", async () => {
  const t = setup(flow(), { bookings: agenda([]) });
  await t.says("cita");
  assert.deepEqual(t.sent, ["No tengo horarios esta semana"]);
  const u = setup(flow(false), { bookings: agenda([]) });
  await u.says("cita");
  assert.deepEqual(u.sent, []);
  assert.match(u.notes.join("\n"), /no hay horarios libres/);
});

test("si el horario se ocupó mientras tanto, lo dice y vuelve a ofrecer los que quedan", async () => {
  const a = agenda(SLOTS, true);
  const t = setup(flow(), { bookings: a });
  await t.says("cita");
  await t.says("1");
  assert.match(t.sent.join("\n"), /ya no está libre/);
  assert.equal(t.interactive.length, 2, "una lista nueva");
  assert.equal(t.session()?.currentNodeId, "b");
});
