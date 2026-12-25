import type { AdSalesCounts, AdSalesRow } from "@crm/shared";

/**
 * Ventas por anuncio, lo que decide la pantalla (sin React: lo prueba
 * test/ad-sales-view.test.ts): qué variables hay, cómo se ordenan los anuncios
 * y qué tres respuestas se sacan arriba.
 */

export type AdColKey =
  | "chats"
  | "qualified"
  | "won"
  | "rate"
  | "wonValue"
  | "avgTicket"
  | "openValue"
  | "open"
  | "lost"
  | "daysToWin";

export type SortDir = "desc" | "asc";

export interface AdCol {
  key: AdColKey;
  label: string;
  /** Qué cuenta, en una frase: va en el título de la columna y en el selector. */
  hint: string;
  kind: "count" | "money" | "percent" | "days";
  /** Menos es mejor (perdidos, días): al elegirla se ordena de menor a mayor. */
  lowerIsBetter?: boolean;
  value: (c: AdSalesCounts) => number | null;
}

export const AD_COLUMNS: AdCol[] = [
  { key: "chats", label: "Chats", hint: "Clientes que escribieron desde el anuncio", kind: "count", value: (c) => c.chats },
  { key: "qualified", label: "Potenciales", hint: "Llegaron a una etapa «potencial» o compraron", kind: "count", value: (c) => c.qualified },
  { key: "won", label: "Ventas", hint: "Clientes que compraron", kind: "count", value: (c) => c.won },
  { key: "rate", label: "Compran", hint: "Ventas de cada 100 chats", kind: "percent", value: (c) => (c.chats > 0 ? c.won / c.chats : null) },
  { key: "wonValue", label: "Vendido", hint: "Valor de las ventas ganadas", kind: "money", value: (c) => c.wonValue },
  { key: "avgTicket", label: "Venta media", hint: "Valor medio de una venta", kind: "money", value: (c) => c.avgTicket },
  { key: "openValue", label: "Por cerrar", hint: "Valor de las oportunidades abiertas de quienes aún no compran", kind: "money", value: (c) => c.openValue },
  { key: "open", label: "En curso", hint: "Aún no compran y tienen una oportunidad abierta", kind: "count", value: (c) => c.open },
  { key: "lost", label: "Perdidos", hint: "No compraron y su oportunidad se perdió", kind: "count", lowerIsBetter: true, value: (c) => c.lost },
  { key: "daysToWin", label: "Días a la venta", hint: "Mediana de días desde que escribió hasta que compró", kind: "days", lowerIsBetter: true, value: (c) => c.daysToWin },
];

export const AD_COL: Record<AdColKey, AdCol> = Object.fromEntries(AD_COLUMNS.map((c) => [c.key, c])) as Record<AdColKey, AdCol>;

/** Lo que se ve sin tocar nada: lo que responde «qué anuncio vende más». */
export const DEFAULT_COLS: AdColKey[] = ["chats", "qualified", "won", "rate", "wonValue", "avgTicket", "openValue"];

export interface AdView {
  sort: AdColKey;
  dir: SortDir;
  cols: AdColKey[];
}

export const DEFAULT_VIEW: AdView = { sort: "wonValue", dir: "desc", cols: DEFAULT_COLS };

/** La dirección natural de una columna: de más a menos, salvo donde menos es mejor. */
export const naturalDir = (key: AdColKey): SortDir => (AD_COL[key].lowerIsBetter ? "asc" : "desc");

/** Lo guardado en el navegador, saneado: una clave que ya no existe no rompe la tabla. */
export function readView(raw: string | null | undefined): AdView {
  if (!raw) return DEFAULT_VIEW;
  try {
    const v = JSON.parse(raw) as Partial<AdView> | null;
    if (!v || typeof v !== "object") return DEFAULT_VIEW;
    const known = (k: unknown): k is AdColKey => typeof k === "string" && k in AD_COL;
    const cols = Array.isArray(v.cols) ? AD_COLUMNS.map((c) => c.key).filter((k) => (v.cols as unknown[]).includes(k)) : [];
    const sort = known(v.sort) ? v.sort : DEFAULT_VIEW.sort;
    return {
      sort,
      dir: v.dir === "asc" || v.dir === "desc" ? v.dir : naturalDir(sort),
      cols: cols.length ? cols : DEFAULT_COLS,
    };
  } catch {
    return DEFAULT_VIEW;
  }
}

