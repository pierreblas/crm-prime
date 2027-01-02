// La copia de los datos de una empresa (Ajustes › Copia de tus datos): lo que
// el administrador se descarga para guardarlo o llevárselo. Contactos ya
// tenía su archivo (contact-export.ts); aquí van las conversaciones, las
// notas, las oportunidades con su historial y los documentos de conocimiento.
//
// El servidor entrega cada cosa por tramos y el navegador arma los archivos,
// igual que con los contactos.

import { isDialable, isSupportId, isWaUserId, socialChannelOf } from "./phone.js";

/** Filas por petición. Los mensajes son cortos: mil caben de sobra en una respuesta. */
export const ACCOUNT_EXPORT_PAGE_SIZE = 1000;

/** Documentos de conocimiento por petición: cada uno puede traer cientos de miles de letras. */
export const ACCOUNT_EXPORT_DOCS_PAGE_SIZE = 20;

/**
 * Mensajes por archivo. Una hoja de Excel admite poco más de un millón de
 * filas y el navegador arma el archivo en memoria: las conversaciones de una
 * cuenta grande salen en varios archivos, por fechas.
 */
export const ACCOUNT_EXPORT_PART_ROWS = 100_000;

export const accountExportKinds = ["messages", "notes", "deals", "deal-events", "knowledge"] as const;
export type AccountExportKind = (typeof accountExportKinds)[number];

/** Un tramo de cualquiera de las listas. */
export interface AccountExportPage<T> {
  items: T[];
  /** Con qué pedir el tramo siguiente; null si este era el último. */
  next: string | null;
  /** Cuántas filas hay en total. Solo viene en el primer tramo. */
  total: number | null;
}

/** Lo que hay para copiar: se enseña antes de empezar. */
export interface AccountExportSummary {
  company: string;
  contacts: number;
  conversations: number;
  messages: number;
  notes: number;
  deals: number;
  dealEvents: number;
  knowledgeDocs: number;
  flows: number;
}

/** Un mensaje de un chat. */
export interface ExportMessage {
  id: string;
  conversationId: string;
  at: string;
  contactName: string | null;
  contactPhone: string;
  /** whatsapp | messenger | instagram | tiktok */
  channel: string;
  /** El número o la página de la empresa por donde entró el chat. */
  line: string | null;
  author: "contact" | "human" | "ai";
  /** text | image | document | audio | video | sticker | location | template */
  type: string;
  text: string | null;
  attachment: "none" | "stored" | "purged";
  /** Lo que Driony entendió de un audio o una imagen. */
  transcript: string | null;
  /** Lo que Driony explica de un mensaje sin texto (contacto compartido, ubicación…). */
  detail: string | null;
  /** queued | sent | delivered | read | failed. Null en lo que escribió el contacto. */
  status: string | null;
}

/** Una nota interna de un chat. */
export interface ExportNote {
  id: string;
  conversationId: string;
  at: string;
  contactName: string | null;
  contactPhone: string;
  author: string | null;
  body: string;
}

/** Una oportunidad. */
export interface ExportDeal {
  id: string;
  title: string;
  contactName: string | null;
  contactPhone: string;
  pipeline: string;
  stage: string;
  state: "open" | "won" | "lost" | "discarded";
  value: number | null;
  currency: string;
  owner: string | null;
  createdAt: string;
  closedAt: string | null;
  lostReason: string | null;
  /** Los campos del lead, por clave. */
  fields: Record<string, string>;
}

/** Un movimiento del historial de una oportunidad. */
export interface ExportDealEvent {
  id: string;
  dealId: string;
  dealTitle: string;
  at: string;
  /** created | stage | owner | discarded | restored | lost_reason | value | booking | quote | form */
  kind: string;
  fromStage: string | null;
  toStage: string | null;
  /** Ya resuelto: «Ana», «Agente de IA», «Flujo «Bienvenida»». */
  actor: string;
  detail: string | null;
}

/** Un documento de conocimiento, con su texto. */
export interface ExportKnowledgeDoc {
  id: string;
  title: string;
  source: string | null;
  active: boolean;
  createdAt: string;
  content: string;
}

export type ExportCell = string | number | Date | null;

export interface ExportTable {
  columns: { header: string; width: number }[];
  rows: ExportCell[][];
  /** Columnas con teléfonos: en CSV su «+» no se toma por fórmula. */
  phoneColumns: number[];
}

const dateOf = (iso: string | null): Date | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** El teléfono si lo hay; quien escribe por una red social no tiene. */
const phoneOf = (phone: string) => (isDialable(phone) ? phone : "");

const CHANNELS: Record<string, string> = {
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  instagram: "Instagram",
  tiktok: "TikTok",
};

