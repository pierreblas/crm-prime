/**
 * Copia de los datos de la empresa (Ajustes › Copia de tus datos). Las tablas
 * tienen que leerse como una persona espera —un chat detrás de otro, con
 * palabras y no códigos— y abrirse bien en Excel; y nada de lo que escribe un
 * cliente puede colarse como fórmula.
 *
 *   npm run test:accountexport --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { readSheet } from "read-excel-file/node";
import {
  accountExportFileName,
  accountExportReadme,
  buildXlsx,
  dealEventsExportTable,
  dealsExportTable,
  exportTableCsv,
  knowledgeDocFile,
  messagesExportTable,
  notesExportTable,
  parseCsv,
  safeFileName,
  sortMessagesForExport,
  uniqueFileNames,
  zipCrc32,
  zipFiles,
  type ExportDeal,
  type ExportDealEvent,
  type ExportMessage,
} from "@crm/shared";

function msg(over: Partial<ExportMessage> & { id: string; conversationId: string; at: string }): ExportMessage {
  return {
    contactName: "Ana",
    contactPhone: "+51987654321",
    channel: "whatsapp",
    line: null,
    author: "contact",
    type: "text",
    text: "hola",
    attachment: "none",
    transcript: null,
    detail: null,
    status: null,
    ...over,
  };
}

function deal(over: Partial<ExportDeal> & { id: string }): ExportDeal {
  return {
    title: "Ventana 1x1",
    contactName: "Ana",
    contactPhone: "+51987654321",
    pipeline: "Ventas",
    stage: "Nuevo",
    state: "open",
    value: null,
    currency: "USD",
    owner: null,
    createdAt: "2026-11-07T15:30:00.000Z",
    closedAt: null,
    lostReason: null,
    fields: {},
    ...over,
  };
}

const headers = (t: { columns: { header: string }[] }) => t.columns.map((c) => c.header);

function unzip(bytes: Uint8Array): { name: string; data: Buffer; crc: number }[] {
  const buf = Buffer.from(bytes);
  const out: { name: string; data: Buffer; crc: number }[] = [];
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    const method = buf.readUInt16LE(at + 8);
    const crc = buf.readUInt32LE(at + 14);
    const packed = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const extraLen = buf.readUInt16LE(at + 28);
    const name = buf.subarray(at + 30, at + 30 + nameLen).toString("utf8");
    const raw = buf.subarray(at + 30 + nameLen + extraLen, at + 30 + nameLen + extraLen + packed);
    out.push({ name, data: method === 8 ? inflateRawSync(raw) : Buffer.from(raw), crc });
    at += 30 + nameLen + extraLen + packed;
  }
  return out;
}

test("los mensajes salen un chat detrás de otro, y cada chat en orden", () => {
  const sorted = sortMessagesForExport([
    msg({ id: "m4", conversationId: "b", at: "2026-11-02T10:00:00.000Z" }),
    msg({ id: "m1", conversationId: "a", at: "2026-11-01T10:00:00.000Z" }),
    msg({ id: "m5", conversationId: "a", at: "2026-11-03T10:00:00.000Z" }),
    msg({ id: "m3", conversationId: "b", at: "2026-11-01T12:00:00.000Z" }),
    // Mismo instante: decide el id, para que el archivo salga igual cada vez.
    msg({ id: "m2b", conversationId: "a", at: "2026-11-01T10:00:05.000Z" }),
    msg({ id: "m2a", conversationId: "a", at: "2026-11-01T10:00:05.000Z" }),
  ]);
  assert.deepEqual(sorted.map((m) => m.id), ["m1", "m2a", "m2b", "m5", "m3", "m4"]);
});

test("conversaciones: palabras y no códigos, y el teléfono solo si lo hay", () => {
  const t = messagesExportTable([
    msg({ id: "1", conversationId: "a", at: "2026-11-01T10:00:00.000Z", text: "Hola" }),
    msg({ id: "2", conversationId: "a", at: "2026-11-01T10:01:00.000Z", author: "ai", text: "¡Hola Ana!", status: "read" }),
    msg({ id: "3", conversationId: "a", at: "2026-11-01T10:02:00.000Z", author: "human", type: "document", text: null, attachment: "purged", status: "failed" }),
    msg({ id: "4", conversationId: "b", at: "2026-11-01T11:00:00.000Z", contactName: "Tienda", contactPhone: "IG.998877", channel: "instagram", type: "image", attachment: "stored" }),
  ]);
  assert.deepEqual(headers(t), ["Fecha y hora", "Contacto", "Teléfono", "Canal", "Quién", "Tipo", "Mensaje", "Adjunto", "Estado", "Código del chat"]);
  assert.ok(t.rows[0]![0] instanceof Date);
  assert.deepEqual(t.rows[0]!.slice(1), ["Ana", "+51987654321", "WhatsApp", "Cliente", "Texto", "Hola", "", "", "a"]);
  assert.deepEqual(t.rows[1]!.slice(4), ["Agente de IA", "Texto", "¡Hola Ana!", "", "Leído", "a"]);
  assert.deepEqual(t.rows[2]!.slice(4), ["Equipo", "Documento", "", "Borrado por antigüedad", "No se envió", "a"]);
  // Quien escribe por Instagram no tiene teléfono: la celda va vacía, no «IG.998877».
  assert.deepEqual(t.rows[3]!.slice(1, 9), ["Tienda", "", "Instagram", "Cliente", "Imagen", "hola", "Sí", ""]);
  assert.deepEqual(t.phoneColumns, [2]);
});

test("conversaciones: las columnas de número, transcripción y detalle solo salen si alguien las usa", () => {
  const t = messagesExportTable([
    msg({ id: "1", conversationId: "a", at: "2026-11-01T10:00:00.000Z", line: "+51 999 111 222", transcript: "Dice que llega mañana", detail: "Compartió un contacto" }),
  ]);
  assert.deepEqual(headers(t), [
    "Fecha y hora", "Contacto", "Teléfono", "Canal", "Número o página", "Quién", "Tipo", "Mensaje", "Adjunto",
    "Lo que decía el adjunto", "Detalle", "Estado", "Código del chat",
  ]);
  assert.equal(t.rows[0]![4], "+51 999 111 222");
  assert.equal(t.rows[0]![9], "Dice que llega mañana");
  assert.equal(t.rows[0]![10], "Compartió un contacto");
});

test("notas: de la más antigua a la más nueva, con quién la escribió", () => {
  const t = notesExportTable([
    { id: "n2", conversationId: "a", at: "2026-11-02T10:00:00.000Z", contactName: "Ana", contactPhone: "+51987654321", author: "Luis", body: "Llamar el lunes" },
    { id: "n1", conversationId: "b", at: "2026-11-01T10:00:00.000Z", contactName: null, contactPhone: "FB.123", author: null, body: "Pidió presupuesto" },
  ]);
  assert.deepEqual(headers(t), ["Fecha y hora", "Contacto", "Teléfono", "Escrita por", "Nota", "Código del chat"]);
  assert.deepEqual(t.rows.map((r) => r.slice(1)), [
    ["", "", "", "Pidió presupuesto", "b"],
    ["Ana", "+51987654321", "Luis", "Llamar el lunes", "a"],
  ]);
});

test("oportunidades: situación en palabras, valor como número y los campos del lead con su nombre", () => {
  const t = dealsExportTable(
    [
      deal({ id: "d2", createdAt: "2026-11-08T10:00:00.000Z", state: "lost", stage: "Perdido", lostReason: "Precio", closedAt: "2026-11-09T10:00:00.000Z", fields: { curso: "Power BI", utm_x: "abc" } }),
      deal({ id: "d1", createdAt: "2026-11-07T10:00:00.000Z", state: "won", stage: "Ganado", value: 1250.5, owner: "Luis", fields: { curso: "Excel" } }),
      deal({ id: "d3", createdAt: "2026-11-09T10:00:00.000Z", state: "discarded" }),
    ],
    [
      { key: "curso", label: "Curso" },
      { key: "sin_uso", label: "Nadie lo llenó" },
    ],
  );
  assert.deepEqual(headers(t), [
    "Oportunidad", "Contacto", "Teléfono", "Embudo", "Etapa", "Situación", "Valor", "Moneda", "Vendedor", "Creada", "Cerrada",
    "Motivo de pérdida", "Curso", "utm_x", "Código",
  ]);
  // De la más antigua a la más nueva.
  assert.deepEqual(t.rows.map((r) => r.at(-1)), ["d1", "d2", "d3"]);
  const [won, lost, discarded] = t.rows;
  assert.deepEqual([won![5], won![6], won![8], won![12], won![13]], ["Ganada", 1250.5, "Luis", "Excel", ""]);
  assert.deepEqual([lost![5], lost![6], lost![11], lost![12], lost![13]], ["Perdida", null, "Precio", "Power BI", "abc"]);
  assert.ok(lost![10] instanceof Date);
  assert.equal(discarded![5], "Descartada");
});

test("oportunidades: un campo del lead que se llama como una columna fija no la pisa", () => {
  const t = dealsExportTable([deal({ id: "d1", fields: { etapa: "la del formulario", valor: "alto" } })], [{ key: "etapa", label: "Etapa" }]);
  const h = headers(t);
  assert.equal(new Set(h.map((x) => x.toLowerCase())).size, h.length, "ningún título repetido");
  assert.ok(h.includes("Etapa (etapa)"));
  assert.ok(h.includes("valor (valor)"));
});

test("historial: lo que pasó, dicho como en la ficha de la oportunidad", () => {
  const e = (over: Partial<ExportDealEvent> & { id: string; kind: string }): ExportDealEvent => ({
    dealId: "d1", dealTitle: "Ventana 1x1", at: "2026-11-07T15:30:00.000Z", fromStage: null, toStage: null, actor: "Ana", detail: null, ...over,
  });
  const t = dealEventsExportTable([
    e({ id: "3", kind: "lost_reason", at: "2026-11-09T10:00:00.000Z", detail: "Precio" }),
    e({ id: "1", kind: "created", at: "2026-11-07T10:00:00.000Z", toStage: "Nuevo", actor: "Entrada desde WhatsApp" }),
    e({ id: "2", kind: "stage", at: "2026-11-08T10:00:00.000Z", fromStage: "Nuevo", toStage: "Cotizado", actor: "Agente de IA" }),
    e({ id: "4", kind: "owner", at: "2026-11-10T10:00:00.000Z", detail: "sin vendedor → Luis" }),
  ]);
  assert.deepEqual(headers(t), ["Fecha y hora", "Oportunidad", "Qué pasó", "Quién", "Código"]);
  assert.deepEqual(t.rows.map((r) => [r[2], r[3]]), [
    ["Creada en Nuevo", "Entrada desde WhatsApp"],
    ["Nuevo → Cotizado", "Agente de IA"],
    ["Motivo de pérdida: Precio", "Ana"],
    ["Vendedor: sin vendedor → Luis", "Ana"],
  ]);
});

test("CSV: lo que parece fórmula va como texto, el teléfono conserva su «+», y los números no llevan comillas", () => {
  const t = messagesExportTable([
    msg({ id: "1", conversationId: "a", at: "2026-11-01T10:00:00.000Z", contactName: "=SUM(1;2)", text: '=HYPERLINK("https://malo.test")' }),
    msg({ id: "2", conversationId: "a", at: "2026-11-01T10:01:00.000Z", text: "-ok, mañana\nte escribo", contactPhone: "+5491155550001" }),
    msg({ id: "3", conversationId: "a", at: "2026-11-01T10:02:00.000Z", text: "+51 no es un teléfono, es texto" }),
  ]);
  const csv = exportTableCsv(t);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  // Con la coma fijada: el texto de un mensaje puede traer «;» y no debe confundir al lector.
  const { headers: head, rows } = parseCsv(csv, ",");
  assert.deepEqual(head, headers(t));
  assert.equal(rows.length, 3);
  assert.match(rows[0]![0]!, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, "la fecha lleva segundos");
  assert.equal(rows[0]![1], "'=SUM(1;2)");
  assert.equal(rows[0]![6], `'=HYPERLINK("https://malo.test")`);
  assert.equal(rows[1]![2], "+5491155550001");
  assert.equal(rows[1]![6], "'-ok, mañana\nte escribo");
  assert.equal(rows[2]![6], "'+51 no es un teléfono, es texto");

  const money = exportTableCsv(dealsExportTable([deal({ id: "d1", value: 1250.5 })], []));
  assert.ok(money.includes(",1250.5,USD,"));
});

test("Excel: cada tabla se abre y trae lo mismo, con emojis y saltos de línea", async () => {
  const t = messagesExportTable([
    msg({ id: "1", conversationId: "a", at: "2026-11-01T10:00:00.000Z", contactName: "Zoe 🌮 Ñandú <b>&</b>", text: "línea 1\nlínea 2 \u0007" }),
    msg({ id: "2", conversationId: "a", at: "2026-11-01T10:01:00.000Z", author: "ai", text: "=1+1", status: "delivered" }),
  ]);
  const bytes = await buildXlsx({ name: "Conversaciones", columns: t.columns, rows: t.rows });
  const sheet = (await readSheet(Buffer.from(bytes), 1)) as unknown[][];
  assert.deepEqual(sheet[0], headers(t));
  assert.equal(sheet[1]![1], "Zoe 🌮 Ñandú <b>&</b>");
  assert.equal(String(sheet[1]![6]).startsWith("línea 1\nlínea 2"), true);
  assert.equal(sheet[1]![2], "+51987654321", "el teléfono sigue siendo texto");
  assert.equal(sheet[2]![6], "=1+1", "el texto no se vuelve fórmula");
  assert.equal(sheet[2]![8], "Entregado");

  const deals = dealsExportTable([deal({ id: "d1", value: 1250.5 })], []);
  const dealSheet = (await readSheet(Buffer.from(await buildXlsx({ name: "Oportunidades", columns: deals.columns, rows: deals.rows })), 1)) as unknown[][];
  assert.equal(dealSheet[1]![6], 1250.5, "el valor es un número, para poder sumarlo");
});

test("documentos de conocimiento: un archivo de texto por documento, con nombre que vale en cualquier sistema", () => {
  const f = knowledgeDocFile({ id: "k1", title: 'Precios: "2027" <v2> / final?', source: "precios.pdf", active: false, createdAt: "2026-11-07T15:30:00.000Z", content: "Ventana: USD 120\nPuerta: USD 300" }, 0);
  assert.equal(f.name, "01 - Precios 2027 v2 final.txt");
  assert.equal(f.content.charCodeAt(0), 0xfeff);
  assert.ok(f.content.includes("Título: Precios: \"2027\" <v2> / final?\r\nOrigen: precios.pdf\r\n"));
  assert.ok(f.content.includes("En uso: no"));
  assert.ok(f.content.endsWith("Ventana: USD 120\r\nPuerta: USD 300\r\n"));
  assert.equal(knowledgeDocFile({ id: "k2", title: "...", source: null, active: true, createdAt: "", content: "x" }, 11).name, "12 - documento.txt");
  assert.equal(safeFileName("  CON\u0000trol\tde   espacios.  "), "CON trol de espacios");
});

test("dos archivos no se llaman igual dentro de la copia", () => {
  assert.deepEqual(uniqueFileNames(["flujo-bienvenida.json", "flujo-ventas.json", "Flujo-Bienvenida.json", "flujo-bienvenida.json"]), [
    "flujo-bienvenida.json",
    "flujo-ventas.json",
    "Flujo-Bienvenida (2).json",
    "flujo-bienvenida (3).json",
  ]);
});

test("el LÉEME dice de quién es, qué trae y los identificadores de WhatsApp; nunca un token", () => {
  const text = accountExportReadme({
    company: "Inmobiliaria Andes",
    now: new Date(2027, 0, 1, 18, 5),
    timeZone: "America/Lima",
    entries: [
      { file: "contactos.xlsx", what: "36 contactos." },
      { file: "conversaciones.xlsx", what: "139 mensajes." },
    ],
    numbers: [
      { display: "+51 999 111 222", label: "Ventas", phoneNumberId: "123456789012345", accountId: "9988776655443322", mode: "coexistence", active: true },
      { display: null, label: null, phoneNumberId: "555", accountId: null, mode: "api", active: false },
    ],
    notes: ["Archivos adjuntos: no van en esta copia."],
  });
  assert.equal(text.charCodeAt(0), 0xfeff);
  assert.ok(text.includes("Copia de los datos de Inmobiliaria Andes en Driony\r\n"));
  assert.ok(text.includes("Fecha de corte: 2027-01-01 18:05 (America/Lima)"));
  assert.ok(text.includes("  contactos.xlsx        36 contactos."));
  assert.ok(text.includes("  conversaciones.xlsx   139 mensajes."));
  assert.ok(text.includes("  +51 999 111 222 · Ventas\r\n    Identificador del número: 123456789012345\r\n    Identificador de la cuenta de WhatsApp Business: 9988776655443322\r\n    Conexión: coexistencia"));
  assert.ok(text.includes("  (sin número visible) · desconectado\r\n    Identificador del número: 555\r\n    Identificador de la cuenta de WhatsApp Business: (no registrado)\r\n    Conexión: solo API"));
  assert.ok(text.includes("Archivos adjuntos: no van en esta copia."));
  assert.ok(text.includes("no contiene contraseñas, tokens ni claves"));

  const none = accountExportReadme({ company: "", now: new Date(2027, 0, 1), timeZone: "", entries: [], numbers: [], notes: [] });
  assert.ok(none.includes("Copia de los datos de tu empresa en Driony"));
  assert.ok(none.includes("Números de WhatsApp conectados:\r\n  (ninguno)"));
  // Si no se pudieron leer los números, el LÉEME no dice nada de ellos.
  assert.equal(accountExportReadme({ company: "A", now: new Date(), timeZone: "", entries: [], numbers: null, notes: [] }).includes("Números de WhatsApp"), false);
});

test("la copia es un ZIP válido, con carpetas y nombres con tildes", async () => {
  const enc = new TextEncoder();
  const t = notesExportTable([{ id: "n1", conversationId: "a", at: "2026-11-01T10:00:00.000Z", contactName: "Ana", contactPhone: "+51987654321", author: "Luis", body: "Nota" }]);
  const zip = await zipFiles([
    { name: "LEEME.txt", data: enc.encode("hola") },
    { name: "notas.xlsx", data: await buildXlsx({ name: "Notas", columns: t.columns, rows: t.rows }) },
    { name: "documentos/01 - Catálogo de ñandúes.txt", data: enc.encode("texto ".repeat(500)) },
    { name: "flujos/flujo-bienvenida.json", data: enc.encode('{"driony":"flujo"}') },
  ]);
  const entries = unzip(zip);
  assert.deepEqual(entries.map((e) => e.name), ["LEEME.txt", "notas.xlsx", "documentos/01 - Catálogo de ñandúes.txt", "flujos/flujo-bienvenida.json"]);
  for (const e of entries) assert.equal(zipCrc32(e.data), e.crc, `suma de comprobación de ${e.name}`);
  // El Excel de dentro sigue siendo un Excel.
  const sheet = (await readSheet(entries[1]!.data, 1)) as unknown[][];
  assert.equal(sheet[1]![4], "Nota");
  assert.equal(accountExportFileName(new Date(2027, 0, 1)), "copia-driony-2027-01-01.zip");
});
