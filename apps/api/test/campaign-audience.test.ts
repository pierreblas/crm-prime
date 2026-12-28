/**
 * A quién le llega una difusión lanzada desde el embudo y cuánto puede costar:
 * de los elegidos, quién la recibe, quién queda fuera y por qué, cuántos hay
 * por país, y la tarifa de Meta que le toca a cada país. Base de datos simulada.
 *
 *   npm run test:audience --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_AUDIENCE, WHATSAPP_RATE_CARDS, estimateWhatsappCost, whatsappMarket, whatsappRate, whatsappRateCard, type CampaignAudience } from "@crm/shared";
import { CampaignService } from "../src/modules/campaigns/campaign.service";

type Contact = { id: string; name: string | null; phone: string; optIn: boolean; deals?: { stageId: string; discardedAt: Date | null }[] };

/** ¿Cumple la fila este `where` de Prisma? Solo las formas que usa el servicio. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, w]) => {
    if (k === "AND") return (w as Record<string, unknown>[]).every((x) => matches(row, x));
    if (k === "OR") return (w as Record<string, unknown>[]).some((x) => matches(row, x));
    if (k === "NOT") return !matches(row, w as Record<string, unknown>);
    const v = row[k];
    if (w === null || typeof w !== "object" || w instanceof Date) return (v ?? null) === (w ?? null);
    const c = w as { in?: unknown[]; startsWith?: string; some?: Record<string, unknown> };
    if (c.in) return c.in.includes(v);
    if (c.startsWith !== undefined) return typeof v === "string" && v.startsWith(c.startsWith);
    if (c.some) return ((v as Record<string, unknown>[] | undefined) ?? []).some((x) => matches(x, c.some!));
    throw new Error(`where no contemplado en la prueba: ${k} ${JSON.stringify(w)}`);
  });
}

function service(contacts: Contact[]) {
  const pick = (where: Record<string, unknown> = {}) => contacts.filter((c) => matches(c as never, where));
  const prisma = {
    contact: {
      findMany: async ({ where, take }: { where?: Record<string, unknown>; take?: number }) => pick(where).slice(0, take ?? Infinity),
      count: async ({ where }: { where?: Record<string, unknown> }) => pick(where).length,
    },
  };
  return new CampaignService({} as never, prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never);
}
const audience = (o: Partial<CampaignAudience>): CampaignAudience => ({ ...EMPTY_AUDIENCE, ...o });

const board: Contact[] = [
  { id: "ana", name: "Ana Torres", phone: "+51987000001", optIn: true, deals: [{ stageId: "propuesta", discardedAt: null }] },
  { id: "luis", name: "Luis Paz", phone: "+51987000002", optIn: true, deals: [{ stageId: "propuesta", discardedAt: null }] },
  { id: "marta", name: "Marta Ruiz", phone: "+525512340003", optIn: true, deals: [{ stageId: "ganado", discardedAt: null }] },
  { id: "baja", name: "Pedro Baja", phone: "+51987000004", optIn: false, deals: [{ stageId: "propuesta", discardedAt: null }] },
  { id: "insta", name: "Carla Insta", phone: "IG.17841400000", optIn: true, deals: [{ stageId: "propuesta", discardedAt: null }] },
  { id: "face", name: null, phone: "FB.99887766", optIn: true, deals: [{ stageId: "propuesta", discardedAt: null }] },
  { id: "otro", name: "Otro Cliente", phone: "+573001230007", optIn: true, deals: [{ stageId: "nuevo", discardedAt: null }] },
];

test("oportunidades elegidas en el embudo: quién la recibe, quién no y por qué, con nombres", async () => {
  const svc = service(board);
  const c = await svc.audienceCount(audience({ contactIds: ["ana", "luis", "marta", "baja", "insta", "face"] }));
  assert.equal(c.count, 3, "de los 6 elegidos la reciben 3");
  assert.equal(c.excluded.optedOut, 1);
  assert.equal(c.excluded.noWhatsapp, 2);
  assert.deepEqual(c.excluded.sample, [
    { name: "Pedro Baja", reason: "optedOut" },
    { name: "Carla Insta", reason: "noWhatsapp" },
    { name: "Sin nombre", reason: "noWhatsapp" },
  ]);
  assert.deepEqual(c.byCountry, { PE: 2, MX: 1 }, "por país: de ahí sale el costo");
  assert.equal(c.count + c.excluded.optedOut + c.excluded.noWhatsapp, 6, "nadie se pierde en la cuenta");
});

test("una etapa entera: lo mismo, contando solo a quien está en esa etapa", async () => {
  const svc = service(board);
  const c = await svc.audienceCount(audience({ stageIds: ["propuesta"] }));
  assert.equal(c.count, 2, "Ana y Luis");
  assert.deepEqual([c.excluded.optedOut, c.excluded.noWhatsapp], [1, 2]);
  assert.deepEqual(c.byCountry, { PE: 2 });
  const ganado = await svc.audienceCount(audience({ stageIds: ["ganado"] }));
  assert.deepEqual([ganado.count, ganado.excluded.optedOut, ganado.excluded.noWhatsapp], [1, 0, 0], "una etapa ganada también vale");
});

test("con filtro de país, quien no tiene número no cuenta como excluido: no es de ningún país", async () => {
  const svc = service(board);
  const c = await svc.audienceCount(audience({ contactIds: ["ana", "marta", "baja", "insta"], countries: ["PE"] }));
  assert.equal(c.count, 1, "solo Ana: Marta es de México");
  assert.deepEqual([c.excluded.optedOut, c.excluded.noWhatsapp], [1, 0]);
  assert.deepEqual(c.byCountry, { PE: 1 });
});

test("sin nadie fuera, no se inventa ningún motivo", async () => {
  const c = await service(board).audienceCount(audience({ contactIds: ["ana", "luis"] }));
  assert.deepEqual(c.excluded, { optedOut: 0, noWhatsapp: 0, sample: [] });
});

// ── Tarifas de Meta ─────────────────────────────────────────

const OCT = new Date("2026-12-28T12:00:00Z");
const ENE = new Date("2027-01-15T12:00:00Z");

test("cada país paga la tarifa de su mercado en la hoja de Meta; los que no tienen la propia, la de su región", () => {
  assert.equal(whatsappRate("PE", "MARKETING", OCT), 0.0703);
  assert.equal(whatsappRate("MX", "MARKETING", OCT), 0.0397);
  assert.equal(whatsappRate("CO", "MARKETING", OCT), 0.0125);
  assert.equal(whatsappRate("CL", "MARKETING", OCT), 0.0889);
  assert.equal(whatsappRate("PE", "UTILITY", OCT), 0.03);
  // Sin tarifa propia: la de su región.
  assert.equal(whatsappMarket("EC", OCT), "REST_LATAM");
  assert.equal(whatsappRate("EC", "MARKETING", OCT), 0.074);
  assert.equal(whatsappRate("BO", "MARKETING", OCT), whatsappRate("UY", "MARKETING", OCT));
  assert.equal(whatsappMarket("US", OCT), "NORTH_AMERICA");
  assert.equal(whatsappMarket("CA", OCT), "NORTH_AMERICA");
  assert.equal(whatsappRate("US", "MARKETING", OCT), 0.025);
  assert.equal(whatsappMarket("PT", OCT), "REST_WESTERN_EUROPE");
  // Fuera de todas las listas, o sin país: «otros».
  assert.equal(whatsappMarket("CU", OCT), "OTHER");
  assert.equal(whatsappMarket("", OCT), "OTHER");
  assert.equal(whatsappMarket(null, OCT), "OTHER");
  assert.equal(whatsappRate(null, "MARKETING", OCT), 0.0604);
  assert.equal(whatsappRate("pe", "MARKETING", OCT), 0.0703, "en minúsculas también");
});

test("la hoja que vale es la del día del envío: la del 1 de enero de 2027 cambia Colombia, India e Indonesia", () => {
  assert.equal(whatsappRateCard(OCT).from, "2026-10-01");
  assert.equal(whatsappRateCard(ENE).from, "2027-01-01");
  assert.equal(whatsappRateCard(new Date("2026-12-31T23:00:00Z")).from, "2026-10-01");
  assert.equal(whatsappRateCard(new Date("2025-01-01T00:00:00Z")).from, "2026-10-01", "antes de la primera hoja, la primera");
  assert.equal(whatsappRate("CO", "UTILITY", OCT), 0.0008);
  assert.equal(whatsappRate("CO", "UTILITY", ENE), 0.002);
  assert.equal(whatsappRate("CO", "MARKETING", ENE), 0.0125, "el marketing de Colombia no cambia");
  assert.equal(whatsappRate("IN", "MARKETING", OCT), 0.0118);
  assert.equal(whatsappRate("IN", "MARKETING", ENE), 0.009);
  assert.equal(whatsappRate("ID", "MARKETING", ENE), 0.0327);
  assert.equal(whatsappRate("PE", "MARKETING", ENE), 0.0703);
});

test("las dos hojas traen los mismos 47 mercados y ninguna tarifa es cero o absurda", () => {
  assert.equal(WHATSAPP_RATE_CARDS.length, 2);
  const [a, b] = WHATSAPP_RATE_CARDS;
  assert.equal(Object.keys(a!.rates).length, 47);
  assert.deepEqual(Object.keys(a!.rates).sort(), Object.keys(b!.rates).sort());
  for (const card of WHATSAPP_RATE_CARDS) {
    for (const [market, row] of Object.entries(card.rates)) {
      for (const rate of row) assert.ok(rate > 0 && rate < 0.5, `${card.from} ${market}: ${rate}`);
      assert.ok(row[0] >= row[1], `${card.from} ${market}: el marketing no es más barato que la utilidad`);
    }
  }
});

test("costo estimado: destinatarios por país por su tarifa, del mercado más caro al más barato", () => {
  const e = estimateWhatsappCost({ PE: 320, MX: 12, EC: 5, BO: 3, "": 2 }, "MARKETING", OCT);
  assert.equal(e.messages, 342);
  assert.equal(e.cardFrom, "2026-10-01");
  assert.deepEqual(
    e.lines.map((l) => [l.market, l.messages, l.rate]),
    [
      ["PE", 320, 0.0703],
      ["REST_LATAM", 8, 0.074],
      ["MX", 12, 0.0397],
      ["OTHER", 2, 0.0604],
    ],
    "Ecuador y Bolivia van juntos en su región",
  );
  assert.equal(Math.round(e.usd * 10000) / 10000, Math.round((320 * 0.0703 + 8 * 0.074 + 12 * 0.0397 + 2 * 0.0604) * 10000) / 10000);
  assert.equal(estimateWhatsappCost({}, "MARKETING", OCT).usd, 0);
  assert.equal(estimateWhatsappCost({ PE: 100 }, "UTILITY", OCT).usd, 3, "la utilidad cuesta menos");
});
