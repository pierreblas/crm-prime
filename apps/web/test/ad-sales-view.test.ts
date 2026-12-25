/**
 * Ventas por anuncio en el Panel: ordenar por cualquier variable, elegir
 * columnas y las tres respuestas de arriba (el que más vende, el que mejor
 * convierte y el que trae chats sin ventas).
 *
 *   npm run test:adsalesview --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { AdSalesRow } from "@crm/shared";
import { AD_COLUMNS, DEFAULT_VIEW, barShare, highlights, isDefaultView, naturalDir, readView, sortAds, sortBy, toggleCol, toggleSort } from "../src/features/dashboard/ad-sales-view";

const ad = (key: string, o: Partial<AdSalesRow> = {}): AdSalesRow => ({
  key,
  label: key,
  sourceUrl: null,
  imageUrl: null,
  sourceType: "ad",
  channels: ["whatsapp"],
  chats: 0,
  qualified: 0,
  won: 0,
  wonValue: 0,
  open: 0,
  openValue: 0,
  lost: 0,
  avgTicket: null,
  daysToWin: null,
  sentToMeta: 0,
  lastAt: "2026-12-01T00:00:00.000Z",
  ...o,
});
const keys = (xs: AdSalesRow[]) => xs.map((a) => a.key).join(" ");

const CURSO = ad("curso", { chats: 40, qualified: 12, won: 6, wonValue: 4200, avgTicket: 700, daysToWin: 4, openValue: 900, open: 5, lost: 10 });
const TALLER = ad("taller", { chats: 10, qualified: 6, won: 4, wonValue: 1200, avgTicket: 300, daysToWin: 1.5, openValue: 0, open: 0, lost: 2 });
const SORTEO = ad("sorteo", { chats: 60, qualified: 2, won: 0, wonValue: 0, openValue: 150, open: 3, lost: 30 });
const NUEVO = ad("nuevo", { chats: 2, qualified: 1, won: 1, wonValue: 90, avgTicket: 90, daysToWin: 9 });
const ADS = [SORTEO, NUEVO, TALLER, CURSO];

test("se ordena por la variable elegida, en las dos direcciones", () => {
  assert.equal(keys(sortAds(ADS, "wonValue", "desc")), "curso taller nuevo sorteo");
  assert.equal(keys(sortAds(ADS, "chats", "desc")), "sorteo curso taller nuevo");
  assert.equal(keys(sortAds(ADS, "chats", "asc")), "nuevo taller curso sorteo");
  assert.equal(keys(sortAds(ADS, "rate", "desc")), "nuevo taller curso sorteo", "1 de 2, 4 de 10, 6 de 40, 0 de 60");
  assert.equal(keys(sortAds(ADS, "lost", "asc")), "nuevo taller curso sorteo");
  assert.equal(ADS[0]!.key, "sorteo", "no toca la lista original");
});

test("el anuncio sin dato va al final en cualquier dirección", () => {
  assert.equal(keys(sortAds(ADS, "daysToWin", "asc")), "taller curso nuevo sorteo", "el que no vendió no tiene días");
  assert.equal(keys(sortAds(ADS, "daysToWin", "desc")), "nuevo curso taller sorteo");
  assert.equal(keys(sortAds(ADS, "avgTicket", "desc")), "curso taller nuevo sorteo");
  assert.equal(keys(sortAds(ADS, "avgTicket", "asc")), "nuevo taller curso sorteo");
});

test("los empates se deshacen por ventas, vendido y chats", () => {
  const a = ad("a", { chats: 5, won: 1, wonValue: 10 });
  const b = ad("b", { chats: 5, won: 2, wonValue: 10 });
  const c = ad("c", { chats: 5, won: 2, wonValue: 50 });
  assert.equal(keys(sortAds([a, b, c], "chats", "desc")), "c b a");
  assert.equal(keys(sortAds([a, b, c], "chats", "asc")), "c b a", "el empate no depende de la dirección");
});

test("pulsar una cabecera: otra columna toma su dirección natural, la misma se invierte", () => {
  assert.equal(naturalDir("wonValue"), "desc");
  assert.equal(naturalDir("lost"), "asc", "en perdidos, menos es mejor");
  assert.equal(naturalDir("daysToWin"), "asc");
  const v1 = toggleSort(DEFAULT_VIEW, "lost");
  assert.deepEqual({ sort: v1.sort, dir: v1.dir }, { sort: "lost", dir: "asc" });
  const v2 = toggleSort(v1, "lost");
  assert.equal(v2.dir, "desc");
  assert.equal(toggleSort(v2, "chats").dir, "desc");
});

test("elegir columnas: en su orden de siempre y nunca cero", () => {
  const v = toggleCol({ ...DEFAULT_VIEW, cols: ["chats", "won"] }, "daysToWin");
  assert.deepEqual(v.cols, ["chats", "won", "daysToWin"]);
  assert.deepEqual(toggleCol(v, "qualified").cols, ["chats", "qualified", "won", "daysToWin"], "entra en su sitio, no al final");
  const one = { ...DEFAULT_VIEW, sort: "chats" as const, cols: ["chats" as const] };
  assert.equal(toggleCol(one, "chats"), one, "la última no se puede quitar");
});

test("no se ordena por una columna que no se ve", () => {
  const byLost = sortBy(DEFAULT_VIEW, "lost");
  assert.deepEqual({ sort: byLost.sort, dir: byLost.dir, shown: byLost.cols.includes("lost") }, { sort: "lost", dir: "asc", shown: true }, "al elegirla se muestra");
  assert.equal(sortBy(byLost, "lost"), byLost, "elegir la misma no cambia nada");
  const hidden = toggleCol(byLost, "lost");
  assert.deepEqual({ sort: hidden.sort, dir: hidden.dir }, { sort: "wonValue", dir: "desc" }, "al ocultarla, el orden vuelve a «Vendido»");
  const noMoney = toggleCol({ sort: "wonValue", dir: "desc", cols: ["chats", "wonValue"] }, "wonValue");
  assert.equal(noMoney.sort, "chats", "o a la primera que quede");
  assert.equal(isDefaultView(DEFAULT_VIEW), true);
  assert.equal(isDefaultView(byLost), false);
});

test("lo guardado en el navegador se sanea", () => {
  assert.deepEqual(readView(null), DEFAULT_VIEW);
  assert.deepEqual(readView("no es json"), DEFAULT_VIEW);
  assert.deepEqual(readView('"hola"'), DEFAULT_VIEW);
  assert.deepEqual(readView(JSON.stringify({ sort: "columnaVieja", dir: "arriba", cols: ["x", "won", "chats"] })), {
    sort: "wonValue",
    dir: "desc",
    cols: ["chats", "won"],
  });
  assert.deepEqual(readView(JSON.stringify({ sort: "lost", cols: [] })), { sort: "lost", dir: "asc", cols: DEFAULT_VIEW.cols });
  assert.equal(AD_COLUMNS.length, 10);
});

test("las tres respuestas: el que más vende, el que mejor convierte y el que no vende", () => {
  const h = highlights(ADS);
  assert.equal(h.top?.key, "curso", "más vendido");
  assert.equal(h.best?.key, "taller", "4 de 10; «nuevo» (1 de 2) no tiene chats suficientes");
  assert.equal(h.leak?.key, "sorteo", "60 chats y ninguna venta");
});

test("sin valores puestos, el que más vende es el de más ventas; con un solo anuncio no se compara", () => {
  const a = ad("a", { chats: 9, won: 2 });
  const b = ad("b", { chats: 9, won: 5 });
  assert.equal(highlights([a, b]).top?.key, "b");
  assert.deepEqual(highlights([CURSO]), { top: null, best: null, leak: null });
  const quiet = highlights([ad("x", { chats: 4 }), ad("y", { chats: 1 })]);
  assert.deepEqual(quiet, { top: null, best: null, leak: null }, "sin ventas y con pocos chats no se señala a nadie");
});

test("la barra: la parte de cada fila frente al mayor", () => {
  assert.equal(barShare(50, 200), 0.25);
  assert.equal(barShare(null, 200), 0);
  assert.equal(barShare(0, 200), 0);
  assert.equal(barShare(10, 0), 0);
  assert.equal(barShare(300, 200), 1);
});