const inOrder = (on: AdColKey[]) => AD_COLUMNS.map((c) => c.key).filter((k) => on.includes(k));

/** Al pulsar una cabecera: la misma, invierte; otra, su dirección natural. */
export function toggleSort(view: AdView, key: AdColKey): AdView {
  if (view.sort === key) return { ...view, dir: view.dir === "desc" ? "asc" : "desc" };
  return { ...view, sort: key, dir: naturalDir(key) };
}

/** Elegir por qué ordenar (el selector): si esa columna estaba oculta, se muestra. */
export function sortBy(view: AdView, key: AdColKey): AdView {
  if (view.sort === key) return view;
  return { sort: key, dir: naturalDir(key), cols: inOrder([...view.cols, key]) };
}

/**
 * Mostrar u ocultar una columna, en su orden de siempre. Nunca se queda sin
 * ninguna, y si se oculta la del orden, el orden pasa a «Vendido» (o a la
 * primera que quede): no se ordena por algo que no se ve.
 */
export function toggleCol(view: AdView, key: AdColKey): AdView {
  const on = view.cols.includes(key) ? view.cols.filter((k) => k !== key) : [...view.cols, key];
  if (!on.length) return view;
  const cols = inOrder(on);
  if (cols.includes(view.sort)) return { ...view, cols };
  const sort = cols.includes(DEFAULT_VIEW.sort) ? DEFAULT_VIEW.sort : cols[0]!;
  return { sort, dir: naturalDir(sort), cols };
}

export const isDefaultView = (v: AdView): boolean =>
  v.sort === DEFAULT_VIEW.sort && v.dir === DEFAULT_VIEW.dir && v.cols.join() === DEFAULT_VIEW.cols.join();

/**
 * Los anuncios ordenados por una variable. Sin dato (sin ventas no hay venta
 * media ni días) va siempre al final, en cualquier dirección. Los empates se
 * deshacen como en el informe: más ventas, más vendido, más chats, más reciente.
 */
export function sortAds(ads: AdSalesRow[], key: AdColKey, dir: SortDir): AdSalesRow[] {
  const get = AD_COL[key].value;
  const sign = dir === "desc" ? -1 : 1;
  return [...ads].sort((a, b) => {
    const x = get(a);
    const y = get(b);
    if (x === null || y === null) {
      if (x !== y) return x === null ? 1 : -1;
    } else if (x !== y) return (x - y) * sign;
    return b.won - a.won || b.wonValue - a.wonValue || b.chats - a.chats || b.lastAt.localeCompare(a.lastAt);
  });
}

/** Con menos chats, un porcentaje no dice nada (1 de 1 no es «el mejor»). */
export const MIN_CHATS = 3;
/** Para avisar de un anuncio que no vende hace falta algo más de muestra. */
export const MIN_CHATS_LEAK = 5;

export interface AdHighlights {
  /** El que más vende: por valor; si nadie puso valor, por número de ventas. */
  top: AdSalesRow | null;
  /** El que mejor convierte, entre los que tienen chats suficientes. */
  best: AdSalesRow | null;
  /** El que más chats trae sin una sola venta. */
  leak: AdSalesRow | null;
}

/** Las tres respuestas de arriba. Con un solo anuncio no hay nada que comparar. */
export function highlights(ads: AdSalesRow[]): AdHighlights {
  if (ads.length < 2) return { top: null, best: null, leak: null };
  const first = <T,>(xs: T[]): T | null => xs[0] ?? null;
  const sellers = ads.filter((a) => a.won > 0);
  const top = first([...sellers].sort((a, b) => b.wonValue - a.wonValue || b.won - a.won || b.chats - a.chats));
  const best = first(
    sellers.filter((a) => a.chats >= MIN_CHATS).sort((a, b) => b.won / b.chats - a.won / a.chats || b.won - a.won),
  );
  const leak = first(
    ads.filter((a) => a.won === 0 && a.chats >= MIN_CHATS_LEAK).sort((a, b) => b.chats - a.chats || b.lost - a.lost),
  );
  return { top, best, leak };
}

/** La parte de la barra de una fila: su valor frente al mayor de la columna. */
export function barShare(value: number | null, max: number): number {
  if (value === null || max <= 0 || value <= 0) return 0;
  return Math.min(1, value / max);
}
