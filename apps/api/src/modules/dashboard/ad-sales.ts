import {
  adReferralLabel,
  type AdReferral,
  type AdSalesCounts,
  type AdSalesReport,
  type AdSalesRow,
  type DashboardPeriod,
} from "@crm/shared";

/**
 * Ventas por anuncio, el cálculo (sin base de datos: lo prueba
 * test/ad-sales.test.ts). El servicio trae los clics, las oportunidades y sus
 * pasos por etapas «potencial»; aquí se atribuye y se cuenta.
 *
 * Reglas:
 *  - Cada cliente cuenta una vez, para el último anuncio por el que escribió
 *    en el periodo (último clic, como Meta).
 *  - Una oportunidad cuenta si es de después de su primer clic del periodo: se
 *    creó, cambió de etapa o se cerró después. Una venta de hace meses de un
 *    cliente que vuelve por un anuncio no es mérito del anuncio.
 *  - Potencial: la oportunidad está (o pasó) por una etapa «potencial», o ya
 *    está ganada. Venta: está en una etapa ganada.
 *  - Cada cliente está en un solo estado: compró; si no, sigue en curso (tiene
 *    una oportunidad abierta); si no, se perdió. «Por cerrar» es el valor de
 *    las oportunidades abiertas de los que siguen en curso.
 *  - Venta media: solo ventas con valor, en la moneda principal. Días hasta la
 *    venta: la mediana desde que escribió por el anuncio hasta que se ganó.
 */

export interface AdClick {
  contactId: string;
  at: Date;
  referral: AdReferral;
  /** whatsapp | instagram | messenger… (Conversation.channelKind). */
  channel: string;
}

export interface SalesDeal {
  id: string;
  contactId: string;
  value: number | null;
  currency: string;
  createdAt: Date;
  stageEnteredAt: Date;
  closedAt: Date | null;
  isWon: boolean;
  isQualified: boolean;
  isLost: boolean;
}

/** Una vez que la oportunidad entró en una etapa «potencial». */
export interface QualifiedStep {
  dealId: string;
  at: Date;
}

export interface AdSalesInput {
  period: DashboardPeriod;
  clicks: AdClick[];
  /** Clientes que empezaron a escribir en el periodo (primera conversación nueva), con o sin anuncio. */
  started: Map<string, Date>;
  deals: SalesDeal[];
  qualifiedSteps: QualifiedStep[];
  /** Oportunidades con algún evento enviado a Meta. */
  sentDealIds: Set<string>;
  /** La moneda si no hay ventas: la más usada en las oportunidades. */
  fallbackCurrency: string;
  maxAds?: number;
}

/** Margen para la oportunidad que el sistema crea en el mismo instante del primer mensaje. */
const SLACK_MS = 60 * 60_000;

/** Identifica un anuncio: su id; si Meta no lo manda, su titular o su enlace. */
export function adKey(r: AdReferral): string {
  if (r.sourceId?.trim()) return `id:${r.sourceId.trim()}`;
  if (r.headline?.trim()) return `t:${r.headline.trim().toLowerCase()}`;
  return `u:${r.sourceUrl?.trim() ?? "?"}`;
}

/** Solo enlaces http(s): lo demás (javascript:, data:…) no se enseña como enlace. */
export function safeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** La oportunidad es de después del clic: se creó, cambió de etapa o se cerró después. */
export function dealAfter(deal: Pick<SalesDeal, "createdAt" | "stageEnteredAt" | "closedAt">, since: Date): boolean {
  const t = since.getTime();
  return (
    deal.createdAt.getTime() >= t - SLACK_MS ||
    deal.stageEnteredAt.getTime() >= t ||
    (!!deal.closedAt && deal.closedAt.getTime() >= t)
  );
}

interface Outcome {
  qualified: boolean;
  won: boolean;
  /** Valor ganado por moneda. */
  value: Map<string, number>;
  wonDeals: number;
  sent: boolean;
  /** Sin venta y con una oportunidad abierta. */
  open: boolean;
  /** Sin venta ni oportunidad abierta, y con alguna perdida. */
  lost: boolean;
  /** Valor abierto por moneda (solo si sigue en curso). */
  openValue: Map<string, number>;
  /** Valor de cada venta con valor, por moneda. */
  tickets: Map<string, number[]>;
  /** Días desde que escribió hasta cada venta. */
  days: number[];
}

