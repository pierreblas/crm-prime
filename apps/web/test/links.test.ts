/**
 * La página de enlaces (/links): a dónde lleva el botón de WhatsApp y cómo se
 * lee el número.
 *
 *   npm run test:links --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { WHATSAPP_HELLO, prettyWhatsapp, whatsappLink } from "../src/features/marketing/links";
import { requestedWhen } from "../src/features/marketing/request-when";
import { isSnowSeason } from "../src/features/marketing/season";
import { isSnowSeason as fromSnow } from "../src/features/marketing/snow";

test("el botón de WhatsApp abre el número de Driony con el saludo ya escrito", () => {
  const url = new URL(whatsappLink(WHATSAPP_HELLO));
  assert.equal(url.origin + url.pathname, "https://wa.me/51986698835");
  assert.equal(url.searchParams.get("text"), "Hola, quiero saber más de Driony.");
  assert.equal(new URL(whatsappLink("¿Precio? & más", "51900000000")).searchParams.get("text"), "¿Precio? & más");
});

test("el número se lee con su código de país y en grupos de tres", () => {
  assert.equal(prettyWhatsapp(), "+51 986 698 835");
  assert.equal(prettyWhatsapp("51 987-654-321"), "+51 987 654 321");
});

test("el gorro del logo sale en la misma temporada que la nieve de la portada", () => {
  assert.equal(fromSnow, isSnowSeason);
  assert.equal(isSnowSeason(new Date(2026, 11, 24)), true);
  assert.equal(isSnowSeason(new Date(2027, 0, 7)), false);
});

// ── El formulario del diagnóstico ──────────────────────────────

test("al enviar se repite el día y la franja que pidió, como se leen", () => {
  assert.equal(requestedWhen("2026-12-29", "morning"), "martes, 29 de diciembre · por la mañana");
  assert.equal(requestedWhen("2027-01-04", undefined), "lunes, 4 de enero");
  assert.equal(requestedWhen(undefined, "afternoon"), "por la tarde");
  assert.equal(requestedWhen("", ""), null);
  assert.equal(requestedWhen("mañana", "noche"), null);
});
