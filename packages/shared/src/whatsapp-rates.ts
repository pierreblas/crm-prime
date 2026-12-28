/**
 * Lo que Meta cobra por cada mensaje de plantilla ENTREGADO en la WhatsApp
 * Business Platform, en USD, según el país del número que lo recibe. Sirve para
 * decirle a quien va a enviar una difusión cuánto le puede costar; Driony no
 * cobra esto ni lo factura: lo cobra Meta a la cuenta de WhatsApp Business.
 *
 * Copiado tal cual de las hojas de tarifas oficiales de Meta («USD list rates»,
 * vigente desde el 1 de octubre de 2026, y «USD rates effective Jan. 1, 2027»),
 * descargadas el 28-12-2026 de
 * developers.facebook.com/docs/whatsapp/pricing. No están los descuentos por
 * volumen (solo aplican a utilidad y autenticación desde 100.000 mensajes al
 * mes) ni las hojas en otras monedas.
 *
 * Meta solo cambia las tarifas el 1 de enero, abril, julio u octubre, y avisa
 * un mes antes: al publicar una hoja nueva, se añade aquí con su fecha y las
 * anteriores se dejan (un envío programado usa la que valga ese día).
 *
 * Cada fila: [marketing, utilidad, autenticación].
 */
export const WHATSAPP_RATE_SOURCE = "https://developers.facebook.com/docs/whatsapp/pricing";

export type WhatsappRateCategory = "MARKETING" | "UTILITY" | "AUTHENTICATION";
const COLUMN: Record<WhatsappRateCategory, 0 | 1 | 2> = { MARKETING: 0, UTILITY: 1, AUTHENTICATION: 2 };

/** Las regiones de la hoja: los países sin tarifa propia pagan la de su región, y los que no están en ninguna, «OTHER». */
const REGION_COUNTRIES: Record<string, string> = {
  REST_ASIA_PACIFIC: "AF AU CN JP KH LA MN NZ PG PH TH TJ TM TW UZ VN",
  REST_CEE: "AL AM AZ BG BY CZ GE GR HR LT LV MD MK RS SI SK",
  REST_AFRICA: "AO BF BI BJ BW CG CI CM DZ ER ET GA GH GM GW KE LR LS LY MG ML MR MW MZ NA NE RW SD SL SN SO SS SZ TD TG TN TZ UG ZM ZW",
  REST_WESTERN_EUROPE: "AT BE CH DK FI IE NO PT SE",
  REST_MIDDLE_EAST: "BH JO LB YE",
  REST_LATAM: "BO CR DO EC GT HN HT JM NI PA PR PY SV UY VE",
  NORTH_AMERICA: "CA US",
};
const REGION_OF: Record<string, string> = Object.fromEntries(
  Object.entries(REGION_COUNTRIES).flatMap(([region, list]) => list.split(" ").map((iso) => [iso, region])),
);

