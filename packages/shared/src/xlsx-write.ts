// Escribe un libro de Excel (.xlsx) de una sola hoja, sin dependencias: sirve
// igual en el navegador y en Node. Un .xlsx es un ZIP con unos XML dentro.
//
// Por qué Excel y no solo CSV: un CSV separado por comas se abre en una sola
// columna en un Excel en español (que espera «;»), y el teléfono «+5491122334455»
// pasa a ser el número 5,49112E+12. Aquí cada celda lleva su tipo: el texto
// es texto (nunca una fórmula) y las fechas son fechas.

export type SheetCell = string | number | Date | null | undefined;

export interface SheetColumn {
  header: string;
  /** Ancho en caracteres (el de Excel). Sin él, uno según el título. */
  width?: number;
}

export interface SheetInput {
  /** Nombre de la pestaña. */
  name: string;
  columns: SheetColumn[];
  rows: SheetCell[][];
}

/** Lo máximo que cabe en una celda de Excel. */
const MAX_CELL = 32767;

// Estilos de celda (índices de `cellXfs` en styles.xml).
const STYLE_HEADER = 1;
const STYLE_TEXT = 2;
const STYLE_DATE = 3;

type Encoder = { encode(input: string): Uint8Array };
const encoder = (): Encoder => new (globalThis as unknown as { TextEncoder: new () => Encoder }).TextEncoder();

/** Texto para XML: sin los caracteres de control que XML 1.0 no admite, y con &, < y > escapados. */
export function xmlText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    // Mitades sueltas de un emoji partido: no son texto válido. (Los pares
    // completos se dejan; sin «lookbehind», que Safari antiguo no entiende.)
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (m) => (m.length === 2 ? m : ""))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const xmlAttr = (value: string) => xmlText(value).replace(/"/g, "&quot;");

/** Letra de columna de Excel: 0 → A, 25 → Z, 26 → AA. */
export function columnLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * Una fecha como número de serie de Excel, con la hora que marca el reloj de
 * quien exporta (Excel no guarda zona horaria: guarda «14:30», sin más).
 */
export function excelSerial(date: Date): number {
  const local = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds());
  return local / 86_400_000 + 25_569;
}

/** Nombre de pestaña válido: sin []:*?/\ y hasta 31 caracteres. */
export function xlsxSheetName(name: string): string {
  const clean = name.replace(/[[\]:*?/\\]/g, " ").replace(/^'+|'+$/g, "").trim().slice(0, 31);
  return clean || "Hoja1";
}

