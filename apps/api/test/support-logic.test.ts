/**
 * Chat de soporte de la app (2026-12-16): límites por persona, cifras de la
 * consola y lo que llega al cliente desde la Bandeja de soporte.
 *
 *   npm run test:support --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  firstReplyGaps,
  isDialable,
  isSupportId,
  medianSeconds,
  normalizePhone,
  phoneLabel,
  sendSupportMessageSchema,
  SUPPORT_LIMITS,
  SUPPORT_TEXT_MAX,
  supportId,
  supportRateProblem,
  supportSettingsSchema,
} from "@crm/shared";
import {
  feedbackReplyText,
  opinionStats,
  supportContactInfo,
  supportContactName,
  supportReplyText,
} from "../src/modules/support/support.logic";

test("el identificador del contacto de soporte no se confunde con un teléfono ni con otras redes", () => {
  const id = supportId("cmabc123xyz");
  assert.equal(id, "SOP.cmabc123xyz");
  assert.ok(isSupportId(id));
  assert.equal(normalizePhone(id), id, "no se convierte en +…");
  assert.equal(isDialable(id), false, "no se le puede llamar");
  assert.equal(phoneLabel(id), "Chat de soporte");
  for (const other of ["+51986698835", "FB.1234567", "IG.1234567", "TIK.abc_123", "PE.ab12CD"]) {
    assert.equal(isSupportId(other), false, other);
  }
});

test("límite por persona: por minuto y por día", () => {
  assert.equal(supportRateProblem({ lastMinute: 0, lastDay: 0 }), null);
  assert.equal(supportRateProblem({ lastMinute: SUPPORT_LIMITS.perMinute - 1, lastDay: 10 }), null);
  assert.match(supportRateProblem({ lastMinute: SUPPORT_LIMITS.perMinute, lastDay: 10 })!, /espera un minuto/);
  assert.match(supportRateProblem({ lastMinute: 0, lastDay: SUPPORT_LIMITS.perDay })!, /máximo de mensajes de hoy/);
});

test("el mensaje del cliente: sin vacíos ni textos enormes", () => {
  assert.equal(sendSupportMessageSchema.safeParse({ text: "   " }).success, false);
  assert.equal(sendSupportMessageSchema.safeParse({ text: "x".repeat(SUPPORT_TEXT_MAX + 1) }).success, false);
  const ok = sendSupportMessageSchema.parse({ text: "  No me llegan los mensajes  " });
  assert.equal(ok.text, "No me llegan los mensajes");
});

test("la cuenta que atiende se elige por subdominio", () => {
  assert.deepEqual(supportSettingsSchema.parse({ orgSlug: " DrionyCRM " }), { orgSlug: "drionycrm" });
  assert.deepEqual(supportSettingsSchema.parse({ orgSlug: null }), { orgSlug: null });
  assert.equal(supportSettingsSchema.safeParse({ orgSlug: "https://drionycrm.driony.com" }).success, false);
});

test("primera respuesta: cuenta desde el primer mensaje sin responder de cada tanda", () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 16, 10, min));
  const gaps = firstReplyGaps([
    { direction: "in", at: at(0) },
    { direction: "in", at: at(2) },
    { direction: "out", at: at(5) },
    { direction: "out", at: at(6) },
    { direction: "in", at: at(30) },
    { direction: "out", at: at(31) },
    { direction: "in", at: at(50) },
  ]);
  assert.deepEqual(gaps, [300, 60], "la última tanda sigue sin respuesta: no cuenta");
  assert.equal(medianSeconds(gaps), 180);
  assert.equal(medianSeconds([]), null);
  assert.equal(medianSeconds([10, 20, 900]), 20);
});

test("el contacto en la Bandeja dice quién es y de qué empresa", () => {
  assert.equal(supportContactName({ name: "Ana Pérez", email: "ana@acme.com" }, { name: "Acme" }), "Ana Pérez · Acme");
  assert.equal(supportContactName({ name: "  ", email: "ana@acme.com" }, { name: "Acme" }), "ana@acme.com · Acme");
  const info = supportContactInfo({ name: "Ana", email: "ana@acme.com", role: "AGENT" }, { name: "Acme", slug: "acme", plan: "pro" });
  assert.equal(info.soporte_subdominio, "acme");
  assert.equal(info.soporte_rol, "Vendedor");
});

test("lo que llega al cliente: texto, botones aplanados; adjuntos y plantillas no", () => {
  assert.equal(supportReplyText({ type: "TEXT", content: "Hola, ya lo revisé", interactive: null }), "Hola, ya lo revisé");
  assert.equal(
    supportReplyText({ type: "TEXT", content: "¿Te sirvió?", interactive: { buttons: [{ title: "Sí" }, { title: "No" }] } }),
    "¿Te sirvió?\n1) Sí\n2) No",
  );
  assert.throws(() => supportReplyText({ type: "IMAGE", content: null, interactive: null }), /solo admite texto/);
  assert.throws(() => supportReplyText({ type: "TEMPLATE", content: "x", interactive: null }), /plantillas/);
  assert.throws(() => supportReplyText({ type: "TEXT", content: "  ", interactive: null }), /vacío/);
});

test("responder una opinión la cita para que se entienda", () => {
  const t = feedbackReplyText({ rating: 2, message: "La bandeja va lenta" }, "Gracias, ya lo mejoramos");
  assert.equal(t, "Sobre tu opinión ★★☆☆☆ «La bandeja va lenta»\n\nGracias, ya lo mejoramos");
  const long = feedbackReplyText({ rating: null, message: "a".repeat(300) }, "Ok");
  assert.ok(long.split("\n")[0]!.length < 190);
});

test("resumen de estrellas: promedio con un decimal y reparto", () => {
  assert.deepEqual(opinionStats([5, 4, 4, 1, 9, 0]), { count: 4, avg: 3.5, stars: [1, 0, 0, 2, 1] });
  assert.deepEqual(opinionStats([]), { count: 0, avg: null, stars: [0, 0, 0, 0, 0] });
});
