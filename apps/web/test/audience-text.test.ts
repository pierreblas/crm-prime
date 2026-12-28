/**
 * Difusiones: lo que el asistente dice de la audiencia (quién la recibe, quién
 * no y por qué) y del costo estimado con las tarifas de Meta.
 *
 *   npm run test:audiencetext --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AudienceCount } from "@crm/shared";
import { audienceLines, costView, marketName, usd } from "../src/features/campaigns/audienceText";

const count = (o: Partial<AudienceCount> = {}): AudienceCount => ({
  count: 11,
  optedIn: 3214,
  skippedRecent: 0,
  excluded: { optedOut: 0, noWhatsapp: 0, sample: [] },
  byCountry: { PE: 11 },
  ...o,
});

test("con oportunidades elegidas en el embudo, la cuenta es contra ellas y dice quién queda fuera y por qué", () => {
  const l = audienceLines(
    count({ count: 9, excluded: { optedOut: 1, noWhatsapp: 2, sample: [{ name: "Pedro Baja", reason: "optedOut" }, { name: "Carla Insta", reason: "noWhatsapp" }, { name: "Sin nombre", reason: "noWhatsapp" }] } }),
    12,
  );
  assert.equal(l.tail, "de los 12 contactos elegidos la recibirán");
  assert.deepEqual(l.out, [
    "1 pidió la baja y no la recibe: Pedro Baja",
    "2 sin WhatsApp (escribieron por Messenger, Instagram o TikTok): Carla Insta y Sin nombre",
  ]);
  assert.doesNotMatch(l.tail, /3\.214|3214/, "ya no se compara con toda la cuenta");
});

test("si todos los elegidos la reciben, se dice así; y con uno solo, en singular", () => {
  assert.deepEqual(audienceLines(count({ count: 12 }), 12), { tail: "contactos elegidos: la recibirán todos", out: [] });
  assert.equal(audienceLines(count({ count: 1 }), 1).tail, "contacto elegido: la recibirá");
  assert.equal(audienceLines(count({ count: 0, excluded: { optedOut: 1, noWhatsapp: 0, sample: [{ name: "Ana", reason: "optedOut" }] } }), 1).tail, "de los 1 contacto elegido la recibirá");
});

test("lo que no explican la baja ni la falta de WhatsApp se atribuye a los demás filtros o a «no repetir»", () => {
  const l = audienceLines(count({ count: 8, skippedRecent: 2 }), 12);
  assert.deepEqual(l.out, ["2 fuera por haber recibido otra difusión hace poco", "2 no cumplen los demás filtros"]);
});

test("sin elegidos (una etapa, etiquetas, todos): el total con permiso, y los motivos sin nombres si son muchos", () => {
  const l = audienceLines(count({ count: 320, excluded: { optedOut: 14, noWhatsapp: 1, sample: [{ name: "Carla", reason: "noWhatsapp" }] } }));
  // En español, las cifras de cuatro dígitos van sin punto.
  assert.equal(l.tail, "contactos la recibirán · de 3214 con permiso");
  assert.deepEqual(l.out, ["14 pidieron la baja y no la reciben", "1 sin WhatsApp (escribió por Messenger, Instagram o TikTok): Carla"]);
  assert.equal(audienceLines(count({ count: 3214 })).tail, "contactos la recibirán");
  assert.equal(audienceLines(count({ count: 1, optedIn: 1 })).tail, "contacto la recibirá");
});

test("los nombres: hasta tres, y «y N más»", () => {
  const sample = ["A", "B", "C", "D", "E"].map((name) => ({ name, reason: "optedOut" as const }));
  assert.match(audienceLines(count({ count: 0, excluded: { optedOut: 5, noWhatsapp: 0, sample } }), 5).out[0]!, /: A, B, C y 2 más$/);
  assert.match(audienceLines(count({ count: 0, excluded: { optedOut: 2, noWhatsapp: 0, sample: sample.slice(0, 2) } }), 2).out[0]!, /: A y B$/);
});

const OCT = new Date("2026-12-28T12:00:00Z");

test("costo estimado: el tope con las tarifas de Meta, los países que más pesan y quién lo cobra", () => {
  const c = costView({ PE: 320, MX: 12, EC: 5, BO: 3 }, "MARKETING", OCT)!;
  assert.equal(c.total, "hasta USD 23,56");
  assert.deepEqual(c.lines, ["Perú: 320 × USD 0,0703", "Resto de Latinoamérica: 8 × USD 0,0740", "México: 12 × USD 0,0397"]);
  assert.match(c.note, /Lo cobra Meta a tu cuenta de WhatsApp Business, no Driony/);
  assert.match(c.note, /solo por los mensajes que se entregan/);
  assert.match(c.note, /Plantilla de marketing/);
  assert.match(c.note, /desde el 1 de octubre de 2026/);
});

test("con más de tres destinos se resume, una utilidad cuesta menos, y sin destinatarios no hay costo", () => {
  const many = costView({ PE: 10, MX: 10, CO: 10, CL: 10, AR: 10 }, "MARKETING", OCT)!;
  assert.equal(many.lines.length, 4);
  assert.equal(many.lines[3], "y 2 destinos más");
  assert.equal(many.lines[0], "Chile: 10 × USD 0,0889", "el más caro primero");
  assert.equal(costView({ PE: 100 }, "UTILITY", OCT)!.total, "hasta USD 3,00");
  assert.match(costView({ PE: 100 }, "UTILITY", OCT)!.note, /Plantilla de utilidad/);
  assert.equal(costView({}, "MARKETING", OCT), null);
  assert.equal(costView({ PE: 0 }, "MARKETING", OCT), null);
  assert.match(costView({ CO: 10 }, "MARKETING", new Date("2027-02-01T12:00:00Z"))!.note, /desde el 1 de enero de 2027/, "un envío de 2027 usa la hoja de 2027");
});

test("nombres y cifras: país en español, región con su nombre, dólares con coma", () => {
  assert.equal(marketName("PE"), "Perú");
  assert.equal(marketName("REST_LATAM"), "Resto de Latinoamérica");
  assert.equal(marketName("OTHER"), "Otros países");
  assert.equal(marketName("NORTH_AMERICA"), "Estados Unidos y Canadá");
  assert.equal(usd(1234.5), "USD 1234,50");
  assert.equal(usd(0.0703, 4), "USD 0,0703");
});