function cellXml(value: SheetCell, ref: string, style: number): string {
  if (value == null) return "";
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : `<c r="${ref}" s="${STYLE_DATE}"><v>${excelSerial(value)}</v></c>`;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? `<c r="${ref}"><v>${value}</v></c>` : "";
  }
  const text = xmlText(String(value).slice(0, MAX_CELL));
  if (!text) return "";
  // `inlineStr`: el texto va en la propia celda, sin tabla aparte.
  return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${text}</t></is></c>`;
}

function sheetXml(sheet: SheetInput): string {
  const cols = sheet.columns.length;
  const lastRef = `${columnLetter(Math.max(cols, 1) - 1)}${sheet.rows.length + 1}`;
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<dimension ref="A1:${lastRef}"/>`,
    // La fila de títulos se queda fija al bajar.
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
    '<sheetFormatPr defaultRowHeight="15"/>',
    "<cols>",
    ...sheet.columns.map((c, i) => {
      const width = Math.min(60, Math.max(8, c.width ?? c.header.length + 4));
      return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`;
    }),
    "</cols>",
    "<sheetData>",
    `<row r="1">${sheet.columns.map((c, i) => cellXml(c.header, `${columnLetter(i)}1`, STYLE_HEADER)).join("")}</row>`,
  ];
  sheet.rows.forEach((row, r) => {
    const n = r + 2;
    let cells = "";
    for (let i = 0; i < cols; i++) cells += cellXml(row[i], `${columnLetter(i)}${n}`, STYLE_TEXT);
    out.push(`<row r="${n}">${cells}</row>`);
  });
  out.push("</sheetData>", `<autoFilter ref="A1:${lastRef}"/>`, "</worksheet>");
  return out.join("");
}

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  // 49 = «@»: texto. Al editar un teléfono, Excel no lo convierte en número.
  '<xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>' +
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  // 22 = fecha y hora con el formato regional de quien abre el archivo.
  '<xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  "</cellXfs>" +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  "</styleSheet>";

const CONTENT_TYPES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
  "</Types>";

const ROOT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  "</Relationships>";

const WORKBOOK_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  "</Relationships>";

function workbookXml(sheet: SheetInput): string {
  const name = xlsxSheetName(sheet.name);
  const lastRef = `$${columnLetter(Math.max(sheet.columns.length, 1) - 1)}$${sheet.rows.length + 1}`;
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews>' +
    `<sheets><sheet name="${xmlAttr(name)}" sheetId="1" r:id="rId1"/></sheets>` +
    // El filtro de la fila de títulos: Excel lo quiere también con nombre.
    `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${xmlText(name.replace(/'/g, "''"))}'!$A$1:${lastRef}</definedName></definedNames>` +
    "</workbook>"
  );
}

// ── ZIP ──────────────────────────────────────────────────────

let crcTable: Uint32Array | null = null;

export function zipCrc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Comprime con lo que trae el navegador (o Node). Donde no existe
 * (navegadores de antes de 2023) devuelve null y la entrada va sin comprimir:
 * el archivo pesa más, pero se abre igual.
 */
async function deflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  const g = globalThis as unknown as {
    CompressionStream?: new (format: string) => unknown;
    Blob?: new (parts: Uint8Array[]) => { stream(): { pipeThrough(t: unknown): unknown } };
    Response?: new (body: unknown) => { arrayBuffer(): Promise<ArrayBuffer> };
  };
  if (!g.CompressionStream || !g.Blob || !g.Response) return null;
  try {
    const stream = new g.Blob([data]).stream().pipeThrough(new g.CompressionStream("deflate-raw"));
    return new Uint8Array(await new g.Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

interface ZipEntry {
  name: Uint8Array;
  data: Uint8Array;
  method: 0 | 8;
  crc: number;
  size: number;
  offset: number;
}

/** Un ZIP con estas entradas, en este orden. */
export async function zipFiles(files: ReadonlyArray<{ name: string; data: Uint8Array }>): Promise<Uint8Array> {
  const enc = encoder();
  const entries: ZipEntry[] = [];
  const parts: Uint8Array[] = [];
  let offset = 0;
  // Fecha fija de MS-DOS (1 de enero de 1980): la del archivo la pone quien lo descarga.
  const DOS_TIME = 0;
  const DOS_DATE = 0x0021;

  for (const f of files) {
    const name = enc.encode(f.name);
    const packed = await deflateRaw(f.data);
    const useDeflate = !!packed && packed.length < f.data.length;
    const data = useDeflate ? packed : f.data;
    const entry: ZipEntry = { name, data, method: useDeflate ? 8 : 0, crc: zipCrc32(f.data), size: f.data.length, offset };

    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true); // versión necesaria: 2.0
    head.setUint16(6, 0x0800, true); // nombres en UTF-8
    head.setUint16(8, entry.method, true);
    head.setUint16(10, DOS_TIME, true);
    head.setUint16(12, DOS_DATE, true);
    head.setUint32(14, entry.crc, true);
    head.setUint32(18, data.length, true);
    head.setUint32(22, entry.size, true);
    head.setUint16(26, name.length, true);
    head.setUint16(28, 0, true);
    parts.push(new Uint8Array(head.buffer), name, data);
    offset += 30 + name.length + data.length;
    entries.push(entry);
  }

  const dirStart = offset;
  for (const e of entries) {
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, e.method, true);
    dir.setUint16(12, DOS_TIME, true);
    dir.setUint16(14, DOS_DATE, true);
    dir.setUint32(16, e.crc, true);
    dir.setUint32(20, e.data.length, true);
    dir.setUint32(24, e.size, true);
    dir.setUint16(28, e.name.length, true);
    // extra, comentario, disco, atributos internos y externos: a cero.
    dir.setUint32(42, e.offset, true);
    parts.push(new Uint8Array(dir.buffer), e.name);
    offset += 46 + e.name.length;
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, offset - dirStart, true);
  end.setUint32(16, dirStart, true);
  parts.push(new Uint8Array(end.buffer));
  offset += 22;

  const out = new Uint8Array(offset);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Los bytes de un .xlsx con esa hoja: títulos en negrita, fila fija y filtro. */
export async function buildXlsx(sheet: SheetInput): Promise<Uint8Array> {
  const enc = encoder();
  return zipFiles([
    // Este va primero: es lo primero que busca quien abre el archivo.
    { name: "[Content_Types].xml", data: enc.encode(CONTENT_TYPES_XML) },
    { name: "_rels/.rels", data: enc.encode(ROOT_RELS_XML) },
    { name: "xl/workbook.xml", data: enc.encode(workbookXml(sheet)) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(WORKBOOK_RELS_XML) },
    { name: "xl/styles.xml", data: enc.encode(STYLES_XML) },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(sheetXml(sheet)) },
  ]);
}
