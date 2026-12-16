/**
 * Invitación al diagnóstico gratis del Panel: el enlace al WhatsApp de Driony
 * y el «ocultar por 30 días».
 *
 *   npm run test:diagnosis --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { diagnosisHidden, diagnosisHideUntil, diagnosisLink, diagnosisMessage } from "../src/features/dashboard/diagnosis";

test("el enlace va al WhatsApp de Driony con el mensaje escrito", () => {
  const url = new URL(diagnosisLink("acme"));
  assert.equal(url.origin + url.pathname, "https://wa.me/51986698835");
  assert.equal(url.searchParams.get("text"), "Hola, quiero agendar mi sesión de diagnóstico gratis. Mi empresa en Driony: acme");
});

test("sin empresa conocida, el mensaje va sin ella", () => {
  assert.equal(diagnosisMessage(undefined), "Hola, quiero agendar mi sesión de diagnóstico gratis.");
  assert.equal(diagnosisMessage(null), "Hola, quiero agendar mi sesión de diagnóstico gratis.");
});

test("al cerrarla se oculta 30 días y luego vuelve", () => {
  const now = Date.UTC(2026, 11, 16);
  const until = diagnosisHideUntil(now);
  assert.equal(diagnosisHidden(until, now + 29 * 86_400_000), true);
  assert.equal(diagnosisHidden(until, now + 31 * 86_400_000), false);
  assert.equal(diagnosisHidden(null, now), false);
  assert.equal(diagnosisHidden("basura", now), false);
});
