/**
 * Los accesos de Meta (páginas de Facebook y números de WhatsApp) se guardan
 * cifrados. Un olvido aquí deja de enviar WhatsApp o guarda un acceso en claro.
 *
 *   npm run test:sealedtokens --workspace=apps/api
 */
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { convertStoredTokens, isSealed, openToken, sealArgs } from "../src/infra/prisma/sealed-tokens";
import { decryptSecret, encryptSecret } from "../src/common/utils/secret-box";

process.env.APP_ENCRYPTION_KEY = "";
process.env.JWT_ACCESS_SECRET = "secreto-de-prueba";
const TOKEN = "EAAGm0PX4ZCpsBAKZCtokenfalso123";

test("al escribir se cifra el acceso, venga como venga, y el resto no se toca", () => {
  const update = sealArgs({ where: { id: "p1" }, data: { name: "Mi página", accessToken: TOKEN } }) as any;
  assert.ok(isSealed(update.data.accessToken));
  assert.equal(decryptSecret(update.data.accessToken), TOKEN);
  assert.equal(update.data.name, "Mi página");
  assert.deepEqual(update.where, { id: "p1" });

  const upsert = sealArgs({ where: { id: "p1" }, create: { accessToken: TOKEN }, update: { accessToken: { set: TOKEN } } }) as any;
  assert.equal(decryptSecret(upsert.create.accessToken), TOKEN);
  assert.equal(decryptSecret(upsert.update.accessToken.set), TOKEN);

  const many = sealArgs({ data: [{ accessToken: TOKEN }, { accessToken: "otro" }] }) as any;
  assert.deepEqual(many.data.map((d: any) => decryptSecret(d.accessToken)), [TOKEN, "otro"]);

  const none = { where: { id: "p1" }, data: { isActive: false } };
  assert.deepEqual(sealArgs(none), none, "una escritura sin acceso queda igual");
});

test("no modifica el objeto de quien llama: el servicio sigue teniendo el acceso en claro", () => {
  const args = { data: { accessToken: TOKEN } };
  sealArgs(args);
  assert.equal(args.data.accessToken, TOKEN);
});

test("al leer llega abierto; lo guardado antes en claro se lee igual", () => {
  assert.equal(openToken(encryptSecret(TOKEN)), TOKEN);
  assert.equal(openToken(TOKEN), TOKEN);
  assert.equal(openToken(""), "");
});

test("con otro secreto en el servidor no se abre: queda vacío («sin conectar»), nunca el texto cifrado", () => {
  const sealed = encryptSecret(TOKEN);
  process.env.JWT_ACCESS_SECRET = "otro-secreto";
  try {
    assert.equal(openToken(sealed), "");
  } finally {
    process.env.JWT_ACCESS_SECRET = "secreto-de-prueba";
  }
  assert.equal(openToken(sealed), TOKEN, "y con el secreto de siempre se vuelve a abrir");
});

// ── Lo ya guardado ─────────────────────────────────────────────
function fakeDb(rows: Record<string, { id: string; accessToken: string }[]>) {
  const table = (sql: string) => /"(whatsapp_connections|meta_pages)"/.exec(sql)![1]!;
  return {
    rows,
    $queryRawUnsafe: async (sql: string) => (rows[table(sql)] ?? []).map((r) => ({ ...r })) as any,
    $executeRawUnsafe: async (sql: string, next: unknown, id: unknown, was: unknown) => {
      const r = rows[table(sql)]!.find((x) => x.id === id && x.accessToken === was);
      if (!r) return 0;
      r.accessToken = String(next);
      return 1;
    },
  };
}

test("al arrancar se cifran los que estaban en claro; repetirlo no cambia nada", async () => {
  const already = encryptSecret("token-ya-cifrado");
  const db = fakeDb({ whatsapp_connections: [{ id: "w1", accessToken: TOKEN }, { id: "w2", accessToken: already }], meta_pages: [{ id: "p1", accessToken: "token-de-pagina" }] });

  const first = await convertStoredTokens(db, "seal");
  assert.deepEqual(first.map((r) => [r.total, r.plain, r.sealed, r.changed]), [[2, 1, 1, 1], [1, 1, 0, 1]]);
  assert.equal(decryptSecret(db.rows.whatsapp_connections![0]!.accessToken), TOKEN);
  assert.equal(db.rows.whatsapp_connections![1]!.accessToken, already, "el que ya iba cifrado no se cifra dos veces");

  const again = await convertStoredTokens(db, "seal");
  assert.ok(again.every((r) => r.changed === 0 && r.plain === 0));
});

test("si reconectan el número mientras se cifra, no se pisa el acceso nuevo", async () => {
  const db = fakeDb({ whatsapp_connections: [{ id: "w1", accessToken: TOKEN }], meta_pages: [] });
  const read = db.$queryRawUnsafe;
  db.$queryRawUnsafe = async (sql: string) => {
    const out = await read(sql);
    if (sql.includes("whatsapp")) db.rows.whatsapp_connections![0]!.accessToken = "token-nuevo";
    return out;
  };
  const [wa] = await convertStoredTokens(db, "seal");
  assert.equal(wa!.changed, 0);
  assert.equal(db.rows.whatsapp_connections![0]!.accessToken, "token-nuevo");
});

test("contar no cambia nada, y descifrar los deja como estaban", async () => {
  const db = fakeDb({ whatsapp_connections: [{ id: "w1", accessToken: TOKEN }], meta_pages: [] });
  await convertStoredTokens(db, "seal");
  const sealed = db.rows.whatsapp_connections![0]!.accessToken;
  const [report] = await convertStoredTokens(db, "report");
  assert.deepEqual([report!.sealed, report!.changed, db.rows.whatsapp_connections![0]!.accessToken], [1, 0, sealed]);
  await convertStoredTokens(db, "open");
  assert.equal(db.rows.whatsapp_connections![0]!.accessToken, TOKEN);
});

test("los que este servidor no puede abrir se cuentan y no se tocan", async () => {
  process.env.JWT_ACCESS_SECRET = "secreto-viejo";
  const old = encryptSecret(TOKEN);
  process.env.JWT_ACCESS_SECRET = "secreto-de-prueba";
  const db = fakeDb({ whatsapp_connections: [], meta_pages: [{ id: "p1", accessToken: old }] });
  for (const mode of ["report", "seal", "open"] as const) {
    const [, pages] = await convertStoredTokens(db, mode);
    assert.equal(pages!.unreadable, 1);
    assert.equal(pages!.changed, 0);
  }
  assert.equal(db.rows.meta_pages![0]!.accessToken, old);
});
