import { isMediaHeader, templateProblem, type TemplateButton, type TemplateCard, type TemplateDto, type TemplateHeader } from "@crm/shared";
import type { IconName } from "@/components/NavIcons";

// ── En qué punto está cada plantilla ─────────────────────────
/**
 * Lo que la plantilla es para quien la mira. Un borrador (guardado sin mandar a
 * Meta) se guarda con estado PENDING, como las que Meta está revisando: sin el
 * id de Meta no hay revisión que esperar.
 */
export type TemplateStage = "draft" | "approved" | "review" | "rejected" | "paused" | "off";
export type StageTone = "ok" | "wait" | "bad" | "neutral";

export function templateStage(t: Pick<TemplateDto, "status" | "waTemplateId">): TemplateStage {
  if (!t.waTemplateId) return "draft";
  switch (t.status) {
    case "APPROVED":
      return "approved";
    case "PENDING":
    case "IN_APPEAL":
      return "review";
    case "REJECTED":
      return "rejected";
    case "PAUSED":
      return "paused";
    default:
      return "off";
  }
}

const STATUS_LABEL: Record<string, string> = {
  APPROVED: "Aprobada",
  PENDING: "En revisión",
  IN_APPEAL: "En apelación",
  REJECTED: "Rechazada",
  PAUSED: "Pausada",
  DISABLED: "Deshabilitada",
  PENDING_DELETION: "Eliminándose",
};

export const STAGE_TONE: Record<TemplateStage, StageTone> = {
  draft: "neutral",
  approved: "ok",
  review: "wait",
  rejected: "bad",
  paused: "wait",
  off: "neutral",
};

export const STAGE_ICON: Record<TemplateStage, IconName> = {
  draft: "pencil",
  approved: "check",
  review: "hourglass",
  rejected: "x",
  paused: "pause",
  off: "minus",
};

/** El estado en una palabra, siempre con su icono al lado (nunca solo color). */
export function stageLabel(t: Pick<TemplateDto, "status" | "waTemplateId">): string {
  return templateStage(t) === "draft" ? "Borrador" : (STATUS_LABEL[t.status] ?? t.status);
}

/** Los filtros de la lista, en el orden en que se muestran. */
export const STAGE_FILTERS: { stage: TemplateStage; label: string }[] = [
  { stage: "approved", label: "Aprobadas" },
  { stage: "review", label: "En revisión" },
  { stage: "rejected", label: "Rechazadas" },
  { stage: "draft", label: "Borradores" },
  { stage: "paused", label: "Pausadas" },
  { stage: "off", label: "Deshabilitadas" },
];

// ── Qué es ───────────────────────────────────────────────────
export const CATEGORY_LABEL: Record<string, string> = {
  MARKETING: "Marketing",
  UTILITY: "Utilidad",
  AUTHENTICATION: "Autenticación",
};

export type TemplateKind = "normal" | "carousel" | "form";
export function templateKind(t: Pick<TemplateDto, "cards" | "buttons">): TemplateKind {
  if (t.cards?.length) return "carousel";
  if (t.buttons.some((b) => b.type === "FLOW")) return "form";
  return "normal";
}
export const KIND_LABEL: Record<TemplateKind, string> = { normal: "Mensaje", carousel: "Carrusel", form: "Con formulario" };
export const KIND_ICON: Record<TemplateKind, IconName> = { normal: "message", carousel: "grid", form: "note" };

/** Los idiomas de Meta que más se usan; uno distinto se respeta tal cual. */
export const LANGUAGES: { code: string; name: string }[] = [
  { code: "es", name: "Español" },
  { code: "es_MX", name: "Español (México)" },
  { code: "es_AR", name: "Español (Argentina)" },
  { code: "es_ES", name: "Español (España)" },
  { code: "en", name: "Inglés" },
  { code: "en_US", name: "Inglés (EE. UU.)" },
  { code: "pt_BR", name: "Portugués (Brasil)" },
];
export function languageName(code: string): string {
  return LANGUAGES.find((l) => l.code === code)?.name ?? code;
}

/** Lo que le falta a una plantilla ya guardada para salir bien, dicho corto para la lista. */
export function templateIssue(t: Pick<TemplateDto, "header" | "cards" | "readOnly">): string | null {
  if (t.readOnly) return "Solo se envía desde Meta";
  if (isMediaHeader(t.header) && !t.header.example) return `Falta ${mediaWord(t.header.format)} del encabezado`;
  if (t.cards?.some((c) => !c.header.example)) return "Faltan archivos de las tarjetas";
  return null;
}

function mediaWord(format: "IMAGE" | "VIDEO" | "DOCUMENT"): string {
  return format === "IMAGE" ? "la imagen" : format === "VIDEO" ? "el video" : "el documento";
}

/** Busca por nombre y por lo que dice el mensaje, sin importar tildes ni mayúsculas. */
export function matchesSearch(t: Pick<TemplateDto, "name" | "body">, query: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  return fold(t.name.replace(/_/g, " ")).includes(q) || fold(t.name).includes(q) || fold(t.body).includes(q);
}
function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

// ── Escribir el mensaje ──────────────────────────────────────
/** Los números {{1}}, {{2}}… que aparecen en un texto, ordenados y sin repetir. */
export function extractVars(body: string): number[] {
  const set = new Set<number>();
  for (const m of body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) set.add(Number(m[1]));
  return [...set].sort((a, b) => a - b);
}

/** El siguiente número libre para una variable nueva. */
export function nextVar(body: string): number {
  const used = extractVars(body);
  return used.length ? Math.max(...used) + 1 : 1;
}

