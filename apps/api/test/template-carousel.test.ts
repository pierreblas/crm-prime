/**
 * Carrusel y formularios de WhatsApp en las plantillas: reglas de Meta, lo que
 * se manda al crearlas y al enviarlas, lo que se lee al importarlas y cómo
 * vuelven las respuestas del formulario. Sin base de datos ni red: dobles.
 *
 *   npm run test:templatecarousel --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  templateFlowToken,
  templateProblem,
  validateWaForm,
  waFormFieldId,
  type TemplateButton,
  type TemplateCard,
  type WaForm,
} from "@crm/shared";
import { MetaTemplateClient } from "../src/modules/campaigns/meta-template.client";
import { TemplateFillService, fillableOf } from "../src/modules/campaigns/template-fill.service";
import { keepForms, parseMetaTemplate, TemplateService } from "../src/modules/campaigns/template.service";
import { buildFlowJson, formAnswersNote, optionId } from "../src/modules/campaigns/wa-form";
import { flowRefusal } from "../src/modules/campaigns/meta-flow.client";
import { buildTemplateComponents } from "../src/modules/whatsapp/providers/meta-whatsapp.provider";
import { readMetaMessage } from "../src/modules/whatsapp/meta-message-content";

const ID = (n: number) => `6f1c2a34-5b6d-4e7f-8a90-12345678900${n}`;
const REF = (n: number) => `storage://${ID(n)}`;
const FILES: Record<string, { mimeType: string; fileName: string }> = {
  [ID(1)]: { mimeType: "image/jpeg", fileName: "zapatilla.jpg" },
  [ID(2)]: { mimeType: "image/png", fileName: "polo.png" },
  [ID(3)]: { mimeType: "video/mp4", fileName: "clip.mp4" },
};
const storage = {
  read: async (id: string) => (FILES[id] ? { buffer: Buffer.from("x"), size: 1, ...FILES[id]! } : null),
  save: async (_b: Buffer, mimeType: string) => ({ id: ID(9), mimeType, size: 1 }),
  remove: async () => undefined,
};

const card = (n: number, o: Partial<TemplateCard> = {}): TemplateCard => ({
  header: { format: "IMAGE", example: REF(n) },
  body: `Modelo ${n}`,
  buttons: [
    { type: "QUICK_REPLY", text: "Lo quiero" },
    { type: "URL", text: "Ver", url: `https://tienda.pe/p/${n}` },
  ],
  ...o,
});
const carousel = (cards: TemplateCard[], o: Record<string, unknown> = {}) => ({
  category: "MARKETING" as const,
  header: null,
  footer: null,
  buttons: [] as TemplateButton[],
  cards,
  ...o,
});
const FORM: WaForm = {
  title: "Reserva tu cita",
  intro: "Te respondemos hoy mismo.",
  fields: [
    { id: "nombre", type: "text", label: "Tu nombre", required: true },
    { id: "correo", type: "email", label: "Correo", required: false },
    { id: "dia", type: "date", label: "¿Qué día te acomoda?", required: true },
    { id: "turno", type: "choice", label: "Turno", required: true, options: ["Mañana", "Tarde"] },
    { id: "temas", type: "choices", label: "¿Qué te interesa?", required: false, options: ["Limpieza", "Ortodoncia", "Blanqueamiento"] },
  ],
  submitLabel: "Enviar",
};
const flowButton = (o: Partial<Extract<TemplateButton, { type: "FLOW" }>> = {}): TemplateButton => ({ type: "FLOW", text: "Reservar", flowId: null, form: FORM, ...o });

// ── Reglas ─────────────────────────────────────────────────────
test("carrusel: solo Marketing, de 2 a 10 tarjetas, sin nada fuera de ellas", () => {
  assert.equal(templateProblem(carousel([card(1), card(2)])), null);
  assert.match(templateProblem(carousel([card(1), card(2)], { category: "UTILITY" }))!, /solo existe en plantillas de Marketing/);
  assert.match(templateProblem(carousel([card(1)]))!, /al menos 2/);
  assert.match(templateProblem(carousel(Array.from({ length: 11 }, (_, i) => card(1 + (i % 2)))))!, /como mucho 10/);
  assert.match(templateProblem(carousel([card(1), card(2)], { footer: "Pie" }))!, /sin encabezado, pie ni botones/);
  assert.match(templateProblem(carousel([card(1), card(2)], { buttons: [{ type: "QUICK_REPLY", text: "Sí" }] }))!, /sin encabezado, pie ni botones/);
});

test("carrusel: todas las tarjetas con lo mismo, sin variables y con botones válidos", () => {
  assert.match(templateProblem(carousel([card(1), card(3, { header: { format: "VIDEO", example: REF(3) } })]))!, /mismo tipo de archivo/);
  assert.match(templateProblem(carousel([card(1), card(2, { body: null })]))!, /texto en todas o en ninguna/);
  assert.match(templateProblem(carousel([card(1), card(2, { buttons: [{ type: "QUICK_REPLY", text: "Lo quiero" }] })]))!, /mismos botones/);
  assert.match(templateProblem(carousel([card(1, { body: "Hola {{1}}" }), card(2)]))!, /no admite variables/);
  const urlVar = (n: number) => card(n, { buttons: [{ type: "QUICK_REPLY", text: "Sí" }, { type: "URL", text: "Ver", url: "https://t.pe/{{1}}" }] });
  assert.match(templateProblem(carousel([urlVar(1), urlVar(2)]))!, /enlace de la tarjeta 1 no admite variables/);
  const code = (n: number) => card(n, { buttons: [{ type: "COPY_CODE", example: "X1" }] });
  assert.match(templateProblem(carousel([code(1), code(2)]))!, /respuesta, de ir a una web o de llamar/);
});

test("carrusel a medio llenar: dice qué falta en qué tarjeta, no que sean distintas", () => {
  assert.equal(templateProblem(carousel([card(1), card(2, { body: "" })])), "Escribe el texto de la tarjeta 2");
  const emptyButton = card(2, { buttons: [{ type: "QUICK_REPLY", text: " " }, { type: "URL", text: "Ver", url: "https://tienda.pe/p/2" }] });
  assert.equal(templateProblem(carousel([card(1), emptyButton])), "Escribe lo que dicen los botones de la tarjeta 2");
  const badUrl = card(1, { buttons: [{ type: "QUICK_REPLY", text: "Sí" }, { type: "URL", text: "Ver", url: "https://" }] });
  assert.match(templateProblem(carousel([badUrl, card(2)]))!, /Revisa el enlace de la tarjeta 1/);
  const phone = (n: number, phoneNumber: string) => card(n, { buttons: [{ type: "PHONE_NUMBER", text: "Llamar", phoneNumber }] });
  assert.equal(templateProblem(carousel([phone(1, "+51 987 654 321"), phone(2, "51987654321")])), null);
  assert.match(templateProblem(carousel([phone(1, "51987654321"), phone(2, "llámanos")]))!, /Revisa el teléfono de la tarjeta 2/);
});

test("autenticación no se crea desde Driony; al editar una existente, sí se acepta", () => {
  const auth = { category: "AUTHENTICATION" as const, header: null, footer: null, buttons: [], cards: null };
  assert.match(templateProblem(auth)!, /texto fijo que pone Meta/);
  assert.equal(templateProblem(auth, { allowAuthentication: true }), null);
});

test("botón de formulario: uno, en Marketing y con el formulario bien armado", () => {
  const normal = (buttons: TemplateButton[], category: "MARKETING" | "UTILITY" = "MARKETING") => ({ category, header: null, footer: null, buttons, cards: null });
  assert.equal(templateProblem(normal([flowButton(), { type: "QUICK_REPLY", text: "Luego" }])), null);
  assert.match(templateProblem(normal([flowButton()], "UTILITY"))!, /solo existe en plantillas de Marketing/);
  assert.match(templateProblem(normal([flowButton(), flowButton()]))!, /Máximo 1 botón de formulario/);
  assert.match(templateProblem(normal([flowButton({ form: null })]))!, /Arma el formulario/);
  // Uno hecho en Meta (sin formulario de Driony) vale con su id.
  assert.equal(templateProblem(normal([flowButton({ form: null, flowId: "123" })])), null);
});

test("formulario: límites de Meta en preguntas y opciones", () => {
  assert.equal(validateWaForm(FORM), null);
  const withField = (f: Partial<WaForm["fields"][number]>) => ({ ...FORM, fields: [{ id: "x", type: "text" as const, label: "Pregunta", required: true, ...f }] });
  assert.match(validateWaForm(withField({ label: "Una pregunta demasiado larga" }))!, /hasta 20 caracteres/);
  assert.equal(validateWaForm(withField({ type: "date", label: "Una pregunta algo larga, de fecha" })), null);
  assert.match(validateWaForm(withField({ type: "choice", options: ["Solo una"] }))!, /al menos 2 opciones/);
  assert.match(validateWaForm(withField({ type: "choices", options: ["A", "a"] }))!, /repite una opción/);
  assert.match(validateWaForm({ ...FORM, fields: [FORM.fields[0]!, { ...FORM.fields[1]!, id: "nombre" }] })!, /repite el nombre interno/);
  assert.equal(waFormFieldId("¿Qué día te acomoda?"), "que_dia_te_acomoda");
  assert.equal(waFormFieldId("Correo", ["correo"]), "correo_2");
  assert.equal(waFormFieldId("1 opción"), "c_1_opcion");
});

// ── Crear en Meta ──────────────────────────────────────────────
const client = new MetaTemplateClient({} as never, {} as never);
const definition = { name: "zapatillas", language: "es", category: "MARKETING" as const, header: null, footer: null, variables: [{ index: 1, label: "Ana" }] };

test("crear un carrusel: solo el texto de arriba y las tarjetas, cada una con su archivo de ejemplo", () => {
  const components = client.buildComponents({ ...definition, body: "Hola {{1}}, mira lo nuevo", buttons: [], cards: [card(1), card(2)] }, undefined, ["h1", "h2"]);
  assert.deepEqual(components.map((c) => c.type), ["BODY", "CAROUSEL"]);
  assert.deepEqual(components[0]!.example, { body_text: [["Ana"]] });
  const first = components[1]!.cards![0]!.components!;
  assert.deepEqual(first, [
    { type: "HEADER", format: "IMAGE", example: { header_handle: ["h1"] } },
    { type: "BODY", text: "Modelo 1" },
    { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Lo quiero" }, { type: "URL", text: "Ver", url: "https://tienda.pe/p/1" }] },
  ]);
  assert.deepEqual(components[1]!.cards![1]!.components![0], { type: "HEADER", format: "IMAGE", example: { header_handle: ["h2"] } });
});

test("crear con botón de formulario: va el id del formulario publicado y su pantalla", () => {
  const components = client.buildComponents({ ...definition, body: "Reserva aquí", buttons: [flowButton({ flowId: "777" })], variables: [] });
  assert.deepEqual(components.at(-1), {
    type: "BUTTONS",
    buttons: [{ type: "FLOW", text: "Reservar", flow_id: "777", flow_action: "navigate", navigate_screen: "FORM" }],
  });
});

test("crear la plantilla publica antes el formulario y guarda su id; sube el archivo de cada tarjeta", async () => {
  const handles: string[] = [];
  const sent: { def?: unknown; cardHandles?: string[] } = {};
  const published: unknown[] = [];
  const created: Record<string, unknown>[] = [];
  const svc = new TemplateService(
    {
      template: {
        findFirst: async () => null,
        create: async (a: { data: Record<string, unknown> }) => (created.push(a.data), { ...a.data, id: "t1", rejectedReason: null, readOnly: false, createdAt: new Date(0), syncedAt: null }),
      },
    } as never,
    { orgId: () => "o1" } as never,
    {
      uploadHeaderExample: async (_b: Buffer, mime: string) => (handles.push(mime), `h-${handles.length}`),
      create: async (def: unknown, _h: unknown, cardHandles: string[]) => ((sent.def = def), (sent.cardHandles = cardHandles), { id: "wa1", status: "PENDING" }),
    } as never,
    storage as never,
    { publish: async (name: string, json: unknown) => (published.push({ name, json }), "flow-9") } as never,
  );
  const dto = await svc.create({
    name: "zapatillas",
    language: "es",
    category: "MARKETING",
    header: null,
    body: "Mira lo nuevo",
    footer: null,
    buttons: [],
    cards: [card(1), card(2)],
    variables: [],
    submitToMeta: true,
  });
  assert.deepEqual(handles, ["image/jpeg", "image/png"]);
  assert.deepEqual(sent.cardHandles, ["h-1", "h-2"]);
  assert.equal(dto.cards?.length, 2);
  assert.equal(published.length, 0);

  const withForm = await svc.create({ name: "reserva", language: "es", category: "MARKETING", header: null, body: "Reserva", footer: null, buttons: [flowButton()], cards: null, variables: [], submitToMeta: true });
  assert.equal(published.length, 1);
  assert.match((published[0] as { name: string }).name, /^reserva_[a-z0-9]+$/);
  assert.deepEqual((withForm.buttons[0] as { flowId: string }).flowId, "flow-9");
  assert.equal((created.at(-1)!.buttons as { flowId: string }[])[0]!.flowId, "flow-9");
});

test("un carrusel sin el archivo de una tarjeta no se manda a Meta", async () => {
  const svc = new TemplateService({ template: { findFirst: async () => null } } as never, { orgId: () => "o1" } as never, {} as never, storage as never);
  await assert.rejects(
    svc.create({ name: "z", language: "es", category: "MARKETING", header: null, body: "Hola", footer: null, buttons: [], cards: [card(1), card(2, { header: { format: "IMAGE" } })], variables: [], submitToMeta: true }),
    /Sube la imagen de la tarjeta 2/,
  );
});

// ── Importar de Meta ───────────────────────────────────────────
const META_CAROUSEL = {
  id: "w1",
  name: "zapatillas",
  language: "es",
  components: [
    { type: "BODY", text: "Hola {{1}}" },
    {
      type: "CAROUSEL",
      cards: [1, 2].map((n) => ({
        components: [
          { type: "HEADER", format: "IMAGE", example: { header_handle: [`https://scontent.whatsapp.net/${n}.jpg`] } },
          { type: "BODY", text: `Modelo ${n}` },
          { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Lo quiero" }, { type: "URL", text: "Ver", url: `https://tienda.pe/p/${n}` }] },
        ],
      })),
    },
  ],
};

test("importar un carrusel de Meta: se puede enviar, con las muestras de cada tarjeta", () => {
  const parsed = parseMetaTemplate(META_CAROUSEL);
  assert.equal(parsed.readOnly, false);
  assert.equal(parsed.cards?.length, 2);
  assert.deepEqual(parsed.cards![1], { header: { format: "IMAGE" }, body: "Modelo 2", buttons: card(2).buttons });
  assert.deepEqual(parsed.cardSamples, ["https://scontent.whatsapp.net/1.jpg", "https://scontent.whatsapp.net/2.jpg"]);
});

test("importar: variables en las tarjetas o botones raros la dejan de solo lectura", () => {
  const withVar = structuredClone(META_CAROUSEL);
  withVar.components[1]!.cards![0]!.components[1] = { type: "BODY", text: "Desde {{1}}" };
  assert.equal(parseMetaTemplate(withVar).readOnly, true);
  const otp = { id: "w2", name: "codigo", language: "es", components: [{ type: "BODY", text: "Tu código" }, { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE" }] }] };
  assert.equal(parseMetaTemplate(otp).readOnly, true);
});

test("importar un botón de formulario hecho en Meta: se envía con su id; si era de Driony conserva el formulario", () => {
  const parsed = parseMetaTemplate({ id: "w3", name: "r", language: "es", components: [{ type: "BODY", text: "Hola" }, { type: "BUTTONS", buttons: [{ type: "FLOW", text: "Abrir", flow_id: 4242 }] }] });
  assert.equal(parsed.readOnly, false);
  assert.deepEqual(parsed.buttons, [{ type: "FLOW", text: "Abrir", flowId: "4242", form: null }]);
  assert.deepEqual(keepForms(parsed.buttons, [flowButton({ flowId: "4242" })]), [{ type: "FLOW", text: "Abrir", flowId: "4242", form: FORM }]);
  assert.deepEqual(keepForms(parsed.buttons, [flowButton({ flowId: "otro" })]), parsed.buttons);
});

// ── Enviar ─────────────────────────────────────────────────────
const uploads: string[] = [];
const wa = { uploadMedia: async (_b: Buffer, mime: string) => (uploads.push(mime), `media-${uploads.length}`) };
const contact = { name: "Ana", phone: "+51900000001" };
const AUTO = { body: [{ index: 1, source: "contact_name" as const }], urlButtons: [] };
const row = (o: Record<string, unknown> = {}) => ({ id: "t1", name: "zapatillas", language: "es", header: null, buttons: [], cards: [card(1), card(2), card(1)], body: "Hola {{1}}", readOnly: false, ...o });

test("enviar un carrusel: el archivo de cada tarjeta, subido una sola vez por número", async () => {
  uploads.length = 0;
  const fills = new TemplateFillService(wa as never, storage as never);
  const spec = await fills.build(fillableOf(row()), AUTO, contact, "pn1");
  assert.deepEqual(uploads, ["image/jpeg", "image/png"]);
  assert.deepEqual(spec.cards!.map((c) => c.media.id), ["media-1", "media-2", "media-1"]);
  await fills.build(fillableOf(row()), AUTO, contact, "pn1");
  assert.equal(uploads.length, 2, "el segundo destinatario reutiliza los archivos ya subidos");
  await fills.build(fillableOf(row()), AUTO, contact, "pn2");
  assert.equal(uploads.length, 4, "otro número sube los suyos");
  assert.equal(fills.preview("Hola {{1}}", spec), "Hola Ana\n\n(Carrusel de 3 tarjetas)");

  const carouselPart = buildTemplateComponents(spec).find((c) => c.type === "carousel") as { cards: { card_index: number; components: unknown[] }[] };
  assert.equal(carouselPart.cards.length, 3);
  assert.deepEqual(carouselPart.cards[1], {
    card_index: 1,
    components: [
      { type: "header", parameters: [{ type: "image", image: { id: "media-2" } }] },
      { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "Lo quiero" }] },
    ],
  });
  assert.deepEqual(buildTemplateComponents(spec)[0], { type: "body", parameters: [{ type: "text", text: "Ana" }] });
});

test("enviar: una tarjeta sin archivo o una plantilla de solo lectura no salen", async () => {
  const fills = new TemplateFillService(wa as never, storage as never);
  await assert.rejects(fills.build(fillableOf(row({ cards: [card(1), card(2, { header: { format: "IMAGE" } })] })), AUTO, contact), /tarjeta 2 del carrusel «zapatillas» no tiene su imagen/);
  await assert.rejects(fills.build(fillableOf(row({ readOnly: true, cards: null })), AUTO, contact), /usa partes que Driony aún no sabe enviar/);
  // Si Meta tiene la muestra, se trae antes de rendirse.
  const asked: string[] = [];
  const recovering = new TemplateFillService(wa as never, storage as never, { recoverCards: async (id: string) => (asked.push(id), [card(1), card(2)]) } as never);
  const spec = await recovering.build(fillableOf(row({ cards: [card(1), card(2, { header: { format: "IMAGE" } })] })), AUTO, contact);
  assert.deepEqual(asked, ["t1"]);
  assert.equal(spec.cards!.length, 2);
});

test("enviar con formulario: el botón lleva el token de la plantilla", async () => {
  const fills = new TemplateFillService(wa as never, storage as never);
  const spec = await fills.build(fillableOf(row({ cards: null, buttons: [{ type: "QUICK_REPLY", text: "Luego" }, flowButton({ flowId: "777" })] })), AUTO, contact);
  assert.equal(spec.flowToken, templateFlowToken("t1"));
  assert.deepEqual(buildTemplateComponents(spec).at(-1), {
    type: "button",
    sub_type: "flow",
    index: "1",
    parameters: [{ type: "action", action: { flow_token: "drt:t1" } }],
  });
});

// ── El formulario ──────────────────────────────────────────────
test("el Flow JSON: una pantalla final con las preguntas y el botón que devuelve las respuestas", () => {
  const json = buildFlowJson(FORM) as { version: string; screens: { id: string; title: string; terminal: boolean; layout: { children: Record<string, unknown>[] } }[] };
  assert.equal(json.version, "7.3");
  assert.equal(json.screens.length, 1);
  const screen = json.screens[0]!;
  assert.deepEqual([screen.id, screen.title, screen.terminal], ["FORM", "Reserva tu cita", true]);
  const kids = screen.layout.children;
  assert.deepEqual(kids.map((k) => k.type), ["TextBody", "TextInput", "TextInput", "DatePicker", "RadioButtonsGroup", "CheckboxGroup", "Footer"]);
  assert.deepEqual(kids[1], { type: "TextInput", name: "nombre", label: "Tu nombre", required: true, "input-type": "text" });
  assert.equal(kids[2]!["input-type"], "email");
  assert.deepEqual(kids[4]!["data-source"], [{ id: "o1_manana", title: "Mañana" }, { id: "o2_tarde", title: "Tarde" }]);
  assert.deepEqual(kids[6], {
    type: "Footer",
    label: "Enviar",
    "on-click-action": {
      name: "complete",
      payload: { nombre: "${form.nombre}", correo: "${form.correo}", dia: "${form.dia}", turno: "${form.turno}", temas: "${form.temas}" },
    },
  });
  assert.equal(optionId(0, "¡Sí!"), "o1_si");
});

test("las respuestas vuelven al chat con su pregunta y el texto de cada opción", () => {
  const response = JSON.stringify({ flow_token: "drt:t1", nombre: "Ana", correo: "", dia: "2026-12-10", turno: "o2_tarde", temas: ["o1_limpieza", "o3_blanqueamiento"] });
  assert.equal(
    formAnswersNote(response, FORM),
    "Formulario enviado:\nTu nombre: Ana\n¿Qué día te acomoda?: 2026-12-10\nTurno: Tarde\n¿Qué te interesa?: Limpieza, Blanqueamiento",
  );
  // Formularios de otros: como antes, con el nombre del campo.
  assert.equal(formAnswersNote(JSON.stringify({ flow_token: "x", screen_0_Nombre_0: "Luis" })), "Formulario enviado:\nNombre: Luis");
  assert.equal(formAnswersNote("roto"), "Formulario enviado.");
});

test("al llegar, se busca el formulario de la plantilla por su token", async () => {
  const lookups: unknown[] = [];
  const svc = new TemplateService(
    { template: { findUnique: async (a: unknown) => (lookups.push(a), { buttons: [flowButton({ flowId: "777" })] }) } } as never,
    {} as never,
    {} as never,
    storage as never,
  );
  const note = await svc.formAnswers(JSON.stringify({ flow_token: "drt:t1", turno: "o1_manana" }));
  assert.equal(note, "Formulario enviado:\nTurno: Mañana");
  assert.deepEqual((lookups[0] as { where: unknown }).where, { id: "t1" });
  assert.equal(await svc.formAnswers(JSON.stringify({ flow_token: "unused" })), null);
  assert.equal(lookups.length, 1);

  const msg = readMetaMessage({ type: "interactive", interactive: { type: "nfm_reply", nfm_reply: { name: "flow", body: "Sent", response_json: '{"flow_token":"drt:t1"}' } } });
  assert.equal(msg.formResponse, '{"flow_token":"drt:t1"}');
  assert.equal(msg.note, "Formulario enviado.");
});

test("si Meta no publica el formulario, se dice el motivo y lo de la verificación", () => {
  assert.equal(
    flowRefusal({ message: "Publishing Flow in invalid state." }, "x"),
    "Meta no publicó el formulario: Publishing Flow in invalid state. Para publicar formularios, Meta pide tener la empresa verificada en el Business Manager y buena calidad de mensajes en el número.",
  );
});
