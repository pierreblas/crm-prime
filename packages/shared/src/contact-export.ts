// Exportar contactos a un archivo. Las cuatro primeras columnas y las de los
// campos son las mismas que lee «Importar contactos»: el archivo que sale de
// aquí se puede volver a subir tal cual. Las demás son informativas (cuándo
// se creó, por dónde llegó…) y al importar se dejan fuera.

import { isDialable, isSupportId, isWaUserId, socialChannelOf } from "./phone.js";
import { utmKeys } from "./attribution.js";
import { CONTACT_EMAIL_KEY } from "./schemas/email.schema.js";
import { contactOriginLabels, type ContactListItem } from "./schemas/contact.schema.js";

/** Contactos por petición al exportar: la lista se pide por tramos. */
export const CONTACT_EXPORT_PAGE_SIZE = 500;

/** Un tramo de la exportación. */
export interface ContactExportPage {
  items: ContactListItem[];
  /** Con qué pedir el tramo siguiente; null si este era el último. */
  next: string | null;
  /** Cuántos hay en total. Solo viene en el primer tramo. */
  total: number | null;
}

export type ContactExportCell = string | Date | null;

export interface ContactExportColumn {
  header: string;
  /** Ancho sugerido, en caracteres. */
  width: number;
  /** Informativa: «Importar» no la lee. */
  info: boolean;
}

export interface ContactExportTable {
  columns: ContactExportColumn[];
  rows: ContactExportCell[][];
}

// Títulos de las columnas informativas.
const H_USER = "Usuario";
const H_NETWORK = "Escribe por";
const H_OPT_IN = "Acepta mensajes";
const H_ORIGIN = "Llegó por";
const H_COUNTRY = "País";
const H_AD = "Anuncio";
const H_CREATED = "Creado";
const H_LAST = "Último mensaje";
const INFO_HEADERS = [H_USER, H_NETWORK, H_OPT_IN, H_ORIGIN, H_COUNTRY, H_AD, H_CREATED, H_LAST];
/** Lo que se le añade a una columna informativa cuando un campo del negocio ya se llama igual. */
const INFO_SUFFIX = " (Driony)";
const LAST_SUFFIX = " (última)";

const norm = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");

const INFO_NORMALIZED = new Set(INFO_HEADERS.map(norm));

/**
 * Si el título es de una columna informativa de la exportación: al volver a
 * importar el archivo se propone «No importar» en vez de crear un campo
 * «Creado» o «utm_source».
 */
export function isContactExportInfoHeader(header: string): boolean {
  let h = norm(header);
  if (h.endsWith(norm(INFO_SUFFIX))) h = h.slice(0, -norm(INFO_SUFFIX).length).trim();
  if (h.endsWith(norm(LAST_SUFFIX))) h = h.slice(0, -norm(LAST_SUFFIX).length).trim();
  return INFO_NORMALIZED.has(h) || (utmKeys as readonly string[]).includes(h.replace(/ /g, "_"));
}

/** Por dónde escribe quien no tiene teléfono guardado. */
function networkOf(phone: string): string {
  if (isSupportId(phone)) return "Chat de soporte";
  const social = socialChannelOf(phone);
  if (social) return social === "messenger" ? "Messenger" : social === "instagram" ? "Instagram" : "TikTok";
  return isWaUserId(phone) ? "WhatsApp (sin número)" : "";
}

/**
 * El orden de la lista de Contactos: primero quien escribió más reciente;
 * los que nunca escribieron (importados), del más nuevo al más antiguo.
 */
export function sortContactsForExport<T extends Pick<ContactListItem, "id" | "createdAt" | "lastMessageAt">>(items: ReadonlyArray<T>): T[] {
  const desc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
  return [...items].sort((a, b) => {
    if (a.lastMessageAt && b.lastMessageAt) {
      const byLast = desc(a.lastMessageAt, b.lastMessageAt);
      if (byLast) return byLast;
    } else if (a.lastMessageAt || b.lastMessageAt) {
      return a.lastMessageAt ? -1 : 1;
    }
    return desc(a.createdAt, b.createdAt) || desc(a.id, b.id);
  });
}

const dateOrNull = (iso: string | null): Date | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * La tabla del archivo: una fila por contacto.
 *
 * `fields` son los campos definidos del contacto, en su orden. Lo que algún
 * contacto traiga sin campo definido (llegó por un webhook o un formulario)
 * sale también, con su clave como título, para no perder nada.
 */