/** Un nombre libre para la copia: promo → promo_2, promo_2 → promo_3. */
export function copyName(name: string, taken: string[]): string {
  const base = name.replace(/_\d+$/, "");
  const used = new Set(taken);
  for (let n = 2; ; n++) {
    const candidate = `${base}_${n}`.slice(0, 512);
    if (!used.has(candidate)) return candidate;
  }
}

/** Cambia {{1}}, {{2}}… por los ejemplos; los que no tienen ejemplo se quedan como están. */
export function fillSample(text: string, sample: Record<number, string>): string {
  return text.replace(/\{\{\s*(\d+)\s*\}\}/g, (all, n: string) => sample[Number(n)]?.trim() || all);
}

/**
 * Un texto con el formato de WhatsApp en piezas: *negrita*, _cursiva_, ~tachado~,
 * ```monoespaciado``` y las variables {{1}}. Se pinta con elementos, nunca como HTML.
 */
export type WaPiece =
  | { kind: "text"; text: string }
  | { kind: "var"; text: string }
  | { kind: "b" | "i" | "s"; children: WaPiece[] }
  | { kind: "code"; text: string };

const WA_TOKEN = /(\{\{\s*\w+\s*\}\}|```[^`]+```|\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g;
export function waPieces(text: string): WaPiece[] {
  const out: WaPiece[] = [];
  let last = 0;
  for (const m of text.matchAll(WA_TOKEN)) {
    const token = m[0];
    const at = m.index ?? 0;
    if (at > last) out.push({ kind: "text", text: text.slice(last, at) });
    if (token.startsWith("{{")) out.push({ kind: "var", text: token.replace(/\s+/g, "") });
    else if (token.startsWith("```")) out.push({ kind: "code", text: token.slice(3, -3) });
    else {
      const kind = token[0] === "*" ? "b" : token[0] === "_" ? "i" : "s";
      out.push({ kind, children: waPieces(token.slice(1, -1)) });
    }
    last = at + token.length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

// ── Antes de mandarla a Meta ─────────────────────────────────
export interface DraftParts {
  name: string;
  category: TemplateDto["category"];
  header: TemplateHeader | null;
  body: string;
  footer: string;
  buttons: TemplateButton[];
  cards: TemplateCard[] | null;
  /** El ejemplo de cada variable, por su número. */
  examples: Record<number, string>;
}
export interface Check {
  key: string;
  ok: boolean;
  text: string;
}

/**
 * Lo que Meta pide para revisar la plantilla, como una lista que se va
 * marcando. El botón de mandarla se activa cuando todo está bien.
 */
export function readiness(d: DraftParts, opts: { editing: boolean }): Check[] {
  const checks: Check[] = [];
  const vars = extractVars(d.body);
  const add = (key: string, ok: boolean, text: string) => checks.push({ key, ok, text });

  const named = /^[a-z0-9_]{1,512}$/.test(d.name);
  if (!opts.editing) add("name", named, named ? "Tiene nombre" : "Ponle un nombre");
  const what = d.cards ? "el texto de arriba" : "el texto del mensaje";
  add("body", !!d.body.trim(), d.body.trim() ? `Tiene ${what}` : `Escribe ${what}`);
  if (vars.length) {
    const missing = vars.filter((n) => !d.examples[n]?.trim());
    add(
      "examples",
      !missing.length,
      missing.length ? `Falta el ejemplo de ${missing.map((n) => `{{${n}}}`).join(", ")}` : "Cada variable tiene su ejemplo",
    );
    const consecutive = vars.every((n, i) => n === i + 1);
    if (!consecutive) add("order", false, "Las variables van seguidas desde {{1}}");
  }
  if (d.header?.format === "TEXT") {
    const ok = !!d.header.text.trim();
    add("header-text", ok, ok ? "El encabezado tiene texto" : "Escribe el texto del encabezado");
  }
  if (isMediaHeader(d.header)) {
    const file = mediaWord(d.header.format);
    add("header-file", !!d.header.example, d.header.example ? `Tiene ${file} del encabezado` : `Sube ${file} del encabezado`);
  }
  if (d.cards) {
    const missing = d.cards.findIndex((c) => !c.header.example);
    add("cards", missing < 0, missing < 0 ? "Cada tarjeta tiene su archivo" : `Falta el archivo de la tarjeta ${missing + 1}`);
  }
  if (!d.cards && d.buttons.length) {
    const broken = d.buttons.findIndex((b) => buttonProblem(b));
    add("buttons", broken < 0, broken < 0 ? "Los botones están completos" : `Botón ${broken + 1}: ${buttonProblem(d.buttons[broken]!)}`);
  }
  const problem = templateProblem(
    { category: d.category, header: d.header, footer: d.footer.trim() || null, buttons: d.buttons, cards: d.cards },
    { allowAuthentication: opts.editing },
  );
  if (problem) add("meta", false, problem);
  return checks;
}

/** Lo que le falta a un botón, o null si está completo. */
export function buttonProblem(b: TemplateButton): string | null {
  if (b.type === "COPY_CODE") return b.example.trim() ? null : "escribe el código de ejemplo";
  if (!b.text.trim()) return "escribe lo que dice";
  if (b.type === "URL" && !/^https?:\/\/[^\s/]+\.[^\s]+$/.test(b.url.trim())) return "revisa el enlace (empieza por https://)";
  if (b.type === "PHONE_NUMBER" && b.phoneNumber.replace(/\D/g, "").length < 7) return "escribe el teléfono con el código de país";
  return null;
}