/** Por dónde escribe: el canal del chat o, si falta, lo que diga el identificador del contacto. */
function channelLabel(channel: string, phone: string): string {
  if (isSupportId(phone)) return "Chat de soporte";
  if (CHANNELS[channel]) return CHANNELS[channel]!;
  const social = socialChannelOf(phone);
  if (social) return CHANNELS[social] ?? "";
  return isWaUserId(phone) || isDialable(phone) ? "WhatsApp" : channel;
}

const AUTHORS: Record<ExportMessage["author"], string> = { contact: "Cliente", human: "Equipo", ai: "Agente de IA" };
const TYPES: Record<string, string> = {
  text: "Texto",
  image: "Imagen",
  document: "Documento",
  audio: "Audio",
  video: "Video",
  sticker: "Sticker",
  location: "Ubicación",
  template: "Plantilla",
};
const STATUSES: Record<string, string> = {
  queued: "En cola",
  sent: "Enviado",
  delivered: "Entregado",
  read: "Leído",
  failed: "No se envió",
};
const ATTACHMENTS: Record<ExportMessage["attachment"], string> = { none: "", stored: "Sí", purged: "Borrado por antigüedad" };

/**
 * Los mensajes como se leen: un chat detrás de otro (primero el que empezó
 * antes) y, dentro de cada uno, por orden de llegada.
 */
export function sortMessagesForExport<T extends Pick<ExportMessage, "id" | "conversationId" | "at">>(items: ReadonlyArray<T>): T[] {
  const first = new Map<string, string>();
  for (const m of items) {
    const seen = first.get(m.conversationId);
    if (seen === undefined || m.at < seen) first.set(m.conversationId, m.at);
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...items].sort(
    (a, b) =>
      cmp(first.get(a.conversationId)!, first.get(b.conversationId)!) ||
      cmp(a.conversationId, b.conversationId) ||
      cmp(a.at, b.at) ||
      cmp(a.id, b.id),
  );
}

/** Conversaciones: un mensaje por fila. */
export function messagesExportTable(items: ReadonlyArray<ExportMessage>): ExportTable {
  const withLine = items.some((m) => m.line);
  const withTranscript = items.some((m) => m.transcript);
  const withDetail = items.some((m) => m.detail);
  const columns = [
    { header: "Fecha y hora", width: 18 },
    { header: "Contacto", width: 26 },
    { header: "Teléfono", width: 18 },
    { header: "Canal", width: 14 },
    ...(withLine ? [{ header: "Número o página", width: 20 }] : []),
    { header: "Quién", width: 14 },
    { header: "Tipo", width: 12 },
    { header: "Mensaje", width: 70 },
    { header: "Adjunto", width: 22 },
    ...(withTranscript ? [{ header: "Lo que decía el adjunto", width: 50 }] : []),
    ...(withDetail ? [{ header: "Detalle", width: 40 }] : []),
    { header: "Estado", width: 14 },
    { header: "Código del chat", width: 28 },
  ];
  const rows = items.map((m): ExportCell[] => [
    dateOf(m.at),
    m.contactName ?? "",
    phoneOf(m.contactPhone),
    channelLabel(m.channel, m.contactPhone),
    ...(withLine ? [m.line ?? ""] : []),
    AUTHORS[m.author] ?? "",
    TYPES[m.type] ?? m.type,
    m.text ?? "",
    ATTACHMENTS[m.attachment] ?? "",
    ...(withTranscript ? [m.transcript ?? ""] : []),
    ...(withDetail ? [m.detail ?? ""] : []),
    m.status ? (STATUSES[m.status] ?? m.status) : "",
    m.conversationId,
  ]);
  return { columns, rows, phoneColumns: [2] };
}

/** Notas internas de los chats, de la más antigua a la más nueva. */
export function notesExportTable(items: ReadonlyArray<ExportNote>): ExportTable {
  const sorted = [...items].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
  return {
    columns: [
      { header: "Fecha y hora", width: 18 },
      { header: "Contacto", width: 26 },
      { header: "Teléfono", width: 18 },
      { header: "Escrita por", width: 22 },
      { header: "Nota", width: 70 },
      { header: "Código del chat", width: 28 },
    ],
    rows: sorted.map((n): ExportCell[] => [dateOf(n.at), n.contactName ?? "", phoneOf(n.contactPhone), n.author ?? "", n.body, n.conversationId]),
    phoneColumns: [2],
  };
}

const DEAL_STATES: Record<ExportDeal["state"], string> = { open: "Abierta", won: "Ganada", lost: "Perdida", discarded: "Descartada" };

const norm = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/**
 * Oportunidades: una por fila, de la más antigua a la más nueva. `fields` son
 * los campos del lead definidos, en su orden; lo que alguna traiga sin campo
 * definido sale también, con su clave como título.
 */
