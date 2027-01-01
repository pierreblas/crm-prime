/**
 * Exportar contactos. El archivo tiene que abrirse en Excel y poder volver a
 * subirse por «Importar» sin perder nada: mismo teléfono, nombre, etiquetas,
 * fuente y campos. Y las columnas informativas («Creado», «Llegó por»…) no
 * deben convertirse en campos nuevos al importar.
 *
 *   npm run test:contactexport --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { readSheet } from "read-excel-file/node";
import {
  buildXlsx,
  columnLetter,
  contactExportCsv,
  contactExportFileName,
  contactExportTable,
  csvToRecords,
  decodeText,
  excelSerial,
  guessContactColumns,
  isContactExportInfoHeader,
  parseCsv,
  sheetToTable,
  sortContactsForExport,
  toContactImportRow,
  xmlText,
  zipCrc32,
  type ContactListItem,
} from "@crm/shared";

function contact(over: Partial<ContactListItem> & { id: string }): ContactListItem {
  return {
    name: null,
    phone: "+51987654321",
    waUsername: null,
    optIn: true,
    lastMessageAt: null,
    createdAt: "2026-11-07T15:30:00.000Z",
    tags: [],
    source: null,
    origin: "whatsapp",
    originDetail: null,
    attribution: { utms: {}, lastUtms: {}, ad: null },
    fields: {},
    country: null,
    currency: null,
    currencyOverride: null,
    ...over,
  };
}

const FIELDS = [
  { key: "ciudad", label: "Ciudad" },
  { key: "email", label: "Correo electrónico" },
];

const SAMPLE: ContactListItem[] = [
  contact({
    id: "c1",
    name: "Lucía Ramos",
    phone: "+5491122334455",
    // Desordenadas a propósito: en el archivo salen por orden alfabético.
    tags: [{ name: "vip", color: "#0f0" }, { name: "cliente", color: null }],
    source: { id: "s1", name: "Feria 2026", color: null },
    fields: { ciudad: "Córdoba", email: "lucia@ejemplo.test", talla: "M" },
    lastMessageAt: "2026-12-01T10:00:00.000Z",
    country: { code: "AR", name: "Argentina" },
    attribution: { utms: { utm_source: "facebook", utm_campaign: "verano" }, lastUtms: { utm_source: "google" }, ad: { sourceId: "1", headline: "Ventanas a medida", body: null, sourceUrl: null, ctwaClid: null } },
    origin: "ad",
  }),
  contact({ id: "c2", name: "=HYPERLINK(\"https://malo.test\")", phone: "+51987654321", optIn: false, origin: "import" }),
  contact({ id: "c3", name: "Tienda Ana", phone: "IG.1234567890", waUsername: "tienda.ana", origin: "instagram" }),
  contact({ id: "c4", name: "Sin número", phone: "PE.13491208655302741918" }),
];

test("las primeras columnas son las que lee «Importar», y luego los campos", () => {
  const t = contactExportTable(SAMPLE, FIELDS);
  const headers = t.columns.map((c) => c.header);
  assert.deepEqual(headers.slice(0, 7), ["Teléfono", "Nombre", "Etiquetas", "Fuente", "Email", "Ciudad", "talla"]);
  assert.deepEqual(t.rows[0]!.slice(0, 7), ["+5491122334455", "Lucía Ramos", "cliente, vip", "Feria 2026", "lucia@ejemplo.test", "Córdoba", "M"]);
  // Quien escribe por Instagram o con usuario de WhatsApp no tiene teléfono que exportar.
  assert.equal(t.rows[2]![0], "");
  assert.equal(t.rows[3]![0], "");
  const col = (h: string) => headers.indexOf(h);
  assert.equal(t.rows[2]![col("Usuario")], "@tienda.ana");
  assert.equal(t.rows[2]![col("Escribe por")], "Instagram");
  assert.equal(t.rows[3]![col("Escribe por")], "WhatsApp (sin número)");
  assert.equal(t.rows[0]![col("Escribe por")], "");
  assert.equal(t.rows[1]![col("Acepta mensajes")], "No");
  assert.equal(t.rows[0]![col("Llegó por")], "Anuncio");
  assert.equal(t.rows[0]![col("País")], "Argentina");
  assert.equal(t.rows[0]![col("utm_source")], "facebook");
  assert.equal(t.rows[0]![col("utm_source (última)")], "google");
  assert.equal(t.rows[0]![col("Anuncio")], "Ventanas a medida");
  assert.ok(t.rows[0]![col("Creado")] instanceof Date);
  assert.equal(t.rows[1]![col("Último mensaje")], null);
  for (const r of t.rows) assert.equal(r.length, t.columns.length);
});

test("sin datos de ese tipo, la columna no sale", () => {
  const t = contactExportTable([contact({ id: "a", name: "Ana" })], []);
  assert.deepEqual(t.columns.map((c) => c.header), ["Teléfono", "Nombre", "Etiquetas", "Fuente", "Acepta mensajes", "Llegó por", "Creado", "Último mensaje"]);
  // Los campos definidos salen aunque nadie los tenga rellenos: son parte de la ficha.
  assert.ok(contactExportTable([contact({ id: "a" })], FIELDS).columns.some((c) => c.header === "Ciudad"));
  // Sin contactos: solo los títulos.
  assert.equal(contactExportTable([], FIELDS).rows.length, 0);
});

test("ningún título se repite aunque un campo del negocio se llame igual", () => {
  const t = contactExportTable(
    [contact({ id: "a", country: { code: "PE", name: "Perú" }, fields: { pais_envio: "Chile", nombre_2: "x" } })],
    [
      { key: "pais_envio", label: "País" },
      { key: "nombre_2", label: "Nombre" },
      { key: "creado_por", label: "creado" },
    ],
  );
  const headers = t.columns.map((c) => c.header);
  assert.equal(new Set(headers.map((h) => h.toLowerCase())).size, headers.length, headers.join(" | "));
  assert.ok(headers.includes("País"), "el campo del negocio conserva su nombre");
  assert.ok(headers.includes("País (Driony)"));
  assert.ok(headers.includes("Nombre (nombre_2)"));
  assert.ok(headers.includes("Creado (Driony)"));
});

test("las columnas informativas se reconocen al importar; las del negocio no", () => {
  const t = contactExportTable(SAMPLE, FIELDS);
  for (const c of t.columns) assert.equal(isContactExportInfoHeader(c.header), c.info, c.header);
  for (const h of ["creado", "ULTIMO MENSAJE", "País (Driony)", "utm_campaign", "utm_source (última)", " Llegó por "]) assert.ok(isContactExportInfoHeader(h), h);
  for (const h of ["Ciudad", "Email", "Teléfono", "Cumpleaños", "utm"]) assert.ok(!isContactExportInfoHeader(h), h);
});

test("CSV: con marca UTF-8, y lo que Excel tomaría por fórmula va como texto, salvo el teléfono", () => {
  const csv = contactExportCsv(contactExportTable(SAMPLE, FIELDS));
  assert.ok(csv.startsWith("\uFEFFTeléfono,Nombre,Etiquetas,Fuente,"));
  const lines = csv.split("\r\n");
  assert.ok(lines[1]!.startsWith('+5491122334455,Lucía Ramos,"cliente, vip",Feria 2026,'), lines[1]);
  assert.ok(lines[2]!.startsWith(`+51987654321,"'=HYPERLINK(""https://malo.test"")",`), lines[2]);
  assert.match(lines[1]!, /,\d{4}-\d{2}-\d{2} \d{2}:\d{2},\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

function importRows(headers: string[], records: Record<string, string>[]) {
  const columns = guessContactColumns(headers);
  const fixed = new Set(Object.values(columns).filter(Boolean));
  // Lo mismo que propone la ventana de importar: campo por clave, y las informativas fuera.
  const fieldColumns = headers
    .filter((h) => !fixed.has(h) && !isContactExportInfoHeader(h))
    .map((h) => ({ column: h, key: h === "Email" ? "email" : h === "Ciudad" ? "ciudad" : h }));
  return records.map((r, i) => toContactImportRow(r, i + 2, columns, fieldColumns, { defaultDial: null }));
}

test("ida y vuelta por CSV: «Importar» lee lo mismo que se exportó", () => {
  const csv = contactExportCsv(contactExportTable(SAMPLE, FIELDS));
  const table = parseCsv(decodeText(new TextEncoder().encode(csv)));
  const rows = importRows(table.headers, csvToRecords(table));
  assert.deepEqual(rows[0], {
    ok: true,
    value: {
      line: 2,
      phone: "+5491122334455",
      name: "Lucía Ramos",
      tags: ["cliente", "vip"],
      source: "Feria 2026",
      fields: { email: "lucia@ejemplo.test", ciudad: "Córdoba", talla: "M" },
    },
  });
  assert.equal(rows[1]!.ok && rows[1]!.value.phone, "+51987654321");
  // Sin teléfono no se puede importar: se avisa, no se inventa un número.
  assert.deepEqual(rows[2], { ok: false, error: "Sin teléfono" });
});

/** Las entradas de un ZIP, leídas del directorio central. */
function unzip(bytes: Uint8Array): { name: string; data: Buffer; crc: number }[] {
  const buf = Buffer.from(bytes);
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, "falta el final del ZIP");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out: { name: string; data: Buffer; crc: number }[] = [];
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50);
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const packed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const offset = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLen);
    assert.equal(buf.readUInt32LE(offset), 0x04034b50, name);
    const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    const raw = buf.subarray(start, start + packed);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    assert.equal(data.length, size, name);
    out.push({ name, data, crc });
    at += 46 + nameLen;
  }
  return out;
}

