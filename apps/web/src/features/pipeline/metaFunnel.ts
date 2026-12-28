import {
  CONVERSION_ROLES,
  META_EVENT_INFO,
  ROLE_CONVERSION_EVENT,
  type ConversionRole,
  type ConversionsOverview,
  type MetaStandardEvent,
  type StageConversionEvent,
  type StageDto,
} from "@crm/shared";

/**
 * Lo que un embudo le avisa a Meta, leído de sus etapas: para enseñarlo donde
 * se configura (Ajustes › Embudos y etapas) y donde se enciende (Integraciones)
 * y para avisar cuando una etapa con rol se quedó sin su evento. Sin pantalla,
 * para poder probarlo.
 */

type Stage = Pick<StageDto, "id" | "name" | "order" | "isWon" | "isQualified" | "conversionEvents">;

/** «Compra», «Lead interesado»; un nombre que Meta no conoce sale tal cual. */
export const eventLabel = (name: string): string => META_EVENT_INFO[name as MetaStandardEvent]?.label ?? name;

const ROLE_NAME: Record<ConversionRole, string> = { qualified: "Potencial", won: "Ganada" };
const ROLE_MISSING: Record<ConversionRole, string> = { qualified: "del lead interesado", won: "de la compra" };
const holds = (s: Pick<Stage, "isWon" | "isQualified">, role: ConversionRole) => (role === "won" ? s.isWon : s.isQualified);
const has = (s: Pick<Stage, "conversionEvents">, name: string) => s.conversionEvents.some((e) => e.eventName === name);

/** Lo que avisa una etapa, en corto: «Compra», «Compra + 1» o «No avisa». */
export function stageMetaLabel(stage: Pick<Stage, "conversionEvents">): string {
  const [first, ...rest] = stage.conversionEvents;
  if (!first) return "No avisa";
  return rest.length ? `${eventLabel(first.eventName)} + ${rest.length}` : eventLabel(first.eventName);
}

/** Una etapa con rol que no avisa del evento de ese rol. */
export interface MetaGap {
  stageId: string;
  stageName: string;
  role: ConversionRole;
  roleName: string;
  event: StageConversionEvent;
  label: string;
  /** Lo que no avisa, listo para una frase: «de la compra», «del lead interesado». */
  missing: string;
}

export interface MetaFunnel {
  /** Alguna etapa avisa de algo. Un embudo que no avisa de nada (soporte, posventa) no es un problema. */
  reports: boolean;
  /** Las etapas que avisan, en orden, con lo que avisa cada una. */
  lines: { stageId: string; stageName: string; labels: string[] }[];
  /** Etapas con rol sin el evento de su rol. */
  gaps: MetaGap[];
}

export function metaFunnel(stages: Stage[]): MetaFunnel {
  const ordered = [...stages].sort((a, b) => a.order - b.order);
  const lines = ordered
    .filter((s) => s.conversionEvents.length > 0)
    .map((s) => ({ stageId: s.id, stageName: s.name, labels: s.conversionEvents.map((e) => eventLabel(e.eventName)) }));
  const gaps: MetaGap[] = [];
  for (const s of ordered) {
    for (const role of CONVERSION_ROLES) {
      const event = ROLE_CONVERSION_EVENT[role];
      if (holds(s, role) && !has(s, event.eventName)) {
        gaps.push({ stageId: s.id, stageName: s.name, role, roleName: ROLE_NAME[role], event: { ...event }, label: eventLabel(event.eventName), missing: ROLE_MISSING[role] });
      }
    }
  }
  return { reports: lines.length > 0, lines, gaps };
}

/** «Lead interesado al llegar a «Calificado» · Compra al llegar a «Ganado»». */
export function funnelSentence(f: MetaFunnel): string {
  return f.lines.map((l) => `${l.labels.join(" y ")} al llegar a «${l.stageName}»`).join(" · ");
}

/** Los eventos de una etapa con el que le falta añadido (para el botón «Añadir»). */
export function withGap(stage: Pick<Stage, "conversionEvents">, gap: MetaGap): StageConversionEvent[] {
  return has(stage, gap.event.eventName) ? stage.conversionEvents : [...stage.conversionEvents, gap.event];
}

/**
 * Lo que hay que contarle a quien cambió el rol de una etapa y, con el rol, se
 * movieron sus eventos (lo hace el servidor). Null si no se movió nada.
 */
export function roleChangeNotice(before: Pick<Stage, "name" | "conversionEvents">, after: Pick<Stage, "name" | "conversionEvents">): string | null {
  const names = (s: Pick<Stage, "conversionEvents">) => s.conversionEvents.map((e) => e.eventName);
  const gained = names(after).filter((n) => !names(before).includes(n));
  const lost = names(before).filter((n) => !names(after).includes(n));
  const list = (ns: string[]) => ns.map((n) => eventLabel(n).toLowerCase()).join(" y ");
  if (gained.length) return `«${after.name}» ahora avisa a Meta: ${list(gained)}. Se movió con el rol.`;
  if (lost.length) return `«${after.name}» ya no avisa a Meta de ${list(lost)}: pasó a la etapa que ahora tiene ese rol.`;
  return null;
}

export interface MetaActivation {
  /** unknown: no se sabe (no eres administrador o aún carga). */
  state: "unknown" | "off" | "partial" | "on";
  text: string;
}

/** ¿Están encendidas las conversiones? Lo que decide si lo configurado en las etapas llega a Meta. */
export function metaActivation(o: ConversionsOverview | undefined): MetaActivation {
  if (!o) return { state: "unknown", text: "" };
  const numbers = o.channels.length;
  const on = o.channels.filter((c) => c.enabled).length;
  const forms = o.forms.filter((f) => f.enabled && !!f.datasetId && f.hasToken).length;
  const formsText = forms ? ` y en ${forms === 1 ? "1 página de formularios" : `${forms} páginas de formularios`}` : "";
  if (on === 0 && forms === 0) {
    return {
      state: "off",
      text: numbers === 0 ? "Aún no hay ningún número de WhatsApp conectado: Meta no recibe nada." : "Las conversiones no están activadas en ningún número: Meta todavía no recibe nada.",
    };
  }
  if (on === 0) return { state: "partial", text: `Activadas solo${formsText.replace(" y en", " en")}; en ningún número de WhatsApp.` };
  if (on < numbers) return { state: "partial", text: `Activadas en ${on} de ${numbers} números de WhatsApp${formsText}.` };
  return { state: "on", text: `Activadas en ${numbers === 1 ? "tu número de WhatsApp" : `tus ${numbers} números de WhatsApp`}${formsText}.` };
}
