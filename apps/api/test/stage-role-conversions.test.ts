/**
 * Las conversiones de Meta y los roles de las etapas: el evento de un rol
 * viaja con el rol (la compra con la etapa «Ganada», el lead interesado con la
 * de «Potencial»), y un embudo que no es de ventas nace sin avisar nada a Meta.
 * Sin base de datos.
 *
 *   npm run test:stageroles --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
process.env.PIPELINE_SWEEP = "off";
import { conversionsAfterRoleChange, type RoleStage, type StageConversionEvent } from "@crm/shared";
import { DEFAULT_STAGES, PipelineService } from "../src/modules/pipeline/pipeline.service";

const PURCHASE: StageConversionEvent = { eventName: "Purchase", withValue: true };
const LEAD: StageConversionEvent = { eventName: "LeadSubmitted", withValue: false };
const names = (events: StageConversionEvent[]) => events.map((e) => e.eventName);

const stage = (id: string, order: number, over: Partial<RoleStage> = {}): RoleStage => ({ id, order, isWon: false, isQualified: false, conversionEvents: [], ...over });
const NONE = { isWon: false, isQualified: false };
const moved = (r: ReturnType<typeof conversionsAfterRoleChange>) => Object.fromEntries(r.map((m) => [m.id, names(m.conversionEvents)]));

test("la nueva «Ganada» toma la compra de la etapa que la tenía y ya no es ganada", () => {
  // «Ganado» perdió el rol antes; ahora «Cerrado» lo gana.
  const r = conversionsAfterRoleChange([stage("ganado", 4, { conversionEvents: [PURCHASE] }), stage("cerrado", 5, { isWon: true })], "cerrado", NONE);
  assert.deepEqual(moved(r), { ganado: [], cerrado: ["Purchase"] });
  assert.equal(r.find((m) => m.id === "cerrado")!.conversionEvents[0]!.withValue, true, "con su configuración");
});

test("en el otro orden: al quitarle el rol a la vieja, la compra pasa a la que ya es «Ganada»", () => {
  // «Cerrado» ya es ganada (sin compra) y ahora «Ganado» deja de serlo.
  const r = conversionsAfterRoleChange([stage("ganado", 4, { conversionEvents: [PURCHASE] }), stage("cerrado", 5, { isWon: true })], "ganado", { isWon: true, isQualified: false });
  assert.deepEqual(moved(r), { ganado: [], cerrado: ["Purchase"] });
});

test("lo mismo con «Potencial» y el lead interesado, sin tocar los demás eventos", () => {
  const extra: StageConversionEvent = { eventName: "ViewContent", withValue: false };
  const r = conversionsAfterRoleChange(
    [stage("calificado", 2, { conversionEvents: [LEAD, extra] }), stage("interesado", 3, { isQualified: true, conversionEvents: [{ eventName: "AddToCart", withValue: false }] })],
    "interesado",
    NONE,
  );
  assert.deepEqual(moved(r), { calificado: ["ViewContent"], interesado: ["AddToCart", "LeadSubmitted"] });
});

test("solo mueve: no inventa un evento que nadie tenía ni borra el de quien pierde el rol sin heredera", () => {
  // Nadie avisa de la compra (la quitaron a propósito): la nueva ganada no la estrena.
  assert.deepEqual(conversionsAfterRoleChange([stage("a", 1), stage("b", 2, { isWon: true })], "b", NONE), []);
  // «Ganado» pierde el rol y ninguna otra es ganada: conserva su compra hasta que otra tome el rol.
  assert.deepEqual(conversionsAfterRoleChange([stage("ganado", 4, { conversionEvents: [PURCHASE] }), stage("otra", 5)], "ganado", { isWon: true, isQualified: false }), []);
  // La etapa ya tenía el evento: nada que mover.
  assert.deepEqual(conversionsAfterRoleChange([stage("x", 1, { isWon: true, conversionEvents: [PURCHASE] }), stage("y", 2, { conversionEvents: [PURCHASE] })], "x", NONE), []);
});

test("dos etapas ganadas a la vez: no le quita la compra a la que sigue siendo ganada", () => {
  const r = conversionsAfterRoleChange([stage("contado", 4, { isWon: true, conversionEvents: [PURCHASE] }), stage("credito", 5, { isWon: true })], "credito", NONE);
  assert.deepEqual(r, [], "la otra ganada conserva la suya; en la nueva la pantalla la recomienda");
});

test("cambiar a «Perdida» o a «Sin rol» no deja la compra en otra etapa por las buenas", () => {
  // De ganada a perdida, sin otra ganada: se queda donde está (la pantalla lo avisa).
  assert.deepEqual(conversionsAfterRoleChange([stage("fin", 4, { conversionEvents: [PURCHASE] })], "fin", { isWon: true, isQualified: false }), []);
});

// ── En el servicio ──────────────────────────────────────────

type Row = { id: string; pipelineId: string; name: string; order: number; isWon: boolean; isLost: boolean; isQualified: boolean; conversionEvents: StageConversionEvent[] };

function service(rows: Row[]) {
  const created: Record<string, unknown>[] = [];
  const find = (id: string) => rows.find((r) => r.id === id)!;
  const stageApi = {
    // Una copia, como hace la base: lo leído antes de guardar no cambia al guardar.
    findUnique: async ({ where }: { where: { id: string } }) => (find(where.id) ? { ...find(where.id) } : null),
    findUniqueOrThrow: async ({ where }: { where: { id: string } }) => ({ ...find(where.id), automations: [] }),
    findMany: async ({ where }: { where: { pipelineId: string } }) => rows.filter((r) => r.pipelineId === where.pipelineId),
    findFirst: async () => ({ id: "st-entrada" }),
    update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => ({ ...Object.assign(find(where.id), data), automations: [] }),
    createMany: async ({ data }: { data: Record<string, unknown>[] }) => (created.push(...data), { count: data.length }),
  };
  const pipelineRow = { id: "p-new", name: "x", order: 1, isDefault: false, inboundEnabled: false, inboundStageId: null, inboundDiscardDays: 0, channels: [], bot: null, _count: { stages: 6 } };
  const pipelineApi = {
    findFirst: async () => ({ order: 0 }),
    count: async () => 1,
    create: async ({ data }: { data: { name: string } }) => ({ ...pipelineRow, name: data.name }),
    updateMany: async () => ({ count: 0 }),
    update: async () => pipelineRow,
  };
  const prisma: Record<string, unknown> = { pipelineStage: stageApi, pipeline: pipelineApi };
  prisma.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma);
  const svc = new PipelineService(prisma as never, { orgId: () => "o1" } as never, { emit: () => true } as never, {} as never, {} as never);
  return { svc, rows, created };
}

const row = (id: string, order: number, over: Partial<Row> = {}): Row => ({ id, pipelineId: "p1", name: id, order, isWon: false, isLost: false, isQualified: false, conversionEvents: [], ...over });

test("al cambiar el rol desde la pantalla, la compra se va con la etapa «Ganada», en cualquier orden", async () => {
  // Primero se marca la nueva y después se le quita a la vieja.
  const a = service([row("ganado", 4, { isWon: true, conversionEvents: [PURCHASE] }), row("cerrado", 5)]);
  const first = await a.svc.updateStage("cerrado", { isWon: true, isLost: false, isQualified: false });
  assert.deepEqual(names(first.conversionEvents), [], "mientras las dos son ganadas, la vieja sigue avisando");
  const second = await a.svc.updateStage("ganado", { isWon: false, isLost: false, isQualified: false });
  assert.deepEqual(names(second.conversionEvents), [], "la vieja ya no avisa");
  assert.deepEqual(names(a.rows.find((r) => r.id === "cerrado")!.conversionEvents), ["Purchase"]);

  // Primero se le quita a la vieja y después se marca la nueva.
  const b = service([row("ganado", 4, { isWon: true, conversionEvents: [PURCHASE] }), row("cerrado", 5)]);
  await b.svc.updateStage("ganado", { isWon: false, isLost: false, isQualified: false });
  assert.deepEqual(names(b.rows.find((r) => r.id === "ganado")!.conversionEvents), ["Purchase"], "aún no hay otra ganada: la conserva");
  const gained = await b.svc.updateStage("cerrado", { isWon: true, isLost: false, isQualified: false });
  assert.deepEqual(names(gained.conversionEvents), ["Purchase"], "la respuesta ya trae el evento, para que la pantalla lo diga");
  assert.deepEqual(names(b.rows.find((r) => r.id === "ganado")!.conversionEvents), []);
});

test("renombrar una etapa o guardar sus eventos a mano no mueve nada", async () => {
  const t = service([row("ganado", 4, { isWon: true }), row("pagado", 3, { conversionEvents: [PURCHASE] })]);
  await t.svc.updateStage("ganado", { name: "Vendido" });
  assert.deepEqual(names(t.rows.find((r) => r.id === "pagado")!.conversionEvents), ["Purchase"]);
  // Quien manda los eventos junto con el rol decide él: no se le corrige.
  const other = service([row("ganado", 4, { conversionEvents: [PURCHASE] }), row("cerrado", 5)]);
  await other.svc.updateStage("cerrado", { isWon: true, isLost: false, isQualified: false, conversionEvents: [] });
  assert.deepEqual(names(other.rows.find((r) => r.id === "ganado")!.conversionEvents), ["Purchase"]);
  assert.deepEqual(names(other.rows.find((r) => r.id === "cerrado")!.conversionEvents), []);
});

test("un embudo de ventas nace avisando a Meta; uno que no lo es, sin ningún evento", async () => {
  const ventas = service([]);
  await ventas.svc.createPipeline({ name: "Mayoristas" });
  const withEvents = ventas.created.filter((s) => Array.isArray(s.conversionEvents) && (s.conversionEvents as unknown[]).length > 0);
  assert.deepEqual(withEvents.map((s) => s.name), ["Calificado", "Ganado"], "sin indicar nada, como siempre");

  const explicit = service([]);
  await explicit.svc.createPipeline({ name: "Mayoristas", conversions: true });
  assert.equal(explicit.created.filter((s) => (s.conversionEvents as unknown[] | undefined)?.length).length, 2);

  const soporte = service([]);
  await soporte.svc.createPipeline({ name: "Soporte", conversions: false });
  assert.equal(soporte.created.length, DEFAULT_STAGES.length, "las mismas etapas");
  assert.ok(soporte.created.every((s) => Array.isArray(s.conversionEvents) && (s.conversionEvents as unknown[]).length === 0), "ninguna avisa a Meta");
  assert.deepEqual(soporte.created.filter((s) => s.isWon || s.isQualified || s.isLost).map((s) => s.name), ["Calificado", "Ganado", "Perdido"], "los roles se mantienen");
});
