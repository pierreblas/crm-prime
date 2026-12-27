/**
 * Consola › Pruebas: cómo se lee cada correo de una prueba (salió, falló, le
 * toca, ya no le toca), los filtros de la lista y lo que sale en el CSV.
 *
 *   npm run test:platformtrials --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PlatformTrialRow } from "@crm/shared";
import { filterTrials, trialCsvRows, trialEmailCell, trialUseLabel, untilOrSince } from "../src/features/platform/trialsFormat";

const DAY = 86_400_000;
const now = new Date(2026, 11, 26, 12, 0);
const iso = (days: number) => new Date(now.getTime() + days * DAY).toISOString();

const prueba = (o: Partial<PlatformTrialRow> = {}): PlatformTrialRow => ({
  org: { id: "o1", name: "Acme", slug: "acme" },
  startedAt: iso(-5),
  endsAt: iso(2),
  state: "trial",
  planName: "Gratis",
  channels: 1,
  chats: 40,
  aiChats: 31,
  emails: [],
  next: null,
  ...o,
});
const correo = (o: Partial<PlatformTrialRow["emails"][number]> = {}): PlatformTrialRow["emails"][number] => ({
  kind: "trial_ending",
  at: iso(-0.5),
  to: 1,
  sent: 1,
  failed: 0,
  error: null,
  stage: "used",
  ...o,
});

test("un correo que salió: dice cuándo, a cuántos y qué versión", () => {
  const c = trialEmailCell(prueba({ emails: [correo()] }), "trial_ending", now);
  assert.equal(c.tone, "ok");
  assert.match(c.label, /^Enviado · /);
  assert.equal(c.detail, "a 1 administrador · con sus resultados");
  const dos = trialEmailCell(prueba({ emails: [correo({ to: 2, sent: 2, stage: "no_channel" })] }), "trial_ending", now);
  assert.equal(dos.detail, "a 2 administradores · versión «sin canal»");
});

test("un correo que no salió, o que salió a medias, se ve como fallo con su motivo", () => {
  const nada = trialEmailCell(prueba({ emails: [correo({ sent: 0, failed: 1, error: "SMTP caído" })] }), "trial_ending", now);
  assert.equal(nada.tone, "fail");
  assert.match(nada.label, /^No salió · /);
  assert.equal(nada.detail, "SMTP caído");
  const sinCorreo = trialEmailCell(prueba({ emails: [correo({ to: 0, sent: 0, failed: 0, error: "Este servidor no tiene correo del sistema." })] }), "trial_ending", now);
  assert.equal(sinCorreo.tone, "fail");
  assert.match(sinCorreo.detail, /no tiene correo del sistema/);
  const medias = trialEmailCell(prueba({ emails: [correo({ to: 2, sent: 1, failed: 1, error: "Buzón lleno" })] }), "trial_ending", now);
  assert.equal(medias.tone, "fail");
  assert.match(medias.label, /^Salió a 1 de 2 · /);
});

test("un aviso anterior a este registro no se da por enviado ni por fallido", () => {
  const c = trialEmailCell(prueba({ emails: [correo({ to: null, sent: null, failed: null, stage: null })] }), "trial_ending", now);
  assert.equal(c.tone, "none");
  assert.match(c.label, /^Registrado · /);
  assert.equal(c.detail, "sin detalle de la entrega");
});

test("lo que aún no salió: cuándo toca, o por qué ya no toca", () => {
  const r = prueba({ emails: [correo()], next: { kind: "trial_last_day", at: iso(1) } });
  assert.match(trialEmailCell(r, "trial_last_day", now).label, /^Toca el /);
  assert.equal(trialEmailCell(r, "trial_last_day", now).tone, "wait");
  assert.match(trialEmailCell(r, "trial_ended", now).label, /^Toca el /, "el de después, cuando le llegue su día");
  const ya = prueba({ next: { kind: "trial_ending", at: iso(-0.01) } });
  assert.equal(trialEmailCell(ya, "trial_ending", now).label, "Sale en unos minutos", "ya le toca: sale en la próxima pasada");
  // Le toca el del último día y el de «3 días antes» nunca salió: pasó su momento.
  const tarde = prueba({ next: { kind: "trial_last_day", at: iso(-0.2) } });
  assert.deepEqual(trialEmailCell(tarde, "trial_ending", now), { tone: "none", label: "No se envió", detail: "pasó su momento" });
  assert.deepEqual(trialEmailCell(prueba({ state: "paid" }), "trial_ended", now), { tone: "none", label: "—", detail: "ya tiene un plan" });
  assert.deepEqual(trialEmailCell(prueba({ state: "off" }), "trial_ended", now), { tone: "none", label: "—", detail: "empresa suspendida" });
  assert.equal(trialEmailCell(prueba({ state: "free", endsAt: iso(-20) }), "trial_ended", now).label, "No se envió");
});

test("lo que usó la empresa y cuánto falta, en pocas palabras", () => {
  assert.equal(trialUseLabel(prueba()), "40 chats · 31 con el agente");
  assert.equal(trialUseLabel(prueba({ chats: 1, aiChats: 0 })), "1 chat · ninguno con el agente");
  assert.equal(trialUseLabel(prueba({ chats: 0, aiChats: 0 })), "Canal conectado, sin chats");
  assert.equal(trialUseLabel(prueba({ channels: 0, chats: 0, aiChats: 0 })), "Sin canal conectado");
  assert.equal(untilOrSince(iso(2), now), "en 2 d");
  assert.equal(untilOrSince(iso(-3), now), "hace 3 d");
  assert.equal(untilOrSince(iso(0.25), now), "en 6 h");
  assert.equal(untilOrSince(iso(-0.01), now), "hace 1 h");
});

test("filtros: por estado, por fallo de correo y por nombre o subdominio", () => {
  const rows = [
    prueba(),
    prueba({ org: { id: "o2", name: "Globex", slug: "globex" }, state: "paid", planName: "Inicial" }),
    prueba({ org: { id: "o3", name: "Initech", slug: "ini" }, state: "free", emails: [correo({ sent: 0, failed: 1, error: "x" })] }),
    prueba({ org: { id: "o4", name: "Umbrella", slug: "umb" }, state: "off" }),
  ];
  const ids = (f: Parameters<typeof filterTrials>[1]) => filterTrials(rows, f).map((r) => r.org.id);
  assert.deepEqual(ids({ filter: "all", q: "" }), ["o1", "o2", "o3", "o4"]);
  assert.deepEqual(ids({ filter: "trial", q: "" }), ["o1"]);
  assert.deepEqual(ids({ filter: "paid", q: "" }), ["o2"]);
  assert.deepEqual(ids({ filter: "free", q: "" }), ["o3", "o4"], "las suspendidas tampoco compraron");
  assert.deepEqual(ids({ filter: "failed", q: "" }), ["o3"]);
  assert.deepEqual(ids({ filter: "all", q: " GLOB " }), ["o2"]);
  assert.deepEqual(ids({ filter: "all", q: "ini" }), ["o3"], "también por subdominio");
});

test("CSV: una fila por prueba y una columna por correo", () => {
  const [fila] = trialCsvRows([prueba({ emails: [correo()], next: { kind: "trial_last_day", at: iso(1) } })], now);
  assert.equal(fila!.empresa, "Acme");
  assert.equal(fila!.estado, "En prueba");
  assert.equal(fila!.chats_con_agente, "31");
  assert.match(fila!.correo_3_dias_antes, /^Enviado · .* · a 1 administrador · con sus resultados$/);
  assert.match(fila!.correo_ultimo_dia, /^Toca el /);
  const [pagada] = trialCsvRows([prueba({ state: "paid", planName: "Pro" })], now);
  assert.equal(pagada!.correo_3_dias_despues, "ya tiene un plan", "sin la raya de la tabla");
});
