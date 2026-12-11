/**
 * «Invitar»: lo que se puede mandar con lo que el cliente escribe en la
 * ventana y cómo se le cuenta el resultado.
 *
 *   npm run test:refinvite --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { inviteDraft, inviteResultLines, inviteShareText } from "../src/features/plans/inviteFormat";

test("inviteDraft: con correos válidos se puede enviar; vacío no hay nada que enviar ni error", () => {
  assert.deepEqual(inviteDraft("Ana@Clinica.test, luis@estudio.test", 20), { emails: ["ana@clinica.test", "luis@estudio.test"], error: null });
  assert.deepEqual(inviteDraft("   ", 20), { emails: [], error: null });
});

test("inviteDraft: lo que no es un correo se dice cuál es, y no se envía nada", () => {
  assert.deepEqual(inviteDraft("ana@clinica.test, luis@, sin-arroba", 20), { emails: [], error: "No parecen correos: luis@, sin-arroba" });
  assert.deepEqual(inviteDraft("luis@", 20), { emails: [], error: "No parece un correo: luis@" });
});

test("inviteDraft: como mucho 10 por envío y nunca más de las que quedan hoy", () => {
  const once = Array.from({ length: 11 }, (_, i) => `a${i}@x.test`).join(", ");
  assert.deepEqual(inviteDraft(once, 20), { emails: [], error: "Como mucho 10 correos por envío: quita 1." });
  assert.deepEqual(inviteDraft("a@x.test, b@x.test, c@x.test", 2), { emails: [], error: "Hoy te quedan 2 invitaciones por correo: quita 1." });
  assert.deepEqual(inviteDraft("a@x.test, b@x.test", 1), { emails: [], error: "Hoy te queda 1 invitación por correo: quita 1." });
  assert.deepEqual(inviteDraft("a@x.test", 0), { emails: [], error: "Hoy ya mandaste todas tus invitaciones por correo. Mañana puedes mandar más; mientras, comparte tu enlace." });
});

test("inviteResultLines: cuenta lo enviado y explica cada dirección que no salió", () => {
  assert.deepEqual(inviteResultLines({ sent: ["ana@clinica.test"], skipped: [], leftToday: 19 }), { ok: "Invitación enviada a ana@clinica.test", notes: [] });
  const r = inviteResultLines({
    sent: ["a@x.test", "b@x.test"],
    skipped: [
      { email: "c@x.test", reason: "already" },
      { email: "d@x.test", reason: "already" },
      { email: "yo@miempresa.test", reason: "team" },
      { email: "e@x.test", reason: "limit" },
      { email: "f@x.test", reason: "failed" },
      { email: "g@x.test", reason: "recent" },
    ],
    leftToday: 0,
  });
  assert.equal(r.ok, "2 invitaciones enviadas");
  assert.deepEqual(r.notes, [
    "Ya las habías invitado: c@x.test, d@x.test",
    "Es de tu equipo: yo@miempresa.test",
    "Hace poco ya le llegó una invitación a Driony: g@x.test. Mejor pásale tu enlace.",
    "Se acabó el cupo de hoy, quedó sin enviar: e@x.test",
    "No se pudo enviar a f@x.test. Revisa la dirección o inténtalo más tarde.",
  ]);
  assert.deepEqual(inviteResultLines({ sent: [], skipped: [{ email: "c@x.test", reason: "already" }], leftToday: 20 }), { ok: null, notes: ["Ya la habías invitado: c@x.test"] });
});

test("inviteShareText: el mensaje de WhatsApp lleva el descuento y el enlace", () => {
  assert.equal(
    inviteShareText("https://driony.com/?ref=K7M2QXA", "USD 5"),
    "Te recomiendo Driony para atender tu WhatsApp con IA. Con este enlace pagas USD 5 menos en tu primer pago: https://driony.com/?ref=K7M2QXA",
  );
});