export function dealsExportTable(items: ReadonlyArray<ExportDeal>, fields: ReadonlyArray<{ key: string; label: string }>): ExportTable {
  const sorted = [...items].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
  const known = new Set(fields.map((f) => f.key));
  const loose: string[] = [];
  for (const d of sorted) {
    for (const [k, v] of Object.entries(d.fields)) {
      if (v && !known.has(k)) {
        known.add(k);
        loose.push(k);
      }
    }
  }
  loose.sort((a, b) => a.localeCompare(b));
  const fieldCols = [...fields.filter((f) => sorted.some((d) => d.fields[f.key])), ...loose.map((k) => ({ key: k, label: k }))];
  const withLost = sorted.some((d) => d.lostReason);

  const fixed = ["Oportunidad", "Contacto", "Teléfono", "Embudo", "Etapa", "Situación", "Valor", "Moneda", "Vendedor", "Creada", "Cerrada", "Motivo de pérdida", "Código"];
  const used = new Set(fixed.map(norm));
  const fieldHeader = (f: { key: string; label: string }): string => {
    let h = f.label.trim() || f.key;
    if (used.has(norm(h))) h = `${h} (${f.key})`;
    for (let i = 2; used.has(norm(h)); i++) h = `${f.label.trim() || f.key} (${f.key}) ${i}`;
    used.add(norm(h));
    return h;
  };

  const columns = [
    { header: "Oportunidad", width: 30 },
    { header: "Contacto", width: 26 },
    { header: "Teléfono", width: 18 },
    { header: "Embudo", width: 20 },
    { header: "Etapa", width: 20 },
    { header: "Situación", width: 14 },
    { header: "Valor", width: 12 },
    { header: "Moneda", width: 10 },
    { header: "Vendedor", width: 22 },
    { header: "Creada", width: 18 },
    { header: "Cerrada", width: 18 },
    ...(withLost ? [{ header: "Motivo de pérdida", width: 26 }] : []),
    ...fieldCols.map((f) => ({ header: fieldHeader(f), width: 22 })),
    { header: "Código", width: 28 },
  ];
  const rows = sorted.map((d): ExportCell[] => [
    d.title,
    d.contactName ?? "",
    phoneOf(d.contactPhone),
    d.pipeline,
    d.stage,
    DEAL_STATES[d.state] ?? "",
    d.value,
    d.currency,
    d.owner ?? "",
    dateOf(d.createdAt),
    dateOf(d.closedAt),
    ...(withLost ? [d.lostReason ?? ""] : []),
    ...fieldCols.map((f) => d.fields[f.key] ?? ""),
    d.id,
  ]);
  return { columns, rows, phoneColumns: [2] };
}

/** Lo que pasó, dicho como en la ficha de la oportunidad. */
function dealEventText(e: ExportDealEvent): string {
  switch (e.kind) {
    case "created":
      return `Creada en ${e.toStage ?? "una etapa"}`;
    case "stage":
      return `${e.fromStage ?? "?"} → ${e.toStage ?? "?"}`;
    case "owner":
      return `Vendedor: ${e.detail ?? ""}`;
    case "discarded":
      return e.detail ? `Descartada · ${e.detail}` : "Descartada";
    case "restored":
      return "Restaurada";
    case "lost_reason":
      return `Motivo de pérdida: ${e.detail ?? ""}`;
    case "value":
      return `Valor: ${e.detail ?? ""}`;
    case "booking":
      return e.detail ?? "Cita";
    case "form":
      return e.detail ? `Llenó el formulario ${e.detail}` : "Llenó un formulario";
    default:
      return e.detail ?? e.kind;
  }
}