const DAY_MS = 86_400_000;
const push = <T>(m: Map<string, T[]>, k: string, v: T) => m.set(k, [...(m.get(k) ?? []), v]);
const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

/** Mediana con un decimal; null sin datos. */
export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  const m = s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
  return Math.round(m * 10) / 10;
}

/** Media con dos decimales; null sin datos. */
function mean(xs: number[] | undefined): number | null {
  if (!xs?.length) return null;
  return Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100;
}

function outcome(deals: SalesDeal[], since: Date, steps: Map<string, Date[]>, sent: Set<string>): Outcome {
  const counted = deals.filter((d) => dealAfter(d, since));
  const value = new Map<string, number>();
  const tickets = new Map<string, number[]>();
  const days: number[] = [];
  let wonDeals = 0;
  for (const d of counted) {
    if (!d.isWon) continue;
    wonDeals++;
    add(value, d.currency, d.value ?? 0);
    if ((d.value ?? 0) > 0) push(tickets, d.currency, d.value!);
    days.push(Math.max(0, ((d.closedAt ?? d.stageEnteredAt).getTime() - since.getTime()) / DAY_MS));
  }
  const openDeals = wonDeals > 0 ? [] : counted.filter((d) => !d.isWon && !d.isLost);
  const openValue = new Map<string, number>();
  for (const d of openDeals) add(openValue, d.currency, d.value ?? 0);
  return {
    open: openDeals.length > 0,
    lost: wonDeals === 0 && openDeals.length === 0 && counted.some((d) => d.isLost),
    openValue,
    tickets,
    days,
    qualified: counted.some(
      (d) => d.isWon || d.isQualified || (steps.get(d.id) ?? []).some((at) => at.getTime() >= since.getTime() - SLACK_MS),
    ),
    won: wonDeals > 0,
    value,
    wonDeals,
    sent: counted.some((d) => sent.has(d.id)),
  };
}

const empty = (): AdSalesCounts => ({
  chats: 0,
  qualified: 0,
  won: 0,
  wonValue: 0,
  open: 0,
  openValue: 0,
  lost: 0,
  avgTicket: null,
  daysToWin: null,
});

/** Lo que se va sumando de un grupo de clientes hasta saber la moneda principal. */
interface Money {
  value: Map<string, number>;
  openValue: Map<string, number>;
  tickets: Map<string, number[]>;
  days: number[];
}
const money = (): Money => ({ value: new Map(), openValue: new Map(), tickets: new Map(), days: [] });
function addMoney(m: Money, o: Outcome): void {
  for (const [cur, v] of o.value) add(m.value, cur, v);
  for (const [cur, v] of o.openValue) add(m.openValue, cur, v);
  for (const [cur, vs] of o.tickets) for (const v of vs) push(m.tickets, cur, v);
  m.days.push(...o.days);
}
const inCurrency = (m: Money, currency: string) => ({
  wonValue: m.value.get(currency) ?? 0,
  openValue: m.openValue.get(currency) ?? 0,
  avgTicket: mean(m.tickets.get(currency)),
  daysToWin: median(m.days),
});
const otherMoney = (m: Money, currency: string) =>
  [...m.value.keys(), ...m.openValue.keys()].some((c) => c !== currency);