type Rates = Record<string, readonly [number, number, number]>;
/** De la más antigua a la más reciente. `from` es el día desde el que vale (hora de la cuenta de WhatsApp). */
export const WHATSAPP_RATE_CARDS: { from: string; rates: Rates }[] = [
  {
    from: "2026-10-01",
    rates: {
    AE: [0.0576, 0.0157, 0.0157],
    AR: [0.0618, 0.026, 0.026],
    BD: [0.0732, 0.0037, 0.0037],
    BR: [0.0625, 0.0068, 0.0068],
    CL: [0.0889, 0.02, 0.02],
    CO: [0.0125, 0.0008, 0.0008],
    DE: [0.1365, 0.055, 0.055],
    EG: [0.0644, 0.0036, 0.0036],
    ES: [0.0707, 0.02, 0.02],
    FR: [0.0859, 0.03, 0.03],
    GB: [0.0635, 0.022, 0.022],
    HK: [0.0732, 0.026, 0.026],
    HU: [0.086, 0.035, 0.035],
    ID: [0.0411, 0.025, 0.025],
    IL: [0.0353, 0.0053, 0.0053],
    IN: [0.0118, 0.0014, 0.0014],
    IQ: [0.0341, 0.0079, 0.0079],
    IT: [0.0795, 0.03, 0.03],
    KW: [0.0792, 0.044, 0.044],
    KZ: [0.0604, 0.018, 0.018],
    LK: [0.0732, 0.002, 0.002],
    MA: [0.0414, 0.023, 0.023],
    MX: [0.0397, 0.0085, 0.0085],
    MY: [0.086, 0.014, 0.014],
    NG: [0.0516, 0.0067, 0.0067],
    NL: [0.1597, 0.05, 0.05],
    NP: [0.0732, 0.0034, 0.0034],
    OM: [0.0341, 0.0247, 0.0247],
    PE: [0.0703, 0.03, 0.03],
    PK: [0.0473, 0.015, 0.015],
    PL: [0.0366, 0.0122, 0.0122],
    QA: [0.0341, 0.012, 0.012],
    RO: [0.086, 0.029, 0.029],
    RU: [0.0802, 0.04, 0.04],
    SA: [0.0576, 0.0107, 0.0107],
    SG: [0.0732, 0.016, 0.016],
    TR: [0.0109, 0.0009, 0.0009],
    UA: [0.086, 0.0298, 0.0298],
    ZA: [0.0379, 0.0095, 0.0095],
    NORTH_AMERICA: [0.025, 0.0034, 0.0034],
    REST_AFRICA: [0.0225, 0.004, 0.004],
    REST_ASIA_PACIFIC: [0.0842, 0.0113, 0.0113],
    REST_CEE: [0.086, 0.0212, 0.0212],
    REST_WESTERN_EUROPE: [0.0592, 0.0171, 0.0171],
    REST_LATAM: [0.074, 0.0113, 0.0113],
    REST_MIDDLE_EAST: [0.0392, 0.0091, 0.0091],
    OTHER: [0.0604, 0.0077, 0.0077],
    },
  },
  {
    from: "2027-01-01",
    rates: {
    AE: [0.0576, 0.0157, 0.0157],
    AR: [0.0618, 0.026, 0.026],
    BD: [0.0732, 0.0037, 0.0037],
    BR: [0.0625, 0.0068, 0.0068],
    CL: [0.0889, 0.02, 0.02],
    CO: [0.0125, 0.002, 0.002],
    DE: [0.1365, 0.055, 0.055],
    EG: [0.0644, 0.0036, 0.0036],
    ES: [0.0707, 0.02, 0.02],
    FR: [0.0859, 0.03, 0.03],
    GB: [0.0635, 0.022, 0.022],
    HK: [0.0732, 0.026, 0.026],
    HU: [0.086, 0.035, 0.035],
    ID: [0.0327, 0.0199, 0.0199],
    IL: [0.0353, 0.0053, 0.0053],
    IN: [0.009, 0.0012, 0.0012],
    IQ: [0.0341, 0.0079, 0.0079],
    IT: [0.0795, 0.03, 0.03],
    KW: [0.0792, 0.044, 0.044],
    KZ: [0.0604, 0.018, 0.018],
    LK: [0.0732, 0.002, 0.002],
    MA: [0.0414, 0.023, 0.023],
    MX: [0.0397, 0.0085, 0.0085],
    MY: [0.086, 0.014, 0.014],
    NG: [0.0516, 0.0067, 0.0067],
    NL: [0.1597, 0.05, 0.05],
    NP: [0.0732, 0.0034, 0.0034],
    OM: [0.0341, 0.0247, 0.0247],
    PE: [0.0703, 0.03, 0.03],
    PK: [0.0473, 0.015, 0.015],
    PL: [0.0366, 0.0122, 0.0122],
    QA: [0.0341, 0.012, 0.012],
    RO: [0.086, 0.029, 0.029],
    RU: [0.0802, 0.04, 0.04],
    SA: [0.0576, 0.0107, 0.0107],
    SG: [0.0732, 0.016, 0.016],
    TR: [0.0109, 0.0009, 0.0009],
    UA: [0.086, 0.0298, 0.0298],
    ZA: [0.0379, 0.0095, 0.0095],
    NORTH_AMERICA: [0.025, 0.0034, 0.0034],
    REST_AFRICA: [0.0225, 0.004, 0.004],
    REST_ASIA_PACIFIC: [0.0842, 0.0113, 0.0113],
    REST_CEE: [0.086, 0.0212, 0.0212],
    REST_WESTERN_EUROPE: [0.0592, 0.0171, 0.0171],
    REST_LATAM: [0.074, 0.0113, 0.0113],
    REST_MIDDLE_EAST: [0.0392, 0.0091, 0.0091],
    OTHER: [0.0604, 0.0077, 0.0077],
    },
  },
];

