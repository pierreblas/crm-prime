/**
 * API pública (y servidor MCP, que usa estas mismas operaciones): crear o
 * mover una oportunidad avisa de que entró en la etapa, igual que el tablero.
 * De ese aviso cuelgan las conversiones de Meta, las automatizaciones de la
 * etapa y los flujos «cambia de etapa». Base de datos simulada.
 *
 *   npm run test:publicapistages --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { PublicApiService } from "../src/modules/public-api/public-api.service";

type Emitted = { name: string; payload: Record<string, unknown> };

function setup() {
  const stages = [
    { id: "st-nuevo", name: "Nuevo" },
    { id: "st-ganado", name: "Ganado" },
  ];
  const deals = new Map<string, Record<string, unknown>>();
  const emitted: Emitted[] = [];
  const full = (d: Record<string, unknown>) => ({
    ...d,
    stage: stages.find((s) => s.id === d.stageId)!,
    contact: { phone: "+51999000111", name: "Ana" },
    owner: null,
  });
  const prisma = {
    contact: { upsert: async () => ({ id: "ct1", phone: "+51999000111", name: "Ana", currency: null }) },
    pipelineStage: {
      findFirst: async ({ where }: { where: { name?: { equals: string } } }) =>
        where.name ? (stages.find((s) => s.name.toLowerCase() === where.name!.equals.toLowerCase()) ?? null) : stages[0],
      findMany: async () => stages,
    },
    deal: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const now = new Date();
        const row = { id: `d${deals.size + 1}`, value: null, stageEnteredAt: now, createdAt: now, updatedAt: now, ...data };
        deals.set(row.id, row);
        return full(row);
      },
      // Una copia, como la base: lo leído antes no cambia cuando la fila se actualiza.
      findUnique: async ({ where }: { where: { id: string } }) => (deals.has(where.id) ? { ...deals.get(where.id)! } : null),
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => full(Object.assign(deals.get(where.id)!, data)),
    },
  };
  const svc = new PublicApiService(
    prisma as never,
    { orgId: () => "o1" } as never,
    {} as never,
    { emit: async () => undefined } as never,
    { assertCanAdd: async () => undefined } as never,
    { emit: (name: string, payload: Record<string, unknown>) => emitted.push({ name, payload }) } as never,
  );
  return { svc, emitted };
}

const stageChanges = (emitted: Emitted[]) => emitted.filter((e) => e.name === "deal.stage_changed").map((e) => e.payload);

test("crear una oportunidad por la API avisa de que entró en su etapa", async () => {
  const t = setup();
  const deal = await t.svc.createDeal({ phone: "+51999000111", title: "Curso", stage: "Ganado", value: 300 } as never);
  assert.deepEqual(stageChanges(t.emitted), [{ orgId: "o1", dealId: deal.id, contactId: "ct1", stageId: "st-ganado" }]);
  assert.ok(t.emitted.some((e) => e.name === "pipeline.changed"), "y el tablero abierto se refresca");
});

test("moverla por la API avisa igual que arrastrarla en el tablero", async () => {
  const t = setup();
  const deal = await t.svc.createDeal({ phone: "+51999000111", title: "Curso" } as never);
  t.emitted.length = 0;
  await t.svc.moveDeal(deal.id, "ganado");
  assert.deepEqual(stageChanges(t.emitted), [{ orgId: "o1", dealId: deal.id, contactId: "ct1", stageId: "st-ganado" }]);
});

test("pedir la etapa en la que ya está no vuelve a avisar", async () => {
  const t = setup();
  const deal = await t.svc.createDeal({ phone: "+51999000111", title: "Curso", stage: "Ganado" } as never);
  t.emitted.length = 0;
  await t.svc.moveDeal(deal.id, "Ganado");
  assert.deepEqual(stageChanges(t.emitted), [], "un sistema externo que repite la llamada no dispara otra vez las automatizaciones");
});
