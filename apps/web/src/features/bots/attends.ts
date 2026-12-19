import { BOT_TARGET_KINDS, type BotAttends, type BotTarget, type BotTargetKind, type BotTargets } from "@crm/shared";

/**
 * «Dónde contesta» un agente, para pintarlo: los nombres de cada tipo de sitio
 * y los resúmenes de la lista de agentes y de la ficha.
 *
 * Quién contesta un chat (lo decide la API, aquí solo se cuenta):
 *   1. el agente del embudo donde está la oportunidad abierta del cliente;
 *   2. si no, el del canal por el que escribe (número, página o cuenta);
 *   3. si no, el agente principal.
 */

/** Los canales, sin los embudos (que no son un canal: mandan sobre ellos). */
export const CHANNEL_KINDS = ["whatsapp", "messenger", "instagram", "tiktok"] as const satisfies readonly BotTargetKind[];
export type ChannelTargetKind = (typeof CHANNEL_KINDS)[number];

export const KIND_LABEL: Record<BotTargetKind, string> = {
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  instagram: "Instagram",
  tiktok: "TikTok",
  pipelines: "Embudos",
};

/** Uno y varios, para «2 números de WhatsApp» o «el embudo Ventas». */
const NOUN: Record<BotTargetKind, [one: string, many: string]> = {
  whatsapp: ["WhatsApp", "números de WhatsApp"],
  messenger: ["Messenger", "páginas de Messenger"],
  instagram: ["Instagram", "cuentas de Instagram"],
  tiktok: ["TikTok", "cuentas de TikTok"],
  pipelines: ["embudo", "embudos"],
};

/** Los sitios marcados de un tipo que siguen en uso (un número desconectado no cuenta). */
export function ownTargets(attends: BotAttends, targets: BotTargets, kind: BotTargetKind): BotTarget[] {
  const mine = new Set(attends[kind]);
  return targets[kind].filter((t) => mine.has(t.id));
}

/** Cuántos sitios en uso tiene marcados, entre todos los tipos. */
export function ownCount(attends: BotAttends, targets: BotTargets): number {
  return BOT_TARGET_KINDS.reduce((n, kind) => n + ownTargets(attends, targets, kind).length, 0);
}

/**
 * Resumen corto de lo marcado: con un sitio de un tipo, su nombre («WhatsApp
 * Ventas»); con varios, la cuenta («3 números de WhatsApp»). Vacío si no tiene nada.
 */
export function ownSummary(attends: BotAttends, targets: BotTargets): string[] {
  return BOT_TARGET_KINDS.flatMap((kind) => {
    const own = ownTargets(attends, targets, kind);
    if (own.length === 0) return [];
    const [one, many] = NOUN[kind];
    return own.length === 1 ? [`${one} ${own[0]!.name}`] : [`${own.length} ${many}`];
  });
}

/**
 * La frase de la ficha y de la lista: dónde contesta con lo marcado. El
 * principal contesta además en todo lo que no tiene un agente propio.
 */
export function attendsText(opts: { attends: BotAttends; targets: BotTargets; principal: boolean }): { text: string; none: boolean } {
  const own = ownSummary(opts.attends, opts.targets);
  if (opts.principal) {
    return { text: own.length ? `Todo lo que no tiene agente propio, y ${joinEs(own)}` : "Todo lo que no tiene agente propio", none: false };
  }
  if (own.length === 0) return { text: "En ningún sitio", none: true };
  return { text: joinEs(own), none: false };
}

/** «a», «a y b», «a, b y c». */
export function joinEs(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}`;
}

/** Marca o desmarca un sitio; la lista queda ordenada para comparar sin sorpresas. */
export function toggleTarget(attends: BotAttends, kind: BotTargetKind, id: string, on: boolean): BotAttends {
  const rest = attends[kind].filter((x) => x !== id);
  return { ...attends, [kind]: (on ? [...rest, id] : rest).sort() };
}

/** Ordenado, para que dos formularios iguales se comparen iguales. */
export function sortedAttends(a: BotAttends): BotAttends {
  return {
    whatsapp: [...a.whatsapp].sort(),
    messenger: [...a.messenger].sort(),
    instagram: [...a.instagram].sort(),
    tiktok: [...a.tiktok].sort(),
    pipelines: [...a.pipelines].sort(),
  };
}

/** Solo los tipos que cambiaron: lo que no se tocó no se manda (ni pisa lo que otro cambió mientras tanto). */
export function changedAttends(before: BotAttends, after: BotAttends): Partial<BotAttends> {
  const out: Partial<BotAttends> = {};
  for (const kind of BOT_TARGET_KINDS) {
    if (JSON.stringify([...before[kind]].sort()) !== JSON.stringify([...after[kind]].sort())) out[kind] = after[kind];
  }
  return out;
}

/**
 * Qué decir junto a un sitio: quién lo contesta hoy y qué pasa al marcarlo.
 * `tone` «warn» cuando se le quita a otro agente.
 */
export function targetHint(opts: {
  kind: BotTargetKind;
  target: BotTarget;
  checked: boolean;
  botId: string | null;
  /** Este agente es (o pasa a ser al guardar) el principal. */
  principal: boolean;
  principalName: string | null;
}): { text: string; tone: "muted" | "warn" | "on" } {
  const { kind, target, checked, botId, principal, principalName } = opts;
  const other = target.bot && target.bot.id !== botId ? target.bot : null;
  if (checked) {
    return other ? { text: `Se lo quitas a ${other.name}`, tone: "warn" } : { text: "Contesta este agente", tone: "on" };
  }
  if (other) return { text: `Ahora contesta ${other.name}`, tone: "muted" };
  if (kind === "pipelines") return { text: "Sin agente propio: decide el canal", tone: "muted" };
  if (principal) return { text: "Lo contesta este agente por ser el principal", tone: "on" };
  return principalName ? { text: `Lo contesta ${principalName}, el principal`, tone: "muted" } : { text: "No lo contesta ningún agente", tone: "warn" };
}