/** La hoja de tarifas que vale ese día (la más reciente ya en vigor). */
export function whatsappRateCard(at: Date = new Date()): { from: string; rates: Rates } {
  const day = at.toISOString().slice(0, 10);
  let card = WHATSAPP_RATE_CARDS[0]!;
  for (const c of WHATSAPP_RATE_CARDS) if (c.from <= day) card = c;
  return card;
}

/**
 * El mercado de la hoja al que pertenece un país (ISO de dos letras): el país
 * mismo si tiene tarifa propia, su región, u «OTHER». Sin país conocido, «OTHER».
 */
export function whatsappMarket(countryIso: string | null | undefined, at: Date = new Date()): string {
  const iso = (countryIso ?? "").toUpperCase();
  if (iso && whatsappRateCard(at).rates[iso]) return iso;
  return REGION_OF[iso] ?? "OTHER";
}

/** Lo que cobra Meta por un mensaje entregado a ese país, en USD. */
export function whatsappRate(countryIso: string | null | undefined, category: WhatsappRateCategory, at: Date = new Date()): number {
  const card = whatsappRateCard(at);
  return (card.rates[whatsappMarket(countryIso, at)] ?? card.rates.OTHER!)[COLUMN[category]];
}

export interface WhatsappCostLine {
  /** ISO del país con tarifa propia, o la clave de la región («REST_LATAM», «OTHER»…). */
  market: string;
  messages: number;
  rate: number;
  usd: number;
}

export interface WhatsappCostEstimate {
  /** Si se entregan todos. Meta solo cobra los entregados, así que es el tope. */
  usd: number;
  messages: number;
  /** Por mercado, del más caro al más barato. */
  lines: WhatsappCostLine[];
  /** Desde cuándo vale la hoja usada («2026-10-01»). */
  cardFrom: string;
}

/**
 * Cuánto puede costar un envío: destinatarios por país (ISO; "" = no se sabe)
 * por la tarifa de su mercado en la hoja que valga el día del envío.
 */
export function estimateWhatsappCost(byCountry: Record<string, number>, category: WhatsappRateCategory, at: Date = new Date()): WhatsappCostEstimate {
  const card = whatsappRateCard(at);
  const byMarket = new Map<string, number>();
  for (const [iso, n] of Object.entries(byCountry)) {
    if (!(n > 0)) continue;
    const market = whatsappMarket(iso, at);
    byMarket.set(market, (byMarket.get(market) ?? 0) + n);
  }
  const lines = [...byMarket].map(([market, messages]) => {
    const rate = (card.rates[market] ?? card.rates.OTHER!)[COLUMN[category]];
    return { market, messages, rate, usd: messages * rate };
  });
  lines.sort((a, b) => b.usd - a.usd || b.messages - a.messages);
  return { usd: lines.reduce((s, l) => s + l.usd, 0), messages: lines.reduce((s, l) => s + l.messages, 0), lines, cardFrom: card.from };
}

/** Cómo se llaman en pantalla las regiones de la hoja (los países usan su nombre). */
export const WHATSAPP_REGION_LABEL: Record<string, string> = {
  NORTH_AMERICA: "Estados Unidos y Canadá",
  REST_LATAM: "Resto de Latinoamérica",
  REST_AFRICA: "Resto de África",
  REST_ASIA_PACIFIC: "Resto de Asia-Pacífico",
  REST_CEE: "Resto de Europa Central y del Este",
  REST_WESTERN_EUROPE: "Resto de Europa Occidental",
  REST_MIDDLE_EAST: "Resto de Medio Oriente",
  OTHER: "Otros países",
};
