/**
 * Plantillas de WhatsApp: en qué punto está cada una, qué le falta antes de
 * mandarla a Meta y cómo se ve el formato de WhatsApp en la vista previa.
 *
 * Hasta el 2026-12-09 un borrador se mostraba como «En revisión» (se guarda
 * con el mismo estado que las que Meta revisa) y el botón de crear se quedaba
 * gris sin decir por qué.
 *
 *   npm run test:templateformat --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { TemplateButton } from "@crm/shared";
import {
  buttonProblem,
  copyName,
  extractVars,
  fillSample,
  matchesSearch,
  nextVar,
  readiness,
  stageLabel,
  templateIssue,
  templateKind,
  templateStage,
  waPieces,
  type DraftParts,
} from "../src/features/campaigns/templateFormat";

test("un borrador es borrador aunque se guarde como pendiente; el resto sigue a Meta", () => {
  assert.equal(templateStage({ status: "PENDING", waTemplateId: null }), "draft");
  assert.equal(stageLabel({ status: "PENDING", waTemplateId: null }), "Borrador");
  assert.equal(templateStage({ status: "PENDING", waTemplateId: "w1" }), "review");
  assert.equal(stageLabel({ status: "PENDING", waTemplateId: "w1" }), "En revisión");
  assert.equal(templateStage({ status: "IN_APPEAL", waTemplateId: "w1" }), "review");
  assert.equal(templateStage({ status: "APPROVED", waTemplateId: "w1" }), "approved");
  assert.equal(templateStage({ status: "REJECTED", waTemplateId: "w1" }), "rejected");
  assert.equal(templateStage({ status: "PAUSED", waTemplateId: "w1" }), "paused");
  assert.equal(templateStage({ status: "DISABLED", waTemplateId: "w1" }), "off");
  assert.equal(stageLabel({ status: "PENDING_DELETION", waTemplateId: "w1" }), "Eliminándose");
});

test("qué es: carrusel, con formulario o mensaje", () => {
  assert.equal(templateKind({ cards: [{ header: { format: "IMAGE" }, body: null, buttons: [] }], buttons: [] }), "carousel");
  assert.equal(templateKind({ cards: null, buttons: [{ type: "FLOW", text: "Abrir", flowId: null, form: null }] }), "form");
  assert.equal(templateKind({ cards: null, buttons: [{ type: "QUICK_REPLY", text: "Sí" }] }), "normal");
});

test("lo que falta a una guardada, dicho corto para la lista", () => {
  assert.equal(templateIssue({ header: { format: "IMAGE" }, cards: null, readOnly: false }), "Falta la imagen del encabezado");
  assert.equal(templateIssue({ header: { format: "DOCUMENT" }, cards: null, readOnly: false }), "Falta el documento del encabezado");
  assert.equal(templateIssue({ header: { format: "IMAGE", example: "storage://x" }, cards: null, readOnly: false }), null);
  assert.equal(templateIssue({ header: null, cards: [{ header: { format: "VIDEO" }, body: null, buttons: [] }], readOnly: false }), "Faltan archivos de las tarjetas");
  assert.equal(templateIssue({ header: null, cards: null, readOnly: true }), "Solo se envía desde Meta");
});

test("buscar: por nombre (con o sin guiones bajos) y por el texto, sin tildes", () => {
  const t = { name: "recordatorio_pago", body: "Tu cuota vence el {{1}}. Gracias por tu atención" };
  assert.ok(matchesSearch(t, "recordatorio pago"));
  assert.ok(matchesSearch(t, "recordatorio_pago"));
  assert.ok(matchesSearch(t, "ATENCION"));
  assert.ok(matchesSearch(t, "  "));
  assert.ok(!matchesSearch(t, "promo"));
});

test("variables: las que hay, la siguiente libre y los ejemplos en su sitio", () => {
  assert.deepEqual(extractVars("Hola {{2}}, {{1}} y {{ 2 }}"), [1, 2]);
  assert.equal(nextVar("Hola"), 1);
  assert.equal(nextVar("Hola {{1}} {{3}}"), 4);
  assert.equal(fillSample("Hola {{1}}, vence el {{2}}", { 1: "Ana", 2: " " }), "Hola Ana, vence el {{2}}");
});

test("la copia lleva un nombre libre", () => {
  assert.equal(copyName("promo", ["promo"]), "promo_2");
  assert.equal(copyName("promo", ["promo", "promo_2"]), "promo_3");
  assert.equal(copyName("promo_2", ["promo", "promo_2"]), "promo_3");
});

test("formato de WhatsApp: negrita, cursiva, tachado, código y variables, también anidadas", () => {
  assert.deepEqual(waPieces("Hola *{{1}}*, mira _esto_ ~ya no~ y ```código```"), [
    { kind: "text", text: "Hola " },
    { kind: "b", children: [{ kind: "var", text: "{{1}}" }] },
    { kind: "text", text: ", mira " },
    { kind: "i", children: [{ kind: "text", text: "esto" }] },
    { kind: "text", text: " " },
    { kind: "s", children: [{ kind: "text", text: "ya no" }] },
    { kind: "text", text: " y " },
    { kind: "code", text: "código" },
  ]);
  // Un asterisco suelto, o uno que cruza de línea, se queda como texto.
  assert.deepEqual(waPieces("2 * 3 = 6\n*hola\nmundo*"), [{ kind: "text", text: "2 * 3 = 6\n*hola\nmundo*" }]);
});

const draft = (o: Partial<DraftParts> = {}): DraftParts => ({
  name: "recordatorio_pago",
  category: "UTILITY",
  header: null,
  body: "Hola {{1}}, tu cuota vence el {{2}}.",
  footer: "",
  buttons: [],
  cards: null,
  examples: { 1: "Luis", 2: "15 de diciembre" },
  ...o,
});
const pending = (d: DraftParts, editing = false) => readiness(d, { editing }).filter((c) => !c.ok).map((c) => c.text);

test("lista para Meta: todo bien, nada pendiente", () => {
  assert.deepEqual(pending(draft()), []);
});

test("dice qué falta en vez de dejar el botón gris", () => {
  assert.deepEqual(pending(draft({ name: "" })), ["Ponle un nombre"]);
  assert.deepEqual(pending(draft({ body: " ", examples: {} })), ["Escribe el texto del mensaje"]);
  assert.deepEqual(pending(draft({ examples: { 1: "Luis" } })), ["Falta el ejemplo de {{2}}"]);
  assert.deepEqual(pending(draft({ body: "Hola {{1}} y {{3}}", examples: { 1: "a", 3: "b" } })), ["Las variables van seguidas desde {{1}}"]);
  assert.deepEqual(pending(draft({ header: { format: "IMAGE" } })), ["Sube la imagen del encabezado"]);
  assert.deepEqual(pending(draft({ header: { format: "TEXT", text: " " } })), ["Escribe el texto del encabezado"]);
  assert.deepEqual(pending(draft({ buttons: [{ type: "URL", text: "Ver", url: "https://" }] })), ["Botón 1: revisa el enlace (empieza por https://)"]);
  assert.match(pending(draft({ buttons: [{ type: "FLOW", text: "Abrir", flowId: null, form: null }] }))[0]!, /formulario/);
});

test("al editar un borrador el nombre ya no se pide (no se puede cambiar)", () => {
  assert.deepEqual(pending(draft({ name: "" }), true), []);
});

test("botones: lo que le falta a cada uno", () => {
  const cases: [TemplateButton, string | null][] = [
    [{ type: "QUICK_REPLY", text: "" }, "escribe lo que dice"],
    [{ type: "QUICK_REPLY", text: "Sí" }, null],
    [{ type: "URL", text: "Ver", url: "https://tienda.pe/p" }, null],
    [{ type: "PHONE_NUMBER", text: "Llamar", phoneNumber: "51" }, "escribe el teléfono con el código de país"],
    [{ type: "COPY_CODE", example: "" }, "escribe el código de ejemplo"],
  ];
  for (const [b, expected] of cases) assert.equal(buttonProblem(b), expected, JSON.stringify(b));
});
