/**
 * Ventas por anuncio: atribución al último anuncio, cada cliente una vez, solo
 * oportunidades posteriores al clic, potenciales por etapa actual o por haber
 * pasado por una «potencial», valor en la moneda principal, lo avisado a Meta y
 * la comparación con los que no vinieron de un anuncio, y lo que dice cada
 * anuncio además de vender: quién sigue en curso, cuánto queda por cerrar,
 * quién se perdió, la venta media y los días hasta la venta. Sin base de datos.
 *
 *   npm run test:adsales --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { AdReferral } from "@crm/shared";
import { adKey, aggregateAdSales, dealAfter, median, safeUrl, type AdClick, type SalesDeal } from "../src/modules/dashboard/ad-sales";

const T0 = Date.UTC(2026, 10, 1, 12);
const at = (h: number) => new Date(T0 + h * 3600_000);

const ad = (id: string | null, headline: string | null, extra: Partial<AdReferral> = {}): AdReferral => ({
  sourceUrl: id ? `https://fb.me/${id}` : null,
  sourceId: id,
  sourceType: "ad",
  headline,
  body: null,
  mediaType: "image",
  imageUrl: null,
  videoUrl: null,
  thumbnailUrl: id ? `https://scontent.example/${id}.jpg` : null,
  ctwaClid: id ? `clid-${id}` : null,
  welcomeMessage: null,
  ref: null,
  ...extra,
});
const click = (contactId: string, h: number, referral: AdReferral, channel = "whatsapp"): AdClick => ({ contactId, at: at(h), referral, channel });
const deal = (id: string, contactId: string, o: Partial<SalesDeal> = {}): SalesDeal => ({
  id,
  contactId,
  value: null,
  currency: "USD",
  createdAt: at(1),
  stageEnteredAt: at(1),
  closedAt: null,
  isWon: false,
  isQualified: false,
  isLost: false,
  ...o,
});

const CURSO = ad("111", "Curso de genómica");
const TALLER = ad("222", "Taller de bioinformática");

test("cada cliente cuenta una vez, para el último anuncio por el que escribió", () => {
  const r = aggregateAdSales({
    period: "30d",
    clicks: [
      click("ana", 0, CURSO),
      click("ana", 5, TALLER), // Ana volvió por otro anuncio: cuenta para el taller.
      click("ana", 2, CURSO),
      click("beto", 3, CURSO, "instagram"),
    ],
    started: new Map(),
    deals: [],
    qualifiedSteps: [],
    sentDealIds: new Set(),
    fallbackCurrency: "PEN",
  });
  assert.equal(r.totals.chats, 2);
  const byKey = Object.fromEntries(r.ads.map((a) => [a.key, a]));
  assert.equal(byKey["id:222"]!.chats, 1);
  assert.equal(byKey["id:111"]!.chats, 1);
  assert.deepEqual(byKey["id:111"]!.channels, ["instagram"]);
  assert.equal(r.currency, "PEN", "sin ventas, la moneda más usada");
  assert.equal(r.totals.reportable, 2, "los dos clics traen ctwa_clid");
});

test("potenciales y ventas: solo oportunidades de después del clic, y el valor en la moneda principal", () => {
  const r = aggregateAdSales({
    period: "30d",
    clicks: [click("ana", 10, CURSO), click("beto", 10, CURSO), click("carla", 10, CURSO), click("dani", 10, TALLER)],
    started: new Map(),
    deals: [
      // Ana: compró después del clic.
      deal("d1", "ana", { createdAt: at(11), stageEnteredAt: at(30), closedAt: at(30), isWon: true, value: 50 }),
      // Beto: una venta de hace meses, de antes del clic: no es del anuncio.
      deal("d2", "beto", { createdAt: at(-2000), stageEnteredAt: at(-1900), closedAt: at(-1900), isWon: true, value: 900 }),
      // Carla: pasó por «potencial» y ahora está en otra etapa (perdida).
      deal("d3", "carla", { createdAt: at(10.5), stageEnteredAt: at(40) }),
      // Dani: compró en otra moneda.
      deal("d4", "dani", { createdAt: at(12), stageEnteredAt: at(20), closedAt: at(20), isWon: true, value: 100, currency: "PEN" }),
    ],
    qualifiedSteps: [{ dealId: "d3", at: at(15) }],
    sentDealIds: new Set(["d1"]),
    fallbackCurrency: "USD",
  });
  const curso = r.ads.find((a) => a.key === "id:111")!;
  assert.deepEqual({ chats: curso.chats, qualified: curso.qualified, won: curso.won, wonValue: curso.wonValue, sent: curso.sentToMeta }, {
    chats: 3,
    qualified: 2,
    won: 1,
    wonValue: 50,
    sent: 1,
  });
  assert.equal(r.currency, "USD", "empate de ventas por moneda: la más usada en la empresa");
  const taller = r.ads.find((a) => a.key === "id:222")!;
  assert.equal(taller.won, 1);
  assert.equal(taller.wonValue, 0, "la venta en PEN no suma en USD");
  assert.equal(r.otherCurrencies, true);
  assert.equal(r.ads[0]!.key, "id:111", "primero el que más vende");
  assert.deepEqual({ chats: r.totals.chats, qualified: r.totals.qualified, won: r.totals.won, sent: r.totals.sentToMeta }, { chats: 4, qualified: 3, won: 2, sent: 1 });
});

test("una oportunidad vieja que se mueve después del clic sí cuenta; la que no se toca, no", () => {
  const click0 = at(100);
  assert.equal(dealAfter({ createdAt: at(0), stageEnteredAt: at(120), closedAt: null }, click0), true, "cambió de etapa después");
  assert.equal(dealAfter({ createdAt: at(0), stageEnteredAt: at(0), closedAt: at(150) }, click0), true, "se cerró después");
  assert.equal(dealAfter({ createdAt: at(99.5), stageEnteredAt: at(99.5), closedAt: null }, click0), true, "la creó el primer mensaje");
  assert.equal(dealAfter({ createdAt: at(0), stageEnteredAt: at(50), closedAt: at(50) }, click0), false);
});

test("los que no vinieron de un anuncio, aparte y sin repetir a los de anuncio", () => {
  const r = aggregateAdSales({
    period: "7d",
    clicks: [click("ana", 10, CURSO)],
    started: new Map([
      ["ana", at(10)],
      ["eva", at(20)],
      ["fede", at(21)],
    ]),
    deals: [
      deal("d1", "eva", { createdAt: at(20), stageEnteredAt: at(25), closedAt: at(25), isWon: true, value: 30 }),
      deal("d2", "fede", { createdAt: at(21), isQualified: true }),
    ],
    qualifiedSteps: [],
    sentDealIds: new Set(),
    fallbackCurrency: "USD",
  });
  assert.deepEqual(r.organic, { chats: 2, qualified: 2, won: 1, wonValue: 30, open: 1, openValue: 0, lost: 0, avgTicket: 30, daysToWin: 0.2 });
  assert.equal(r.totals.chats, 1);
});

test("el anuncio sin id se reconoce por su titular; enlaces solo http(s)", () => {
  assert.equal(adKey(ad(null, "  Promo Verano ")), "t:promo verano");
  assert.equal(adKey(ad("9", "x")), "id:9");
  assert.equal(safeUrl("javascript:alert(1)"), null);
  assert.equal(safeUrl("data:text/html,hola"), null);
  assert.equal(safeUrl("https://fb.me/abc"), "https://fb.me/abc");
  const r = aggregateAdSales({
    period: "30d",
    clicks: [
      click("ana", 1, ad(null, "Promo Verano", { sourceUrl: "javascript:alert(1)", ctwaClid: null, sourceType: "post" })),
      click("beto", 2, ad(null, "promo verano", { ctwaClid: null })),
    ],
    started: new Map(),
    deals: [],
    qualifiedSteps: [],
    sentDealIds: new Set(),
    fallbackCurrency: "USD",
  });
  assert.equal(r.ads.length, 1, "mismo titular, mismo anuncio");
  assert.equal(r.ads[0]!.chats, 2);
  assert.equal(r.ads[0]!.label, "promo verano", "el titular del clic más reciente");
  assert.equal(r.ads[0]!.sourceUrl, null);
  assert.equal(r.totals.reportable, 0, "sin ctwa_clid no se puede avisar a Meta");
});

test("cada cliente está en un solo estado: compró, sigue en curso o se perdió", () => {
  const r = aggregateAdSales({
    period: "30d",
    clicks: ["ana", "beto", "carla", "dani", "eva"].map((c) => click(c, 10, CURSO)),
    started: new Map(),
    deals: [
      // Ana compró y además tiene otra oportunidad abierta: cuenta como venta, no como «en curso».
      deal("a1", "ana", { createdAt: at(11), stageEnteredAt: at(58), closedAt: at(58), isWon: true, value: 100 }),
      deal("a2", "ana", { createdAt: at(60), stageEnteredAt: at(60), value: 400 }),
      // Beto sigue en curso, con dos oportunidades abiertas.
      deal("b1", "beto", { createdAt: at(11), stageEnteredAt: at(12), value: 250 }),
      deal("b2", "beto", { createdAt: at(13), stageEnteredAt: at(13), value: 50 }),
      // Carla perdió una y tiene otra abierta: sigue en curso.
      deal("c1", "carla", { createdAt: at(11), stageEnteredAt: at(20), closedAt: at(20), isLost: true, value: 80 }),
      deal("c2", "carla", { createdAt: at(21), stageEnteredAt: at(21), value: 70 }),
      // Dani se perdió.
      deal("d1", "dani", { createdAt: at(11), stageEnteredAt: at(30), closedAt: at(30), isLost: true, value: 999 }),
      // Eva escribió y su única oportunidad es de mucho antes del clic: no está en ningún estado.
      deal("e1", "eva", { createdAt: at(-2000), stageEnteredAt: at(-1900) }),
    ],
    qualifiedSteps: [],
    sentDealIds: new Set(),
    fallbackCurrency: "USD",
  });
  const curso = r.ads[0]!;
  assert.deepEqual(
    { chats: curso.chats, won: curso.won, open: curso.open, lost: curso.lost, openValue: curso.openValue },
    { chats: 5, won: 1, open: 2, lost: 1, openValue: 370 },
    "por cerrar: lo abierto de Beto y de Carla; lo de Ana, que ya compró, no",
  );
  assert.deepEqual({ open: r.totals.open, lost: r.totals.lost, openValue: r.totals.openValue }, { open: 2, lost: 1, openValue: 370 });
});

test("venta media solo con ventas que tienen valor, y días hasta la venta como mediana", () => {
  const r = aggregateAdSales({
    period: "30d",
    clicks: [click("ana", 0, CURSO), click("beto", 0, CURSO), click("carla", 0, CURSO), click("dani", 0, TALLER)],
    started: new Map(),
    deals: [
      deal("d1", "ana", { createdAt: at(1), stageEnteredAt: at(24), closedAt: at(24), isWon: true, value: 100 }), // 1 día
      deal("d2", "beto", { createdAt: at(1), stageEnteredAt: at(72), closedAt: at(72), isWon: true, value: 300 }), // 3 días
      deal("d3", "carla", { createdAt: at(1), stageEnteredAt: at(240), closedAt: at(240), isWon: true }), // 10 días, sin valor
      deal("d4", "dani", { createdAt: at(1), stageEnteredAt: at(48), closedAt: null, isWon: true, value: 40 }), // sin fecha de cierre: la de la etapa
    ],
    qualifiedSteps: [],
    sentDealIds: new Set(),
    fallbackCurrency: "USD",
  });
  const curso = r.ads.find((a) => a.key === "id:111")!;
  assert.equal(curso.won, 3);
  assert.equal(curso.avgTicket, 200, "la venta sin valor no baja la media");
  assert.equal(curso.daysToWin, 3, "mediana de 1, 3 y 10 días");
  const taller = r.ads.find((a) => a.key === "id:222")!;
  assert.equal(taller.avgTicket, 40);
  assert.equal(taller.daysToWin, 2);
  assert.equal(r.totals.avgTicket, 146.67, "la media del total es de todas las ventas con valor, no la media de las medias");
  assert.equal(r.totals.daysToWin, 2.5);
});

test("sin ventas no hay venta media ni días; lo de otra moneda no entra en «por cerrar»", () => {
  const r = aggregateAdSales({
    period: "30d",
    clicks: [click("ana", 0, CURSO), click("beto", 0, CURSO)],
    started: new Map(),
    deals: [
      deal("d1", "ana", { createdAt: at(1), stageEnteredAt: at(2), value: 500, currency: "USD" }),
      deal("d2", "beto", { createdAt: at(1), stageEnteredAt: at(2), value: 900, currency: "PEN" }),
    ],
    qualifiedSteps: [],
    sentDealIds: new Set(),
    fallbackCurrency: "USD",
  });
  const curso = r.ads[0]!;
  assert.deepEqual({ avgTicket: curso.avgTicket, daysToWin: curso.daysToWin, open: curso.open, openValue: curso.openValue }, { avgTicket: null, daysToWin: null, open: 2, openValue: 500 });
  assert.equal(r.otherCurrencies, true, "se avisa de que hay valor en otra moneda");
  assert.equal(median([]), null);
  assert.equal(median([4, 1]), 2.5);
});

test("los días hasta la venta se cuentan desde que escribió por el anuncio, no desde que existe la oportunidad", () => {
  const r = aggregateAdSales({
    period: "30d",
    clicks: [click("ana", 100, CURSO)],
    started: new Map(),
    // Una oportunidad de hace días que se gana dos días después del clic.
    deals: [deal("d1", "ana", { createdAt: at(0), stageEnteredAt: at(148), closedAt: at(148), isWon: true, value: 80 })],
    qualifiedSteps: [],
    sentDealIds: new Set(),
    fallbackCurrency: "USD",
  });
  assert.equal(r.ads[0]!.daysToWin, 2);
});
