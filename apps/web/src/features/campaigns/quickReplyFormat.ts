import type { QuickReplyDto } from "@crm/shared";

/**
 * Un «mensaje normal» es, por dentro, una respuesta rápida: un texto guardado
 * que el vendedor inserta en la bandeja con su atajo. No pasa por Meta, así que
 * solo sirve en chats abiertos (el cliente escribió en las últimas 24 horas).
 */

export const QUICK_TITLE_MAX = 80;
export const QUICK_BODY_MAX = 4096;
export const QUICK_SHORTCUT_MAX = 32;

/** Los datos del cliente que se pueden poner en el texto. */
export const QUICK_FIELDS = [
  { key: "nombre", token: "{{nombre}}", label: "Nombre del cliente", sample: "Ana" },
  { key: "telefono", token: "{{telefono}}", label: "Teléfono", sample: "+51 987 654 321" },
] as const;

// Igual que renderQuickReply en @crm/shared, que es quien los cambia de verdad.
const QUICK_FIELD_RE = /\{\{\s*(nombre|telefono)\s*\}\}/gi;

/** El atajo que sale del nombre: «Lista de precios» → «/lista-de-precios». */
export function shortcutFromName(name: string): string {
  const slug = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+/, "")
    .slice(0, QUICK_SHORTCUT_MAX - 1)
    .replace(/-+$/, "");
  return `/${slug}`;
}

/** Lo que se teclea en el campo del atajo: siempre empieza por «/» y solo lleva lo que el atajo admite. */
export function cleanShortcut(typed: string): string {
  const v = typed.toLowerCase().replace(/[^a-z0-9_/-]/g, "").replace(/(?!^)\//g, "");
  return (v.startsWith("/") ? v : `/${v}`).slice(0, QUICK_SHORTCUT_MAX);
}

/** Qué le falta al atajo, o null si está bien. `taken` son los de los otros mensajes. */
export function shortcutProblem(shortcut: string, taken: string[]): string | null {
  if (shortcut.length < 2) return "Ponle un atajo, por ejemplo /precio";
  if (!/^\/[a-z0-9_-]+$/.test(shortcut)) return "El atajo solo admite minúsculas, números, - y _";
  if (taken.includes(shortcut)) return `Ya tienes otro mensaje con el atajo ${shortcut}`;
  return null;
}

/** El texto como lo leerá el cliente, con datos de ejemplo en lugar de {{nombre}} y {{telefono}}. */
export function fillQuickSample(body: string): string {
  return body.replace(QUICK_FIELD_RE, (all, key: string) => QUICK_FIELDS.find((f) => f.key === key.toLowerCase())?.sample ?? all);
}

/** Si el texto usa algún dato del cliente. */
export function usesQuickFields(body: string): boolean {
  return new RegExp(QUICK_FIELD_RE.source, "i").test(body);
}

/** Busca por nombre, atajo y lo que dice, sin importar tildes ni mayúsculas. */
export function matchesQuickSearch(r: Pick<QuickReplyDto, "title" | "shortcut" | "body">, query: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  return fold(r.title).includes(q) || r.shortcut.includes(q) || fold(r.body).includes(q);
}
function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}