export function aggregateAdSales(input: AdSalesInput): AdSalesReport {
  const steps = new Map<string, Date[]>();
  for (const s of input.qualifiedSteps) steps.set(s.dealId, [...(steps.get(s.dealId) ?? []), s.at]);
  const dealsOf = new Map<string, SalesDeal[]>();
  for (const d of input.deals) dealsOf.set(d.contactId, [...(dealsOf.get(d.contactId) ?? []), d]);

  // Primer y último clic de cada cliente.
  const byContact = new Map<string, { first: Date; last: AdClick; channels: Set<string> }>();
  for (const c of [...input.clicks].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const cur = byContact.get(c.contactId);
    if (!cur) byContact.set(c.contactId, { first: c.at, last: c, channels: new Set([c.channel]) });
    else {
      cur.last = c;
      cur.channels.add(c.channel);
    }
  }

  // Valor por moneda, para elegir la principal al final (la de más ventas).
  const wonByCurrency = new Map<string, number>();
  const addWon = (o: Outcome) => {
    for (const d of o.value.keys()) wonByCurrency.set(d, (wonByCurrency.get(d) ?? 0) + 1);
  };

  type Acc = { row: Omit<AdSalesRow, "wonValue" | "openValue" | "avgTicket" | "daysToWin">; money: Money; lastAt: number };
  const allAds = money();
  const rows = new Map<string, Acc>();
  let reportable = 0;
  let sentToMeta = 0;
  for (const [contactId, { first, last }] of byContact) {
    const o = outcome(dealsOf.get(contactId) ?? [], first, steps, input.sentDealIds);
    addWon(o);
    const key = adKey(last.referral);
    let acc = rows.get(key);
    if (!acc) {
      acc = {
        row: {
          key,
          label: adReferralLabel(last.referral),
          sourceUrl: safeUrl(last.referral.sourceUrl),
          imageUrl: safeUrl(last.referral.thumbnailUrl ?? last.referral.imageUrl),
          sourceType: last.referral.sourceType,
          channels: [],
          chats: 0,
          qualified: 0,
          won: 0,
          open: 0,
          lost: 0,
          sentToMeta: 0,
          lastAt: last.at.toISOString(),
        },
        money: money(),
        lastAt: 0,
      };
      rows.set(key, acc);
    }
    // Los datos del anuncio, del clic más reciente (Meta a veces manda el titular después).
    if (last.at.getTime() >= acc.lastAt) {
      acc.lastAt = last.at.getTime();
      acc.row.lastAt = last.at.toISOString();
      acc.row.label = adReferralLabel(last.referral);
      acc.row.sourceUrl = safeUrl(last.referral.sourceUrl) ?? acc.row.sourceUrl;
      acc.row.imageUrl = safeUrl(last.referral.thumbnailUrl ?? last.referral.imageUrl) ?? acc.row.imageUrl;
      acc.row.sourceType = last.referral.sourceType ?? acc.row.sourceType;
    }
    if (!acc.row.channels.includes(last.channel)) acc.row.channels.push(last.channel);
    acc.row.chats++;
    if (o.qualified) acc.row.qualified++;
    if (o.won) acc.row.won++;
    if (o.open) acc.row.open++;
    if (o.lost) acc.row.lost++;
    if (o.sent) {
      acc.row.sentToMeta++;
      sentToMeta++;
    }
    addMoney(acc.money, o);
    addMoney(allAds, o);
    if (last.referral.ctwaClid) reportable++;
  }

  // Sin anuncio: empezaron a escribir en el periodo y nunca por un anuncio del periodo.
  const organicMoney = money();
  const organic = empty();
  for (const [contactId, since] of input.started) {
    if (byContact.has(contactId)) continue;
    const o = outcome(dealsOf.get(contactId) ?? [], since, steps, input.sentDealIds);
    addWon(o);
    organic.chats++;
    if (o.qualified) organic.qualified++;
    if (o.won) organic.won++;
    if (o.open) organic.open++;
    if (o.lost) organic.lost++;
    addMoney(organicMoney, o);
  }

  // Empate: la más usada en la empresa.
  const fav = (c: string) => (c === input.fallbackCurrency ? 0 : 1);
  const currency = [...wonByCurrency.entries()].sort((a, b) => b[1] - a[1] || fav(a[0]) - fav(b[0]))[0]?.[0] ?? input.fallbackCurrency;
  let otherCurrencies = otherMoney(organicMoney, currency);
  Object.assign(organic, inCurrency(organicMoney, currency));

  const ads: AdSalesRow[] = [...rows.values()].map(({ row, money: m }) => {
    if (otherMoney(m, currency)) otherCurrencies = true;
    return { ...row, ...inCurrency(m, currency) };
  });
  ads.sort((a, b) => b.won - a.won || b.wonValue - a.wonValue || b.chats - a.chats || b.lastAt.localeCompare(a.lastAt));

  const totals = ads.reduce<AdSalesCounts>(
    (t, r) => ({
      ...t,
      chats: t.chats + r.chats,
      qualified: t.qualified + r.qualified,
      won: t.won + r.won,
      open: t.open + r.open,
      lost: t.lost + r.lost,
    }),
    { ...empty(), ...inCurrency(allAds, currency) },
  );
  return {
    period: input.period,
    currency,
    otherCurrencies,
    totals: { ...totals, reportable, sentToMeta },
    ads: ads.slice(0, input.maxAds ?? 30),
    organic,
  };
}