test("Excel: el ZIP es válido (suma de comprobación de cada parte) y trae las partes de un libro", async () => {
  assert.equal(zipCrc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const t = contactExportTable(SAMPLE, FIELDS);
  const bytes = await buildXlsx({ name: "Contactos", columns: t.columns, rows: t.rows });
  const entries = unzip(bytes);
  assert.deepEqual(entries.map((e) => e.name), [
    "[Content_Types].xml",
    "_rels/.rels",
    "xl/workbook.xml",
    "xl/_rels/workbook.xml.rels",
    "xl/styles.xml",
    "xl/worksheets/sheet1.xml",
  ]);
  for (const e of entries) assert.equal(zipCrc32(e.data), e.crc, e.name);
  const sheet = entries.at(-1)!.data.toString("utf8");
  // El texto va como texto: nunca como fórmula.
  assert.ok(!sheet.includes("<f>"), "no hay fórmulas");
  assert.ok(sheet.includes('t="inlineStr"'));
  assert.ok(sheet.includes("=HYPERLINK(&quot;https://malo.test&quot;)") || sheet.includes('=HYPERLINK("https://malo.test")'));
});

test("ida y vuelta por Excel: el lector de «Importar» saca lo mismo", async () => {
  const t = contactExportTable(SAMPLE, FIELDS);
  const bytes = await buildXlsx({ name: "Contactos", columns: t.columns, rows: t.rows });
  const table = sheetToTable((await readSheet(Buffer.from(bytes), 1)) as unknown[][]);
  assert.deepEqual(table.headers, t.columns.map((c) => c.header));
  assert.equal(table.rows.length, SAMPLE.length);
  const rows = importRows(table.headers, csvToRecords(table));
  assert.deepEqual(rows[0], {
    ok: true,
    value: {
      line: 2,
      phone: "+5491122334455",
      name: "Lucía Ramos",
      tags: ["cliente", "vip"],
      source: "Feria 2026",
      fields: { email: "lucia@ejemplo.test", ciudad: "Córdoba", talla: "M" },
    },
  });
  // En Excel el nombre raro se queda tal cual: es texto, no hace falta el apóstrofo.
  assert.equal(rows[1]!.ok && rows[1]!.value.name, '=HYPERLINK("https://malo.test")');
  // Las fechas llegan como fechas: día/mes/año, con la hora del reloj de quien exportó.
  const created = table.rows[0]![table.headers.indexOf("Creado")]!;
  const d = new Date("2026-11-07T15:30:00.000Z");
  const p = (x: number) => String(x).padStart(2, "0");
  assert.equal(created, `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`);
});

test("Excel: emojis, saltos de línea, caracteres raros y muchas filas", async () => {
  const raros = [
    contact({ id: "r1", name: "María 🌮 <b>&</b> \"Cía\"", fields: { nota: "línea 1\nlínea 2" } }),
    contact({ id: "r2", name: `con control\u0001\u0008 y media\uD83D pareja`, phone: "+51900000002" }),
    contact({ id: "r3", name: "  espacios  ", phone: "+51900000003" }),
  ];
  const muchos = Array.from({ length: 1200 }, (_, i) => contact({ id: `m${i}`, name: `Contacto ${i}`, phone: `+519${String(10000000 + i)}` }));
  const t = contactExportTable([...raros, ...muchos], []);
  const bytes = await buildXlsx({ name: "Contactos", columns: t.columns, rows: t.rows });
  const data = (await readSheet(Buffer.from(bytes), 1)) as unknown[][];
  assert.equal(data.length, 1 + 3 + 1200);
  assert.equal(data[1]![1], 'María 🌮 <b>&</b> "Cía"');
  assert.equal(data[1]![t.columns.findIndex((c) => c.header === "nota")], "línea 1\nlínea 2");
  assert.equal(data[2]![1], "con control y media pareja");
  assert.equal(data[1203]![0], "+51910001199");
  // Comprimido: mil doscientas filas no pasan de unas decenas de KB.
  assert.ok(bytes.length < 80_000, `pesa ${bytes.length}`);
});

test("piezas sueltas: letras de columna, fecha de Excel, texto para XML, nombre y orden", () => {
  assert.deepEqual([0, 25, 26, 27, 701, 702].map(columnLetter), ["A", "Z", "AA", "AB", "ZZ", "AAA"]);
  // 1 de enero de 2027 a mediodía (hora local) = 46388,5.
  assert.equal(excelSerial(new Date(2027, 0, 1, 12, 0, 0)), 46388.5);
  assert.equal(xmlText("a<b>&\u0000c"), "a&lt;b&gt;&amp;c");
  assert.equal(contactExportFileName("xlsx", new Date(2027, 0, 1)), "contactos-2027-01-01.xlsx");
  const sorted = sortContactsForExport([
    { id: "a", createdAt: "2026-01-01T00:00:00.000Z", lastMessageAt: null },
    { id: "b", createdAt: "2026-02-01T00:00:00.000Z", lastMessageAt: null },
    { id: "c", createdAt: "2025-01-01T00:00:00.000Z", lastMessageAt: "2026-03-01T00:00:00.000Z" },
    { id: "d", createdAt: "2025-01-01T00:00:00.000Z", lastMessageAt: "2026-04-01T00:00:00.000Z" },
  ]);
  assert.deepEqual(sorted.map((c) => c.id), ["d", "c", "b", "a"]);
});
