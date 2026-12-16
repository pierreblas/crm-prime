/**
 * Borradores de plantilla: los que se guardan sin mandar a Meta.
 *
 * Hasta el 2026-12-09 un borrador no tenía salida: el panel lo mostraba como
 * «En revisión» y no había forma de mandarlo a Meta después, solo borrarlo y
 * volver a escribirlo. Ahora se manda cuando uno quiere, con las mismas
 * comprobaciones que al crearla. Sin base de datos ni red: dobles.
 *
 *   npm run test:templatedrafts --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { TemplateButton, WaForm } from "@crm/shared";
import { TemplateService } from "../src/modules/campaigns/template.service";

type Row = Record<string, unknown>;

const FILE = "6f1c2a34-5b6d-4e7f-8a90-123456789001";
const storage = {
  read: async (id: string) => (id === FILE ? { buffer: Buffer.from("x"), size: 1, mimeType: "image/jpeg", fileName: "promo.jpg" } : null),
  save: async () => ({ id: FILE, mimeType: "image/jpeg", size: 1 }),
  remove: async () => undefined,
};
const FORM: WaForm = {
  title: "Déjanos tus datos",
  intro: null,
  fields: [{ id: "tu_nombre", type: "text", label: "Tu nombre", required: true }],
  submitLabel: "Enviar",
};

const draft = (o: Row = {}): Row => ({
  id: "t1",
  orgId: "o1",
  waTemplateId: null,
  name: "recordatorio_pago",
  language: "es",
  category: "UTILITY",
  status: "PENDING",
  header: null,
  body: "Hola {{1}}, tu cuota vence el {{2}}.",
  footer: null,
  buttons: [],
  cards: null,
  variables: [
    { index: 1, label: "Luis" },
    { index: 2, label: "15 de diciembre" },
  ],
  rejectedReason: null,
  readOnly: false,
  syncedAt: null,
  createdAt: new Date(0),
  ...o,
});

function setup(row: Row | null, metaCreate?: (def: Row, handle?: string) => Promise<{ id: string; status: string }>) {
  const updates: Row[] = [];
  const sent: { def?: Row; handle?: string } = {};
  const published: string[] = [];
  const svc = new TemplateService(
    {
      template: {
        findUnique: async () => row,
        update: async (a: { data: Row }) => (updates.push(a.data), { ...row, ...a.data }),
      },
    } as never,
    { orgId: () => "o1" } as never,
    {
      uploadHeaderExample: async () => "h-1",
      create:
        metaCreate ??
        (async (def: Row, handle?: string) => ((sent.def = def), (sent.handle = handle), { id: "wa7", status: "PENDING" })),
    } as never,
    storage as never,
    { publish: async (name: string) => (published.push(name), "flow-1") } as never,
  );
  return { svc, updates, sent, published };
}

test("un borrador se manda a Meta después: queda con su id de Meta y en revisión", async () => {
  const { svc, updates, sent } = setup(draft());
  const dto = await svc.submit("t1");

  assert.equal(sent.def?.name, "recordatorio_pago");
  assert.equal(sent.def?.body, "Hola {{1}}, tu cuota vence el {{2}}.");
  assert.deepEqual(sent.def?.variables, draft().variables, "Meta revisa con los ejemplos de cada variable");
  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.waTemplateId, "wa7");
  assert.equal(updates[0]!.status, "PENDING");
  assert.ok(updates[0]!.syncedAt instanceof Date);
  assert.equal(dto.waTemplateId, "wa7");
});

test("con imagen en el encabezado, sube su archivo de ejemplo; sin archivo, no la manda", async () => {
  const withFile = setup(draft({ header: { format: "IMAGE", example: `storage://${FILE}` } }));
  await withFile.svc.submit("t1");
  assert.equal(withFile.sent.handle, "h-1");

  const noFile = setup(draft({ header: { format: "IMAGE" } }));
  await assert.rejects(noFile.svc.submit("t1"), /archivo de ejemplo/);
  assert.equal(noFile.updates.length, 0);
});

test("con botón de formulario, publica antes el formulario y guarda su id en el botón", async () => {
  const buttons: TemplateButton[] = [{ type: "FLOW", text: "Dejar mis datos", flowId: null, form: FORM }];
  const { svc, updates, published } = setup(draft({ category: "MARKETING", body: "¿Te llamamos?", variables: [], buttons }));
  await svc.submit("t1");

  assert.equal(published.length, 1);
  assert.equal((updates[0]!.buttons as { flowId: string }[])[0]!.flowId, "flow-1");
});

test("una plantilla que ya está en Meta no se vuelve a mandar", async () => {
  const { svc, updates } = setup(draft({ waTemplateId: "wa1", status: "APPROVED" }));
  await assert.rejects(svc.submit("t1"), /ya está en Meta/);
  assert.equal(updates.length, 0);
});

// 2026-12-15: el dueño vio que una plantilla ya aprobada se podía editar. Solo
// cambiaba la copia de Driony: Meta seguía mandando lo aprobado y el chat
// mostraba otra cosa.
test("una plantilla que ya está en Meta no se edita", async () => {
  const { svc, updates } = setup(draft({ waTemplateId: "wa1", status: "APPROVED" }));
  await assert.rejects(svc.update("t1", { body: "Hola {{1}}, otro texto el {{2}}." }), /ya está en Meta/);
  await assert.rejects(svc.update("t1", { footer: "Pie nuevo" }), /ya está en Meta/);
  await assert.rejects(svc.update("t1", { category: "MARKETING" }), /ya está en Meta/);
  assert.equal(updates.length, 0);
});

test("en una que ya está en Meta solo se dice qué va en cada variable (es de Driony)", async () => {
  const { svc, updates } = setup(draft({ waTemplateId: "wa1", status: "APPROVED" }));
  await svc.update("t1", { variables: [{ index: 1, label: "Nombre del cliente" }, { index: 2, label: "Fecha de pago" }] });
  assert.equal(updates.length, 1);
  assert.deepEqual(Object.keys(updates[0]!), ["variables"]);
  assert.deepEqual(updates[0]!.variables, [
    { index: 1, label: "Nombre del cliente" },
    { index: 2, label: "Fecha de pago" },
  ]);
  // Sin quitar ni añadir variables: eso sería cambiar la plantilla.
  await assert.rejects(svc.update("t1", { variables: [{ index: 1, label: "Solo una" }] }), /ya está en Meta/);
  await assert.rejects(
    svc.update("t1", { variables: [{ index: 1, label: "a" }, { index: 3, label: "b" }] }),
    /ya está en Meta/,
  );
  assert.equal(updates.length, 1);
});

test("un borrador sí se edita", async () => {
  const { svc, updates } = setup(draft());
  await svc.update("t1", { footer: "Pie nuevo" });
  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.footer, "Pie nuevo");
});

test("si Meta la rechaza al recibirla, el borrador queda como estaba", async () => {
  const { svc, updates } = setup(draft(), async () => {
    throw new Error("Meta: el nombre ya existe");
  });
  await assert.rejects(svc.submit("t1"), /el nombre ya existe/);
  assert.equal(updates.length, 0);
});

test("una plantilla que no existe", async () => {
  const { svc } = setup(null);
  await assert.rejects(svc.submit("nada"), /no encontrada/i);
});
