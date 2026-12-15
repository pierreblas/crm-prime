/**
 * Importar contactos: lo que fallaba con archivos reales (15-12-2026).
 * - Más de unas 2000 filas: un solo envío pasaba del tamaño que acepta el
 *   servidor y salía «Error interno del servidor» sin importar nada.
 * - CSV de Excel en español (Windows-1252): «José Peña» quedaba «Jos� Pe�a».
 * - Volver a importar contactos que ya estaban: uno por uno, 26 s cada 1000.
 * - «Nombres» y «Apellidos» por separado: solo se guardaba el nombre.
 * - México y Argentina: «+52…» del archivo y «+521…» de WhatsApp, duplicados.
 * Sin base de datos: dobles.
 *
 *   npm run test:contactimport --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  csvToRecords,
  decodeText,
  dedupeImportRows,
  guessContactColumns,
  importInBatches,
  parseCsv,
  toContactImportRow,
  type ContactImportRow,
  type ImportContactsInput,
  type ImportContactsResult,
} from "@crm/shared";
import { ContactImportService } from "../src/modules/contacts/contact-import.service";
import { I18nExceptionFilter } from "../src/common/filters/i18n-exception.filter";

const CSV = "Nombre;Teléfono;Correo\r\nJosé Peña;987654321;jose@correo.pe\r\n";

test("un CSV de Excel en español (Windows-1252) se lee con sus tildes y eñes", () => {
  const ansi = Buffer.from(CSV, "latin1");
  const table = parseCsv(decodeText(ansi));
  assert.deepEqual(table.headers, ["Nombre", "Teléfono", "Correo"]);
  assert.equal(guessContactColumns(table.headers).phone, "Teléfono", "la columna del teléfono se reconoce sola");
  assert.equal(csvToRecords(table)[0]!.Nombre, "José Peña");
});

test("un CSV en UTF-8, con o sin BOM, se lee igual que antes", () => {
  const utf8 = Buffer.from(CSV, "utf8");
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8]);
  for (const bytes of [utf8, bom]) {
    const table = parseCsv(decodeText(bytes));
    assert.deepEqual(table.headers, ["Nombre", "Teléfono", "Correo"]);
    assert.equal(csvToRecords(table)[0]!.Nombre, "José Peña");
  }
});

test("«Nombres» y «Apellidos» por separado se unen en el nombre", () => {
  const cols = guessContactColumns(["Nombres", "Apellidos", "Celular", "Empresa"]);
  assert.equal(cols.name, "Nombres");
  assert.equal(cols.lastName, "Apellidos");
  assert.equal(cols.phone, "Celular");
  const row = (r: Record<string, string>) => {
    const out = toContactImportRow(r, 2, cols, [], { defaultDial: "51" });
    assert.ok(out.ok);
    return out.value.name;
  };
  assert.equal(row({ Nombres: "Ana", Apellidos: "Torres Ñique", Celular: "987654321" }), "Ana Torres Ñique");
  assert.equal(row({ Nombres: "Ana Torres", Apellidos: "Torres", Celular: "987654321" }), "Ana Torres", "no repite el apellido");
  assert.equal(row({ Nombres: "", Apellidos: "Torres", Celular: "987654321" }), "Torres");
  assert.equal(row({ Nombres: "Ana", Apellidos: "", Celular: "987654321" }), "Ana");
});

test("los títulos de un CSV de Google Contacts y de Outlook se reconocen", () => {
  const google = guessContactColumns(["First Name", "Middle Name", "Last Name", "Phone 1 - Label", "Phone 1 - Value"]);
  assert.deepEqual([google.name, google.lastName, google.phone], ["First Name", "Last Name", "Phone 1 - Value"]);
  assert.equal(guessContactColumns(["Full Name", "Mobile Phone"]).phone, "Mobile Phone");
});

const fila = (line: number, phone: string, extra: Partial<ContactImportRow> = {}): ContactImportRow => ({ line, phone, name: `Cliente ${line}`, tags: [], source: null, fields: {}, ...extra });

test("un teléfono repetido en el archivo entero se queda con la primera fila, también escrito distinto", () => {
  const { rows, repeated } = dedupeImportRows([
    fila(2, "+51987654321"),
    fila(3, "+525512345678"),
    fila(4, "+51987654321"),
    fila(5, "+5215512345678"), // el mismo móvil de México, como lo guarda WhatsApp
    fila(6, "+51911111111"),
  ]);
  assert.deepEqual(rows.map((r) => r.line), [2, 3, 6]);
  assert.deepEqual(repeated.map((r) => [r.line, r.firstLine]), [[4, 2], [5, 3]]);
});

const vacio = (): ImportContactsResult => ({ created: 0, updated: 0, skipped: 0, fieldsCreated: 0, errors: [] });

test("se envía por partes de 500, suma los resultados y avisa del avance", async () => {
  const rows = Array.from({ length: 1200 }, (_, i) => fila(i + 2, `+5197${String(1000000 + i)}`));
  const sent: { size: number; first: boolean }[] = [];
  const progress: number[] = [];
  const out = await importInBatches(
    rows,
    async (batch, first) => {
      sent.push({ size: batch.length, first });
      return { ...vacio(), created: batch.length - 1, skipped: 1, fieldsCreated: first ? 2 : 0, errors: [{ row: batch[0]!.line, message: "x" }] };
    },
    (p) => progress.push(p.done),
  );
  assert.deepEqual(sent, [{ size: 500, first: true }, { size: 500, first: false }, { size: 200, first: false }]);
  assert.deepEqual(progress, [0, 500, 1000, 1200]);
  assert.equal(out.failed, null);
  assert.deepEqual({ ...out.result, errors: out.result.errors.length }, { created: 1197, updated: 0, skipped: 3, fieldsCreated: 2, errors: 3 });
});

test("si una parte falla se para ahí: lo anterior queda contado y se dice desde qué línea falta", async () => {
  const rows = Array.from({ length: 1200 }, (_, i) => fila(i + 2, `+5197${String(1000000 + i)}`));
  let calls = 0;
  const out = await importInBatches(rows, async (batch) => {
    if (++calls === 2) throw new Error("Sin conexión");
    return { ...vacio(), created: batch.length };
  });
  assert.equal(calls, 2, "no sigue con la tercera parte");
  assert.equal(out.result.created, 500);
  assert.deepEqual(out.failed, { fromLine: 502, message: "Sin conexión" });
});

// ── El servidor ──────────────────────────────────────────────
type Contact = { id: string; phone: string; metadata: unknown; sourceId: string | null };

function servicio(existing: Contact[], opts: { failIds?: string[] } = {}) {
  const calls = { transactions: [] as number[], updates: [] as string[], created: [] as string[], tagLinks: 0 };
  const failIds = new Set(opts.failIds ?? []);
  const prisma = {
    customField: { findMany: async () => [], create: async () => ({}) },
    source: { upsert: async ({ create }: { create: { name: string } }) => ({ id: `src-${create.name}` }) },
    tag: { upsert: async ({ create }: { create: { name: string } }) => ({ id: `tag-${create.name}` }) },
    contact: {
      findMany: async ({ where }: { where: { phone: { in: string[] } } }) =>
        [...existing, ...calls.created.map((p, i) => ({ id: `new-${i}`, phone: p, metadata: {}, sourceId: null }))].filter((c) => where.phone.in.includes(c.phone)),
      createMany: async ({ data }: { data: { phone: string }[] }) => {
        calls.created.push(...data.map((d) => d.phone));
        return { count: data.length };
      },
      update: async ({ where }: { where: { id: string } }) => {
        if (failIds.has(where.id)) throw new Error(`No se pudo guardar ${where.id}`);
        calls.updates.push(where.id);
        return {};
      },
    },
    contactTag: { createMany: async ({ data }: { data: unknown[] }) => ((calls.tagLinks += data.length), { count: data.length }) },
    $transaction: async (ops: Promise<unknown>[]) => {
      calls.transactions.push(ops.length);
      return Promise.all(ops);
    },
  };
  const tenant = { orgId: () => "org-1" };
  const plans = { current: async () => ({ name: "Pro", limits: { contacts: null } }), usage: async () => ({ contacts: 0 }) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { svc: new ContactImportService(prisma as any, tenant as any, plans as any), calls };
}

const entrada = (rows: ContactImportRow[], extra: Partial<ImportContactsInput> = {}): ImportContactsInput => ({ rows, newFields: [], updateExisting: true, optIn: true, fileName: "clientes.xlsx", ...extra });

test("un móvil de México o Argentina que ya escribió por WhatsApp se completa, no se duplica", async () => {
  const { svc, calls } = servicio([
    { id: "mx", phone: "+5215512345678", metadata: {}, sourceId: null },
    { id: "ar", phone: "+5491112345678", metadata: {}, sourceId: null },
  ]);
  const r = await svc.import(entrada([fila(2, "+525512345678"), fila(3, "+541112345678"), fila(4, "+51987654321")]));
  assert.deepEqual([r.created, r.updated, r.skipped], [1, 2, 0]);
  assert.deepEqual(calls.created, ["+51987654321"]);
  assert.deepEqual(calls.updates.sort(), ["ar", "mx"]);
});

test("los que ya existían se actualizan por tandas en una transacción, con sus etiquetas en bloque", async () => {
  const existing = Array.from({ length: 450 }, (_, i) => ({ id: `c${i}`, phone: `+5197${String(1000000 + i)}`, metadata: { ciudad: "Lima" }, sourceId: null }));
  const { svc, calls } = servicio(existing);
  const r = await svc.import(entrada(existing.map((c, i) => fila(i + 2, c.phone, { tags: ["cliente", "vip"] }))));
  assert.equal(r.updated, 450);
  assert.deepEqual(calls.transactions, [200, 200, 50]);
  assert.equal(calls.tagLinks, 900);
});

test("si una fila falla, las otras de su tanda se guardan igual y esa queda en los avisos", async () => {
  const existing = Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, phone: `+5197${String(1000000 + i)}`, metadata: {}, sourceId: null }));
  const { svc, calls } = servicio(existing, { failIds: ["c2"] });
  const r = await svc.import(entrada(existing.map((c, i) => fila(i + 2, c.phone, { tags: ["cliente"] }))));
  assert.deepEqual([r.updated, r.skipped], [4, 1]);
  assert.deepEqual(r.errors.map((e) => e.row), [4]);
  assert.equal(calls.tagLinks, 4, "solo los que se guardaron");
});

test("sin «completar los que ya existen», se saltan", async () => {
  const { svc, calls } = servicio([{ id: "c1", phone: "+51987654321", metadata: {}, sourceId: null }]);
  const r = await svc.import(entrada([fila(2, "+51987654321")], { updateExisting: false }));
  assert.deepEqual([r.updated, r.skipped], [0, 1]);
  assert.equal(calls.transactions.length, 0);
});

test("en una misma parte, un móvil repetido aunque esté escrito distinto se salta con aviso", async () => {
  const { svc } = servicio([]);
  const r = await svc.import(entrada([fila(2, "+525512345678"), fila(3, "+5215512345678")]));
  assert.deepEqual([r.created, r.skipped], [1, 1]);
  assert.match(r.errors[0]!.message, /repetido/);
});

// ── Un envío demasiado grande ────────────────────────────────
function responder(exception: unknown, lang?: string) {
  const out = { status: 0, body: {} as Record<string, unknown> };
  const res = { status: (c: number) => ((out.status = c), res), json: (b: Record<string, unknown>) => ((out.body = b), res) };
  const req = { method: "POST", url: "/api/v1/contacts/import", headers: lang ? { "accept-language": lang } : {} };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  new I18nExceptionFilter().catch(exception, { switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }) } as any);
  return out;
}

test("un envío más grande de lo que se acepta responde 413 con un mensaje claro, no «Error interno»", () => {
  const tooLarge = Object.assign(new Error("request entity too large"), { type: "entity.too.large", status: 413, expose: true });
  const es = responder(tooLarge, "es");
  assert.equal(es.status, 413);
  assert.equal(es.body.message, "El envío es demasiado grande. Divídelo en partes más pequeñas.");
  assert.equal(responder(tooLarge, "en").body.message, "The request is too large. Split it into smaller parts.");
  assert.equal(responder(new Error("otra cosa")).status, 500, "los demás fallos siguen igual");
});