/** Historial de las oportunidades: un movimiento por fila, en el orden en que pasaron. */
export function dealEventsExportTable(items: ReadonlyArray<ExportDealEvent>): ExportTable {
  const sorted = [...items].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
  return {
    columns: [
      { header: "Fecha y hora", width: 18 },
      { header: "Oportunidad", width: 30 },
      { header: "Qué pasó", width: 44 },
      { header: "Quién", width: 26 },
      { header: "Código", width: 28 },
    ],
    rows: sorted.map((e): ExportCell[] => [dateOf(e.at), e.dealTitle, dealEventText(e), e.actor, e.dealId]),
    phoneColumns: [],
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 2026-12-31 18:30:05, con la hora del reloj de quien exporta. */
function dateTimeText(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Una tabla como CSV (UTF-8 con marca, separado por comas). Lo que Excel
 * tomaría por fórmula («=», «+», «-», «@») se guarda como texto con un
 * apóstrofo delante: los mensajes los escribe cualquiera. Los teléfonos no:
 * «+51987654321» tiene que seguir siendo un teléfono.
 */
export function exportTableCsv(table: ExportTable): string {
  const phones = new Set(table.phoneColumns);
  const cell = (v: ExportCell, col: number): string => {
    if (v == null) return "";
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
    let s = v instanceof Date ? dateTimeText(v) : v;
    const isPhone = phones.has(col) && /^\+\d{6,20}$/.test(s);
    if (!isPhone && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",;\t\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [table.columns.map((c) => cell(c.header, -1)), ...table.rows.map((r) => r.map(cell))];
  return "\uFEFF" + lines.map((l) => l.join(",")).join("\r\n");
}

/** Un nombre de archivo que vale en Windows, Mac y Linux. */
export function safeFileName(name: string, fallback = "sin-nombre"): string {
  const clean = name
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 80)
    .trim();
  return clean || fallback;
}

/**
 * Un documento de conocimiento como archivo de texto: en una celda de Excel
 * no cabe (tope de 32.767 caracteres) y así se puede volver a subir tal cual.
 */
export function knowledgeDocFile(doc: ExportKnowledgeDoc, index: number): { name: string; content: string } {
  const created = dateOf(doc.createdAt);
  const head = [
    `Título: ${doc.title}`,
    doc.source ? `Origen: ${doc.source}` : null,
    created ? `Creado: ${dateTimeText(created).slice(0, 16)}` : null,
    doc.active ? null : "En uso: no",
  ].filter(Boolean);
  return {
    name: `${pad(index + 1)} - ${safeFileName(doc.title, "documento")}.txt`,
    content: `\uFEFF${head.join("\r\n")}\r\n\r\n${doc.content.replace(/\r?\n/g, "\r\n")}\r\n`,
  };
}

/** Para que dos archivos de la copia no se llamen igual (dos flujos «Bienvenida»). */
export function uniqueFileNames(names: ReadonlyArray<string>): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let candidate = name;
    for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${base} (${i})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** «copia-driony-2026-12-31.zip». */
export function accountExportFileName(now: Date = new Date()): string {
  return `copia-driony-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.zip`;
}

/** Lo que cuenta el LÉEME de cada archivo de la copia. */
export interface AccountExportReadmeEntry {
  file: string;
  what: string;
}

/** Un número de WhatsApp conectado, para el LÉEME. */
export interface AccountExportNumber {
  display: string | null;
  label: string | null;
  phoneNumberId: string;
  accountId: string | null;
  mode: string;
  active: boolean;
}

/**
 * El LÉEME de la copia: de quién es, cuándo se sacó, qué trae cada archivo y
 * los identificadores de WhatsApp (en texto: Excel redondea números tan largos).
 */
export function accountExportReadme(input: {
  company: string;
  now: Date;
  timeZone: string;
  entries: ReadonlyArray<AccountExportReadmeEntry>;
  numbers: ReadonlyArray<AccountExportNumber> | null;
  notes: ReadonlyArray<string>;
}): string {
  const width = Math.max(0, ...input.entries.map((e) => e.file.length)) + 3;
  const lines: string[] = [
    `Copia de los datos de ${input.company || "tu empresa"} en Driony`,
    `Fecha de corte: ${dateTimeText(input.now).slice(0, 16)}${input.timeZone ? ` (${input.timeZone})` : ""}`,
    "Las horas de los archivos son las de ese mismo reloj.",
    "",
    "Qué trae:",
    ...input.entries.map((e) => `  ${e.file.padEnd(width)}${e.what}`),
    "",
    "La columna «Código del chat» (y «Código» en las oportunidades) es la misma",
    "en todos los archivos: sirve para juntar los mensajes, las notas y el",
    "historial de cada una.",
  ];
  if (input.notes.length) lines.push("", ...input.notes);
  if (input.numbers) {
    lines.push("", "Números de WhatsApp conectados:");
    if (!input.numbers.length) lines.push("  (ninguno)");
    for (const n of input.numbers) {
      lines.push(
        `  ${n.display ?? "(sin número visible)"}${n.label ? ` · ${n.label}` : ""}${n.active ? "" : " · desconectado"}`,
        `    Identificador del número: ${n.phoneNumberId}`,
        `    Identificador de la cuenta de WhatsApp Business: ${n.accountId ?? "(no registrado)"}`,
        `    Conexión: ${n.mode === "coexistence" ? "coexistencia (sigue funcionando la app del celular)" : "solo API"}`,
      );
    }
  }
  lines.push("", "Esta copia no contiene contraseñas, tokens ni claves de acceso.", "Lleva datos personales de tus clientes: guárdala en un lugar seguro.");
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
