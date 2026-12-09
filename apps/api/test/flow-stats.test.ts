/**
 * Los números de cada flujo (últimos 7 días) y su registro. Sin base de datos.
 *
 *   npm run test:flowstats --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { FlowService } from "../src/modules/ai/flow.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function service(rows: { flows?: Row[]; grouped?: Row[]; runs?: Row[] }) {
  const asked: Row = {};
  const prisma = {
    flow: {
      findMany: async () => rows.flows ?? [],
      findUnique: async ({ where }: Row) => (rows.flows ?? []).find((f) => f.id === where.id) ?? null,
    },
    whatsappConnection: { findMany: async () => [] },
    agentConfig: { findMany: async () => [] },
    user: { findMany: async () => [] },
    flowRun: {
      groupBy: async (a: Row) => ((asked.groupBy = a), rows.grouped ?? []),
      findMany: async (a: Row) => ((asked.runs = a), rows.runs ?? []),
    },
  };
  return { svc: new FlowService(prisma as never, {} as never), asked };
}

const flow = (id: string) => ({ id, name: id, isActive: true, triggers: [], nodes: [{ id: "start" }], channel: null, updatedAt: new Date() });

test("la lista trae, por flujo, cuántos entraron y cómo terminaron en los últimos 7 días", async () => {
  const { svc, asked } = service({
    flows: [flow("a"), flow("b")],
    grouped: [
      { flowId: "a", status: "completed", _count: { _all: 9 } },
      { flowId: "a", status: "silent", _count: { _all: 2 } },
      { flowId: "a", status: "handed_off", _count: { _all: 3 } },
      { flowId: "a", status: "waiting", _count: { _all: 4 } },
      { flowId: "a", status: "running", _count: { _all: 1 } },
      { flowId: "a", status: "stopped", _count: { _all: 1 } },
    ],
  });
  const { flows } = await svc.list();
  assert.deepEqual(flows.find((f) => f.id === "a")?.stats, { started: 20, completed: 9, silent: 2, handedOff: 3, waiting: 5, stopped: 1 });
  assert.deepEqual(flows.find((f) => f.id === "b")?.stats, { started: 0, completed: 0, silent: 0, handedOff: 0, waiting: 0, stopped: 0 });
  const since = (asked.groupBy as Row).where.startedAt.gte as Date;
  assert.ok(Math.abs(Date.now() - since.getTime() - 7 * 86_400_000) < 60_000, "desde hace 7 días");
});

test("el registro: los últimos arranques, con el contacto (teléfono tapado si no hay nombre) y dónde se quedó", async () => {
  const at = new Date("2026-12-08T15:00:00Z");
  const { svc, asked } = service({
    flows: [flow("a")],
    runs: [
      { id: "r1", status: "silent", origin: "customer", lastNodeId: "c", note: "terminó sin responder al cliente: «en otro caso»…", startedAt: at, endedAt: at, conversationId: "cv1", conversation: { contact: { name: "Ana", phone: "+51999111222" } } },
      { id: "r2", status: "waiting", origin: "event", lastNodeId: "q", note: null, startedAt: at, endedAt: null, conversationId: "cv2", conversation: { contact: { name: null, phone: "+51999333444" } } },
    ],
  });
  const runs = await svc.runs("a");
  assert.equal((asked.runs as Row).where.flowId, "a");
  assert.equal((asked.runs as Row).take, 50);
  assert.deepEqual(runs[0], { id: "r1", status: "silent", origin: "customer", lastNodeId: "c", note: "terminó sin responder al cliente: «en otro caso»…", startedAt: at.toISOString(), endedAt: at.toISOString(), conversationId: "cv1", contactName: "Ana" });
  assert.notEqual(runs[1]!.contactName, "+51999333444", "el teléfono no va entero");
  assert.match(runs[1]!.contactName, /444$/);
  assert.equal(runs[1]!.endedAt, null);
});

test("el registro de un flujo que no existe es un 404", async () => {
  const { svc } = service({ flows: [] });
  await assert.rejects(() => svc.runs("nope"), /no encontrado/i);
});
