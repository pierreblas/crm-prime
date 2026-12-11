/**
 * El correo de «Invitar»: lo que recibe alguien a quien una empresa le
 * recomienda Driony. Sin base ni servidor de correo.
 *
 *   npm run test:referrals --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";

process.env.SAAS_BASE_DOMAIN = "driony.test";

const datos = { orgName: "Ferretería Lima", url: "https://driony.test/?ref=K7M2QXA", welcome: "USD 5" };
const correo = async (locale: "es" | "en", d: Partial<typeof datos> = {}) => {
  const { referralInviteEmail } = await import("../src/modules/referrals/referral-invite-email");
  return referralInviteEmail(locale, { ...datos, ...d });
};

test("la invitación dice quién recomienda, lleva su enlace y el descuento de bienvenida", async () => {
  const m = await correo("es");
  assert.equal(m.subject, "Ferretería Lima te recomienda Driony");
  assert.match(m.text, /https:\/\/driony\.test\/\?ref=K7M2QXA/);
  assert.match(m.text, /pagas USD 5 menos en tu primer pago/);
  assert.match(m.html, /href="https:\/\/driony\.test\/\?ref=K7M2QXA"/);
  assert.doesNotMatch(`${m.subject} ${m.text}`, /undefined|null/);
});

test("la invitación dice de qué empresa viene y que no se va a insistir, sin dar por bueno un correo que nadie verificó", async () => {
  const m = await correo("es");
  assert.match(m.text, /porque alguien de Ferretería Lima escribió tu dirección/);
  assert.match(m.text, /una sola vez/);
  // El correo de quien invita no sale: el de un usuario añadido a mano no está confirmado.
  assert.equal((m.text + m.html).match(/[^\s"<>]+@[^\s"<>]+/g), null, "ninguna dirección de correo en el mensaje");
});

test("en inglés, para quien tiene el panel en inglés", async () => {
  const m = await correo("en");
  assert.equal(m.subject, "Ferretería Lima recommends Driony");
  assert.match(m.text, /USD 5 off your first payment/);
  assert.match(m.text, /because someone at Ferretería Lima entered your address/);
  assert.match(m.html, /<html lang="en"/);
});

test("el nombre de la empresa va en una línea, recortado y sin HTML", async () => {
  const m = await correo("es", { orgName: `  <b>Acme</b>\r\nBcc: otro@x.test  ${"muy largo ".repeat(20)}` });
  assert.doesNotMatch(m.subject, /[\r\n]/, "sin saltos de línea en el asunto");
  assert.ok(m.subject.length <= 80 + " te recomienda Driony".length, "el nombre se recorta a 80");
  assert.match(m.subject, /^<b>Acme<\/b> Bcc: otro@x\.test muy largo/);
  assert.doesNotMatch(m.html, /<b>Acme<\/b>/, "en el HTML va escapado");
  assert.match(m.html, /&lt;b&gt;Acme&lt;\/b&gt;/);
});
