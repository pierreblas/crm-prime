/**
 * El aviso de Plantillas sobre la API de mensajes de marketing de Meta: cuándo
 * se muestra, cuándo deja de poder posponerse y qué dice.
 *
 *   npm run test:marketingnotice --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { MarketingApiStatus } from "@crm/shared";
import {
  HIDE_DAYS,
  URGENT_DAYS,
  accountName,
  daysUntil,
  deadlineText,
  hideUntil,
  managerUrl,
  marketingNotice,
  noticeTitle,
  readHidden,
} from "../src/features/campaigns/marketingApi";

const DAY = 86_400_000;
const DEADLINE = "2027-10-13";
const at = (iso: string) => new Date(iso);
const status = (...accounts: MarketingApiStatus["accounts"]): MarketingApiStatus => ({ enabled: true, deadline: DEADLINE, accounts });
const acc = (wabaId: string, s: "accepted" | "pending" | "unknown", numbers: string[] = ["Ventas"]) => ({ wabaId, status: s, numbers });

test("solo se avisa a quien le falta aceptar", () => {
  const now = at("2026-12-25T15:00:00Z");
  assert.equal(marketingNotice(undefined, now, null), null, "sin respuesta aún");
  assert.equal(marketingNotice(status(), now, null), null, "sin cuentas");
  assert.equal(marketingNotice(status(acc("W1", "accepted")), now, null), null);
  assert.equal(marketingNotice(status(acc("W1", "unknown")), now, null), null, "si Meta no dijo nada, no se pide nada");
  assert.equal(marketingNotice({ ...status(acc("W1", "pending")), enabled: false }, now, null), null, "con la vía apagada en el servidor");

  const n = marketingNotice(status(acc("W1", "accepted"), acc("W2", "pending"), acc("W3", "unknown")), now, null)!;
  assert.deepEqual(n.pending.map((a) => a.wabaId), ["W2"]);
  assert.equal(n.urgent, false);
  assert.equal(n.late, false);
  assert.equal(n.canHide, true);
});

test("los días que faltan se cuentan hacia arriba y hasta el comienzo de ese día", () => {
  assert.equal(daysUntil(DEADLINE, at("2027-10-12T00:00:00Z")), 1);
  assert.equal(daysUntil(DEADLINE, at("2027-10-12T23:59:00Z")), 1);
  assert.equal(daysUntil(DEADLINE, at("2027-10-13T00:00:00Z")), 0);
  assert.equal(daysUntil(DEADLINE, at("2027-10-13T10:00:00Z")), 0);
  assert.equal(daysUntil(DEADLINE, at("2027-10-14T00:00:01Z")), -1);
  assert.ok(Number.isNaN(daysUntil("pronto", at("2027-01-01T00:00:00Z"))));
  assert.equal(marketingNotice({ ...status(acc("W1", "pending")), deadline: "pronto" }, at("2027-01-01T00:00:00Z"), null), null);
});

test("pospuesto no se muestra, hasta que vence o hasta que la fecha queda cerca", () => {
  const s = status(acc("W1", "pending"));
  const now = at("2027-01-10T12:00:00Z");
  const until = hideUntil(now);
  assert.equal(until - now.getTime(), HIDE_DAYS * DAY);
  assert.equal(marketingNotice(s, new Date(now.getTime() + DAY), until), null);
  assert.notEqual(marketingNotice(s, new Date(until), until), null, "vencido el plazo, vuelve");

  // A 60 días o menos ya no vale haberlo pospuesto, ni se ofrece posponerlo.
  const edge = new Date(Date.parse(`${DEADLINE}T00:00:00Z`) - URGENT_DAYS * DAY);
  const far = new Date(edge.getTime() - DAY);
  assert.equal(marketingNotice(s, far, far.getTime() + 5 * DAY), null);
  const urgent = marketingNotice(s, edge, edge.getTime() + 5 * DAY)!;
  assert.equal(urgent.urgent, true);
  assert.equal(urgent.canHide, false);
  assert.equal(urgent.daysLeft, URGENT_DAYS);
});

test("pasada la fecha, el aviso dice que ya no se están enviando", () => {
  const n = marketingNotice(status(acc("W1", "pending")), at("2027-10-13T08:00:00Z"), null)!;
  assert.equal(n.late, true);
  assert.equal(n.canHide, false);
  assert.equal(noticeTitle(n), "Tus plantillas de marketing no se están enviando");
});

test("el título cuenta los días solo cuando la fecha está cerca", () => {
  assert.equal(noticeTitle({ daysLeft: 291, urgent: false, late: false }), "Falta un paso para tus difusiones de marketing");
  assert.equal(noticeTitle({ daysLeft: 45, urgent: true, late: false }), "Quedan 45 días para aceptar las condiciones nuevas de Meta");
  assert.equal(noticeTitle({ daysLeft: 1, urgent: true, late: false }), "Queda 1 día para aceptar las condiciones nuevas de Meta");
});

test("lo guardado en el navegador solo vale si es una fecha", () => {
  assert.equal(readHidden(null), null);
  assert.equal(readHidden(""), null);
  assert.equal(readHidden("abc"), null);
  assert.equal(readHidden("-5"), null);
  assert.equal(readHidden("1800000000000"), 1800000000000);
});

test("la fecha, el nombre de la cuenta y su enlace", () => {
  assert.equal(deadlineText(DEADLINE), "13 de octubre de 2027");
  assert.equal(deadlineText("pronto"), "pronto");
  assert.equal(accountName(acc("W1", "pending", ["Ventas", "+51 900 000 002"])), "Ventas, +51 900 000 002");
  assert.equal(accountName(acc("W1", "pending", [])), "tu cuenta de WhatsApp");
  assert.equal(managerUrl("123 456"), "https://business.facebook.com/wa/manage/home/?waba_id=123%20456");
});
