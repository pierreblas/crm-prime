/**
 * El orden del Panel (sin React: lo prueba test/panel-layout.test.ts). Cada
 * persona acomoda sus bloques: cuál va antes y cuáles no quiere ver. Las
 * tarjetas de cifras de arriba no se mueven.
 */

export type BlockId = "activity" | "ads" | "responders" | "sources" | "loss" | "funnel" | "won" | "heatmap" | "team";

export interface Block {
  id: BlockId;
  title: string;
  /** Ocupa todo el ancho; las demás comparten fila. */
  wide: boolean;
}

/** Los bloques, en el orden de fábrica. */
export const BLOCKS: Block[] = [
  { id: "activity", title: "Actividad", wide: true },
  { id: "ads", title: "Ventas por anuncio", wide: true },
  { id: "responders", title: "Quién responde", wide: false },
  { id: "sources", title: "De dónde vienen los leads", wide: false },
  { id: "loss", title: "Por qué se pierden", wide: false },
  { id: "funnel", title: "Embudo", wide: false },
  { id: "won", title: "Ventas ganadas", wide: false },
  { id: "heatmap", title: "Cuándo escriben tus clientes", wide: false },
  { id: "team", title: "Equipo", wide: false },
];

export const BLOCK: Record<BlockId, Block> = Object.fromEntries(BLOCKS.map((b) => [b.id, b])) as Record<BlockId, Block>;

export interface PanelLayout {
  /** Todos los bloques, también los ocultos: al volver a mostrarlos conservan su sitio. */
  order: BlockId[];
  hidden: BlockId[];
}

export const DEFAULT_LAYOUT: PanelLayout = { order: BLOCKS.map((b) => b.id), hidden: [] };

const isBlock = (x: unknown): x is BlockId => typeof x === "string" && x in BLOCK;
const unique = <T,>(xs: T[]) => [...new Set(xs)];

/**
 * Lo guardado en el navegador, saneado: un bloque que ya no existe se
 * descarta, y uno nuevo (que no estaba cuando se guardó) aparece al final en
 * vez de quedar escondido para siempre.
 */
export function readLayout(raw: string | null | undefined): PanelLayout {
  if (!raw) return DEFAULT_LAYOUT;
  try {
    const v = JSON.parse(raw) as Partial<PanelLayout> | null;
    if (!v || typeof v !== "object" || !Array.isArray(v.order)) return DEFAULT_LAYOUT;
    const saved = unique(v.order.filter(isBlock));
    const order = [...saved, ...DEFAULT_LAYOUT.order.filter((id) => !saved.includes(id))];
    const hidden = Array.isArray(v.hidden) ? unique(v.hidden.filter(isBlock)) : [];
    return { order, hidden };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** Los que se ven, en orden. */
export const visibleBlocks = (l: PanelLayout): BlockId[] => l.order.filter((id) => !l.hidden.includes(id));

/** Los ocultos, en el orden de fábrica (así la lista no baila al ocultar). */
export const hiddenBlocks = (l: PanelLayout): BlockId[] => DEFAULT_LAYOUT.order.filter((id) => l.hidden.includes(id));

/**
 * Mueve un bloque un puesto entre los que se ven: -1 antes, +1 después. Los
 * ocultos no cuentan como puesto (si no, habría pulsaciones que no hacen nada).
 */
export function moveBlock(l: PanelLayout, id: BlockId, delta: -1 | 1): PanelLayout {
  const shown = visibleBlocks(l);
  const at = shown.indexOf(id);
  const other = shown[at + delta];
  if (at < 0 || !other) return l;
  const order = [...l.order];
  const i = order.indexOf(id);
  const j = order.indexOf(other);
  order[i] = other;
  order[j] = id;
  return { ...l, order };
}

/** Mostrar u ocultar. No se puede ocultar el último que queda. */
export function toggleBlock(l: PanelLayout, id: BlockId): PanelLayout {
  if (l.hidden.includes(id)) return { ...l, hidden: l.hidden.filter((x) => x !== id) };
  if (visibleBlocks(l).length <= 1) return l;
  return { ...l, hidden: [...l.hidden, id] };
}

export const isDefaultLayout = (l: PanelLayout): boolean =>
  l.hidden.length === 0 && l.order.join() === DEFAULT_LAYOUT.order.join();
