/**
 * Cuando el agente marca la compra, la oportunidad queda con el precio del
 * producto que vendió. Sin valor la compra no le llega a Meta (espera a que
 * una persona lo escriba) ni suma en el panel. Base de datos simulada.
 *
 *   npm run test:agentpurchase --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { AgentActionsService } from "../src/modules/ai/agent-actions.service";
import { EMPTY_TOOL_CONTEXT, resolveTools } from "../src/modules/ai/tools.registry";

type Deal = { id: string; contactId: string; stageId: string; value: number | null; currency: string };
type Product = { name: string; price: number; currency: string; isActive?: boolean; prices?: { currency: string; amount: number; regularAmount?: number | null }[] };

function setup(opts: { deal?: Partial<Deal> | null; products?: Product[] } = {}) {
  let deal: Deal | null = opts.deal === null ? null : { id: "d1", contactId: "ct1", stageId: "nuevo", value: null, currency: "PEN", ...opts.deal };
  const stages = [
    { id: "nuevo", name: "Nuevo", pipelineId: "p1", isWon: false },
    { id: "ganado", name: "Ganado", pipelineId: "p1", isWon: true },
  ];
  // Cada aviso, con cómo estaba la oportunidad en ese instante (lo que leerá quien lo escucha).
  const emitted: { name: string; payload: Record<string, unknown>; value: number | null | undefined }[] = [];
  const dealDb = {
    findFirst: async () => (deal ? { ...deal, discardedAt: null, stage: { pipelineId: "p1" } } : null),
    update: async ({ data }: { data: Partial<Deal> }) => Object.assign(deal!, data),
    create: async ({ data }: { data: Omit<Deal, "id"> }) => (deal = { id: "d1", value: null, ...data }),
  };
  const prisma = {
    deal: dealDb,
    pipeline: { findFirst: async () => ({ id: "p1" }) },
    pipelineStage: { findFirst: async ({ where }: { where: { isWon?: boolean } }) => stages.find((s) => !!where.isWon === s.isWon) ?? null },
    contact: { findUnique: async () => ({ orgId: "o1", name: "Ana", phone: "+51999000111", currency: "PEN" }) },
    product: {
      findFirst: async ({ where }: { where: { name: { equals: string }; isActive: boolean } }) => {
        const p = (opts.products ?? []).find((x) => x.name.toLowerCase() === where.name.equals.toLowerCase() && x.isActive !== false);
        return p ? { regularPrice: null, saleEndsAt: null, prices: [], ...p } : null;
      },
    },
    $transaction: async <T>(run: (tx: unknown) => Promise<T>) => run({ $executeRaw: async () => 0, deal: { ...dealDb, findFirst: async () => deal } }),
  };
  const events = { emit: (name: string, payload: Record<string, unknown>) => void emitted.push({ name, payload, value: deal?.value }) };
  const svc = new AgentActionsService(prisma as never, { orgId: () => "o1" } as never, {} as never, events as never, {} as never, {} as never);
  const purchase = (input: Record<string, unknown> = {}) => svc.execute("mark_lead", { status: "purchase", ...input }, "ct1");
  return { svc, purchase, emitted, deal: () => deal! };
}

const EXCEL: Product = { name: "Curso de Excel", price: 350, currency: "PEN" };

test("con el producto que compró, la oportunidad pasa a ganada ya con su precio", async () => {
  const t = setup({ products: [EXCEL] });
  const said = await t.purchase({ product: "curso de excel", reason: "pagó" });
  assert.equal(t.deal().stageId, "ganado");
  assert.equal(t.deal().value, 350);
  assert.equal(t.deal().currency, "PEN");
  const moved = t.emitted.find((e) => e.name === "deal.stage_changed")!;
  assert.equal(moved.value, 350, "el valor ya está cuando se avisa del cambio de etapa: la compra sale a Meta con él");
  assert.match(said, /350/);
  assert.match(t.svc.summarize("mark_lead", { status: "purchase", product: "Curso de Excel" }), /Curso de Excel/);
});

test("usa el precio en la moneda de la oportunidad si el producto lo tiene; si no, el precio base con su moneda", async () => {
  const product: Product = { name: "Mentoría", price: 100, currency: "USD", prices: [{ currency: "PEN", amount: 350 }] };
  const soles = setup({ products: [product] });
  await soles.purchase({ product: "Mentoría" });
  assert.deepEqual([soles.deal().value, soles.deal().currency], [350, "PEN"]);

  const pesos = setup({ products: [product], deal: { currency: "MXN" } });
  await pesos.purchase({ product: "Mentoría" });
  assert.deepEqual([pesos.deal().value, pesos.deal().currency], [100, "USD"]);
});

test("la cantidad multiplica el precio", async () => {
  const t = setup({ products: [EXCEL] });
  await t.purchase({ product: "Curso de Excel", quantity: 3 });
  assert.equal(t.deal().value, 1050);
});

test("no pisa el valor que ya puso una persona", async () => {
  const t = setup({ products: [EXCEL], deal: { value: 500 } });
  await t.purchase({ product: "Curso de Excel" });
  assert.equal(t.deal().value, 500);
  assert.equal(t.deal().stageId, "ganado");
});

test("sin producto, con uno que no está en el catálogo o sin precio, la venta queda sin valor y el agente lo sabe", async () => {
  const none = setup({ products: [EXCEL] });
  await none.purchase();
  assert.equal(none.deal().value, null);
  assert.equal(none.deal().stageId, "ganado", "la compra se marca igual");

  const unknown = setup({ products: [EXCEL] });
  assert.match(await unknown.purchase({ product: "Curso de Python" }), /no está en el catálogo/i);
  assert.equal(unknown.deal().value, null);

  const free = setup({ products: [{ name: "Clase de prueba", price: 0, currency: "PEN" }] });
  assert.match(await free.purchase({ product: "Clase de prueba" }), /no tiene precio/i);
  assert.equal(free.deal().value, null);
});

test("si ya estaba en la etapa de compra sin valor, se lo pone y avisa para que salga la compra que esperaba", async () => {
  const t = setup({ products: [EXCEL], deal: { stageId: "ganado" } });
  await t.purchase({ product: "Curso de Excel" });
  assert.equal(t.deal().value, 350);
  assert.deepEqual(t.emitted.find((e) => e.name === "deal.value_changed")?.payload, { orgId: "o1", dealId: "d1" });
  assert.equal(t.emitted.some((e) => e.name === "deal.stage_changed"), false, "no cambió de etapa");
});

test("si no tenía oportunidad, se crea ya con el valor", async () => {
  const t = setup({ products: [EXCEL], deal: null });
  await t.purchase({ product: "Curso de Excel" });
  assert.deepEqual([t.deal().stageId, t.deal().value, t.deal().currency], ["ganado", 350, "PEN"]);
  assert.equal(t.emitted.find((e) => e.name === "deal.stage_changed")?.value, 350);
});

test("el producto solo cuenta al marcar la compra", async () => {
  const t = setup({ products: [EXCEL] });
  await t.svc.execute("mark_lead", { status: "potential", product: "Curso de Excel" }, "ct1").catch(() => undefined);
  assert.equal(t.deal().value, null);
});

test("el agente puede decir qué producto compró solo si el embudo tiene etapa de compra", () => {
  const props = (leadStatuses: string[]) =>
    Object.keys((resolveTools(["mark_lead"], { ...EMPTY_TOOL_CONTEXT, leadStatuses })[0]!.input_schema as { properties: object }).properties);
  assert.deepEqual(props(["potential", "purchase", "lost"]), ["status", "reason", "product", "quantity"]);
  assert.deepEqual(props(["potential", "lost"]), ["status", "reason"]);
});
