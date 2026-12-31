/**
 * Consola › Correos: cómo se nombra cada aviso por correo y cómo se lee su
 * resultado (enviado, a medias, no salió, sin detalle).
 *
 *   npm run test:platformemails --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PLATFORM_EMAIL_GROUPS, PLATFORM_EMAIL_GROUP_KEYS, PLATFORM_EMAIL_STATUS_FILTERS, type PlatformEmailRow } from "@crm/shared";
import { EMAIL_GROUP_LABEL, EMAIL_KIND_LABEL, EMAIL_STATUS_LABEL, emailCsvRows, emailKindLabel, emailOutcome, emailsKpiSub } from "../src/features/platform/emailsFormat";

const fila = (o: Partial<PlatformEmailRow> = {}): PlatformEmailRow => ({
  id: "ev1",
  at: "2026-12-30T15:04:00.000Z",
  org: { id: "o1", name: "Ferretería Lima", slug: "ferreteria-lima" },
  kind: "trial_ending",
  to: 1,
  sent: 1,
  failed: 0,
  error: null,
  stage: null,
  ...o,
});

test("cada aviso que el cobro manda tiene su nombre; uno desconocido se enseña igual", () => {
  const todos = Object.values(PLATFORM_EMAIL_GROUPS).flat();
  for (const k of todos) assert.ok(EMAIL_KIND_LABEL[k], `falta el nombre de «${k}»`);
  assert.deepEqual(Object.keys(EMAIL_KIND_LABEL).sort(), [...todos].sort(), "y no sobra ninguno");
  assert.equal(emailKindLabel("paid"), "Pago recibido");
  assert.equal(emailKindLabel("uno_nuevo"), "Aviso «uno_nuevo»");
  assert.equal(emailKindLabel(""), "Aviso sin nombre");
  for (const g of PLATFORM_EMAIL_GROUP_KEYS) assert.ok(EMAIL_GROUP_LABEL[g]);
  for (const s of PLATFORM_EMAIL_STATUS_FILTERS) assert.ok(EMAIL_STATUS_LABEL[s]);
});

test("el resultado de un aviso: enviado, a medias, no salió y sin detalle", () => {
  assert.deepEqual(emailOutcome(fila()), { tone: "ok", label: "Enviado", detail: "a 1 administrador" });
  assert.deepEqual(emailOutcome(fila({ to: 3, sent: 3, stage: "no_channel" })), { tone: "ok", label: "Enviado", detail: "a 3 administradores · versión «sin canal»" });
  assert.deepEqual(emailOutcome(fila({ to: 3, sent: 2, failed: 1, error: "550 buzón lleno" })), { tone: "fail", label: "Salió a 2 de 3", detail: "550 buzón lleno" });
  assert.deepEqual(emailOutcome(fila({ to: 2, sent: 0, failed: 2, error: "Connection timeout" })), { tone: "fail", label: "No salió", detail: "Connection timeout" });
  assert.deepEqual(emailOutcome(fila({ to: 0, sent: 0, failed: 0, error: "La empresa no tiene administradores activos." })).detail, "La empresa no tiene administradores activos.");
  assert.deepEqual(emailOutcome(fila({ to: 1, sent: 0, failed: 1, error: null })), { tone: "fail", label: "No salió", detail: "sin motivo apuntado" });
  // Avisos de antes de que se guardara el resultado: no se dice que salieron ni que fallaron.
  assert.deepEqual(emailOutcome(fila({ to: null, sent: null, failed: null })), { tone: "none", label: "Registrado", detail: "sin detalle de la entrega" });
});

test("la cifra del Resumen dice cuántos salieron bien y en qué periodo", () => {
  const t = (o: Partial<{ all: number; sent: number; failed: number }>) => ({ all: 0, sent: 0, failed: 0, unknown: 0, byGroup: { trial: 0, billing: 0, referral: 0 }, ...o });
  assert.equal(emailsKpiSub(t({}), 7), "ningún aviso en 7 días");
  assert.equal(emailsKpiSub(t({ all: 1, sent: 1 }), 7), "1 enviado bien en 7 días");
  assert.equal(emailsKpiSub(t({ all: 1500, sent: 1234, failed: 3 }), 30), "1234 enviados bien en 30 días");
  assert.equal(emailsKpiSub(t({ all: 2, sent: 0, failed: 2 }), 7), "0 enviados bien en 7 días");
});

test("el CSV: una fila por aviso, con el nombre del aviso y el resultado en palabras", () => {
  const rows = emailCsvRows([fila({ kind: "charge_failed", to: 2, sent: 0, failed: 2, error: "SMTP caído" }), fila({ to: null, sent: null, failed: null })]);
  assert.deepEqual(rows[0], {
    fecha: "2026-12-30T15:04:00.000Z",
    empresa: "Ferretería Lima",
    subdominio: "ferreteria-lima",
    aviso: "No se pudo cobrar",
    destinatarios: "2",
    enviados: "0",
    fallidos: "2",
    resultado: "No salió",
    detalle: "SMTP caído",
  });
  assert.deepEqual([rows[1]!.destinatarios, rows[1]!.enviados, rows[1]!.resultado], ["", "", "Registrado"]);
});
