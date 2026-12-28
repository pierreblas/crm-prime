/**
 * Lo que un embudo le avisa a Meta, leído de sus etapas: el resumen que sale
 * en Ajustes, los huecos (una etapa con rol sin su evento) y si las
 * conversiones están encendidas.
 *
 *   npm run test:metafunnel --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ConversionsOverview, StageDto } from "@crm/shared";
import { funnelSentence, metaActivation, metaFunnel, roleChangeNotice, stageMetaLabel, withGap } from "../src/features/pipeline/metaFunnel";

const stage = (name: string, order: number, o: Partial<StageDto> = {}): StageDto => ({
  id: name.toLowerCase(),
  pipelineId: "p1",
  name,
  order,
  isWon: false,
  isLost: false,
  isQualified: false,
  automations: [],
  conversionEvents: [],
  ...o,
});
const PURCHASE = { eventName: "Purchase", withValue: true };
const LEAD = { eventName: "LeadSubmitted", withValue: false };

const ventas = [
  stage("Entrantes", 0),
  stage("Calificado", 2, { isQualified: true, conversionEvents: [LEAD] }),
  stage("Ganado", 4, { isWon: true, conversionEvents: [PURCHASE] }),
  stage("Perdido", 5, { isLost: true }),
];

test("un embudo de ventas recién creado: dice qué avisa y no le falta nada", () => {
  const f = metaFunnel(ventas);
  assert.equal(f.reports, true);
  assert.equal(funnelSentence(f), "Lead interesado al llegar a «Calificado» · Compra al llegar a «Ganado»");
  assert.deepEqual(f.gaps, []);
});

test("si la etapa «Ganada» pasó a ser otra y quedó sin la compra, se ve el hueco", () => {
  const f = metaFunnel([...ventas.slice(0, 2), stage("Ganado", 4, { conversionEvents: [PURCHASE] }), stage("Cerrado", 6, { isWon: true })]);
  assert.equal(f.gaps.length, 1);
  assert.deepEqual(
    { stage: f.gaps[0]!.stageName, role: f.gaps[0]!.roleName, label: f.gaps[0]!.label },
    { stage: "Cerrado", role: "Ganada", label: "Compra" },
  );
  // El botón «Añadir» pone la compra con su valor, sin duplicar si ya estaba.
  const cerrado = stage("Cerrado", 6, { isWon: true });
  assert.deepEqual(withGap(cerrado, f.gaps[0]!), [PURCHASE]);
  assert.deepEqual(withGap({ conversionEvents: [PURCHASE] }, f.gaps[0]!), [PURCHASE]);
});

test("un embudo que no avisa de nada (soporte) no es un error: lo dice y ofrece lo recomendado", () => {
  const f = metaFunnel([stage("Nuevo", 0), stage("Calificado", 1, { isQualified: true }), stage("Ganado", 2, { isWon: true })]);
  assert.equal(f.reports, false);
  assert.equal(funnelSentence(f), "");
  assert.deepEqual(f.gaps.map((g) => `${g.stageName}:${g.label}`), ["Calificado:Lead interesado", "Ganado:Compra"]);
});

test("varios eventos en una etapa, y el orden de las etapas manda", () => {
  const f = metaFunnel([
    stage("Ganado", 4, { isWon: true, conversionEvents: [PURCHASE, { eventName: "OrderCreated", withValue: false }] }),
    stage("Propuesta", 3, { conversionEvents: [{ eventName: "QualifiedLead", withValue: false }] }),
  ]);
  assert.equal(funnelSentence(f), "Lead calificado al llegar a «Propuesta» · Compra y Pedido creado al llegar a «Ganado»");
  assert.equal(stageMetaLabel({ conversionEvents: [PURCHASE, { eventName: "OrderCreated", withValue: false }] }), "Compra + 1");
  assert.equal(stageMetaLabel({ conversionEvents: [LEAD] }), "Lead interesado");
  assert.equal(stageMetaLabel({ conversionEvents: [] }), "No avisa");
  assert.equal(stageMetaLabel({ conversionEvents: [{ eventName: "MiEvento", withValue: false }] }), "MiEvento", "un nombre propio antiguo sale tal cual");
});

test("al cambiar el rol, se le dice a la persona si los eventos se movieron", () => {
  const sin = { name: "Cerrado", conversionEvents: [] };
  const con = { name: "Cerrado", conversionEvents: [PURCHASE] };
  assert.equal(roleChangeNotice(sin, con), "«Cerrado» ahora avisa a Meta: compra. Se movió con el rol.");
  assert.equal(roleChangeNotice(con, sin), "«Cerrado» ya no avisa a Meta de compra: pasó a la etapa que ahora tiene ese rol.");
  assert.equal(roleChangeNotice(con, con), null);
});

const overview = (o: Partial<ConversionsOverview> = {}): ConversionsOverview => ({ channels: [], forms: [], events: [], skipped: 0, ...o });
const number = (enabled: boolean) => ({ id: `c${Math.random()}`, label: null, displayPhoneNumber: "+51 900 000 000", wabaId: "w", enabled, datasetId: enabled ? "1" : null });
const page = (enabled: boolean) => ({ id: "mp1", name: "Mi página", enabled, datasetId: "77", hasToken: true });

test("¿están encendidas? apagadas, a medias o en todos los números", () => {
  assert.equal(metaActivation(undefined).state, "unknown");
  assert.equal(metaActivation(undefined).text, "");
  assert.match(metaActivation(overview()).text, /Aún no hay ningún número de WhatsApp conectado/);
  const off = metaActivation(overview({ channels: [number(false), number(false)] }));
  assert.equal(off.state, "off");
  assert.match(off.text, /no están activadas en ningún número/);
  const partial = metaActivation(overview({ channels: [number(true), number(false)] }));
  assert.equal(partial.state, "partial");
  assert.equal(partial.text, "Activadas en 1 de 2 números de WhatsApp.");
  assert.equal(metaActivation(overview({ channels: [number(true)] })).text, "Activadas en tu número de WhatsApp.");
  assert.equal(metaActivation(overview({ channels: [number(true), number(true)], forms: [page(true)] })).text, "Activadas en tus 2 números de WhatsApp y en 1 página de formularios.");
  const onlyForms = metaActivation(overview({ channels: [number(false)], forms: [page(true)] }));
  assert.equal(onlyForms.state, "partial");
  assert.equal(onlyForms.text, "Activadas solo en 1 página de formularios; en ningún número de WhatsApp.");
  assert.equal(metaActivation(overview({ channels: [number(false)], forms: [page(false)] })).state, "off", "una página apagada no cuenta");
});