export function contactExportTable(
  items: ReadonlyArray<ContactListItem>,
  fields: ReadonlyArray<{ key: string; label: string }>,
): ContactExportTable {
  const any = (pick: (c: ContactListItem) => unknown) => items.some((c) => !!pick(c));

  // Campos: el correo primero (es el único con sitio propio en la ficha),
  // luego los definidos y al final las claves sueltas.
  const defined = fields.filter((f) => f.key !== CONTACT_EMAIL_KEY);
  const known = new Set<string>([CONTACT_EMAIL_KEY, ...defined.map((f) => f.key)]);
  const loose: string[] = [];
  for (const c of items) {
    for (const [k, v] of Object.entries(c.fields)) {
      if (v && !known.has(k)) {
        known.add(k);
        loose.push(k);
      }
    }
  }
  loose.sort((a, b) => a.localeCompare(b));
  const fieldCols: { key: string; label: string }[] = [
    // «Email» y no «Correo»: al importar, ese título vuelve a la clave `email`.
    ...(any((c) => c.fields[CONTACT_EMAIL_KEY]) ? [{ key: CONTACT_EMAIL_KEY, label: "Email" }] : []),
    ...defined,
    ...loose.map((k) => ({ key: k, label: k })),
  ];

  const firstUtms = utmKeys.filter((k) => any((c) => c.attribution.utms[k]));
  const lastUtms = utmKeys.filter((k) => any((c) => c.attribution.lastUtms[k]));
  const withUser = any((c) => c.waUsername);
  const withNetwork = any((c) => !isDialable(c.phone));
  const withCountry = any((c) => c.country);
  const withAd = any((c) => c.attribution.ad?.headline || c.attribution.ad?.body);

  // Ningún título repetido: quien lee el archivo los usa como clave.
  const used = new Set<string>();
  const unique = (header: string, fallback: (h: string) => string): string => {
    let h = header.trim() || "Campo";
    if (used.has(norm(h))) h = fallback(h);
    for (let i = 2; used.has(norm(h)); i++) h = `${fallback(header.trim() || "Campo")} ${i}`;
    used.add(norm(h));
    return h;
  };
  const columns: ContactExportColumn[] = [];
  const add = (header: string, width: number, info: boolean, fallback: (h: string) => string) =>
    columns.push({ header: unique(header, fallback), width, info });
  const infoCol = (header: string, width: number) => add(header, width, true, (h) => `${h}${INFO_SUFFIX}`);

  add("Teléfono", 18, false, (h) => h);
  add("Nombre", 28, false, (h) => h);
  add("Etiquetas", 30, false, (h) => h);
  add("Fuente", 20, false, (h) => h);
  for (const f of fieldCols) add(f.label, 22, false, (h) => `${h} (${f.key})`);
  if (withUser) infoCol(H_USER, 20);
  if (withNetwork) infoCol(H_NETWORK, 22);
  infoCol(H_OPT_IN, 16);
  infoCol(H_ORIGIN, 16);
  if (withCountry) infoCol(H_COUNTRY, 16);
  for (const k of firstUtms) infoCol(k, 20);
  for (const k of lastUtms) infoCol(`${k}${LAST_SUFFIX}`, 22);
  if (withAd) infoCol(H_AD, 34);
  infoCol(H_CREATED, 18);
  infoCol(H_LAST, 18);

  const rows = items.map((c): ContactExportCell[] => {
    const row: ContactExportCell[] = [
      isDialable(c.phone) ? c.phone : "",
      c.name ?? "",
      // En orden alfabético: el archivo sale igual cada vez que se exporta.
      c.tags.map((t) => t.name).sort((a, b) => a.localeCompare(b, "es")).join(", "),
      c.source?.name ?? "",
      ...fieldCols.map((f) => c.fields[f.key] ?? ""),
    ];
    if (withUser) row.push(c.waUsername ? `@${c.waUsername.replace(/^@/, "")}` : "");
    if (withNetwork) row.push(networkOf(c.phone));
    row.push(c.optIn ? "Sí" : "No");
    row.push(contactOriginLabels[c.origin] ?? "");
    if (withCountry) row.push(c.country?.name ?? "");
    for (const k of firstUtms) row.push(c.attribution.utms[k] ?? "");
    for (const k of lastUtms) row.push(c.attribution.lastUtms[k] ?? "");
    if (withAd) row.push(c.attribution.ad?.headline || c.attribution.ad?.body || "");
    row.push(dateOrNull(c.createdAt));
    row.push(dateOrNull(c.lastMessageAt));
    return row;
  });

  return { columns, rows };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Fecha y hora como texto que cualquier programa entiende: 2026-12-31 18:30. */
export function exportDateText(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * La tabla como CSV (UTF-8 con marca, separado por comas). Una celda que
 * Excel tomaría por fórmula («=», «+», «-», «@») se guarda como texto con un
 * apóstrofo delante: los nombres los escribe cualquiera desde WhatsApp. El
 * teléfono no: «+51987654321» tiene que poder leerse de vuelta.
 */
export function contactExportCsv(table: ContactExportTable): string {
  const cell = (v: ContactExportCell, col: number): string => {
    if (v == null) return "";
    let s = v instanceof Date ? exportDateText(v) : v;
    const isPhone = col === 0 && /^\+\d{6,20}$/.test(s);
    if (!isPhone && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",;\t\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [table.columns.map((c, i) => cell(c.header, i + 1)), ...table.rows.map((r) => r.map(cell))];
  return "\uFEFF" + lines.map((l) => l.join(",")).join("\r\n");
}

/** «contactos-2026-12-31.xlsx». */
export function contactExportFileName(ext: "xlsx" | "csv", now: Date = new Date()): string {
  return `contactos-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.${ext}`;
}
