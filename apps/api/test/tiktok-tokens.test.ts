/**
 * Tokens de las cuentas de TikTok guardados cifrados.
 *
 * Reglas que se comprueban:
 *  - lo que se guarda no es el token: va cifrado y se recupera igual;
 *  - un token guardado sin cifrar (de antes del cifrado) se sigue leyendo,
 *    y queda cifrado en la siguiente renovación;
 *  - el token vigente se devuelve en claro sin tocar la base de datos;
 *  - al renovar, a TikTok le llega el refresco en claro y a la base de datos
 *    los dos tokens nuevos cifrados;
 *  - si lo guardado no se puede descifrar (cambió el secreto), la cuenta pasa
 *    a «volver a conectar» en vez de mandarle basura a TikTok.
 *
 *   npm run test:tiktok --workspace=apps/api
 */
import test, { before } from "node:test";
import assert from "node:assert/strict";

process.env.APP_ENCRYPTION_KEY = "clave-de-prueba-para-cifrar-secretos";

let mod: typeof import("../src/modules/messaging/tiktok.client");

before(async () => {
  mod = await import("../src/modules/messaging/tiktok.client");
});

const HOUR = 3_600_000;

/** Un cliente con la base de datos en memoria y la renovación de TikTok simulada. */
function cliente() {
  const updates: Record<string, unknown>[] = [];
  const refreshCalls: string[] = [];
  const prisma = {
    tikTokAccount: {
      update: async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return {};
      },
    },
  };
  const client = new mod.TikTokClient(prisma as never);
  client.refresh = async (refreshToken: string) => {
    refreshCalls.push(refreshToken);
    return {
      accessToken: "act.nuevo",
      refreshToken: "rft.nuevo",
      tokenExpiresAt: new Date(Date.now() + 24 * HOUR),
      refreshExpiresAt: new Date(Date.now() + 30 * 24 * HOUR),
    };
  };
  return { client, updates, refreshCalls };
}

test("lo guardado va cifrado y se recupera igual", () => {
  const sealed = mod.sealTikTokToken("act.secreto");
  assert.notEqual(sealed, "act.secreto");
  assert.ok(!sealed.includes("act.secreto"));
  assert.equal(mod.openTikTokToken(sealed), "act.secreto");
});

test("un token guardado sin cifrar se sigue leyendo", () => {
  assert.equal(mod.openTikTokToken("act.de-antes"), "act.de-antes");
});

test("un cifrado ilegible da null", () => {
  assert.equal(mod.openTikTokToken("v1:aaaa:bbbb:cccc"), null);
});

test("token vigente: se devuelve en claro y no se escribe nada", async () => {
  const { client, updates, refreshCalls } = cliente();
  const token = await client.validToken({
    id: "acc1",
    accessToken: mod.sealTikTokToken("act.vigente"),
    refreshToken: mod.sealTikTokToken("rft.vigente"),
    tokenExpiresAt: new Date(Date.now() + 10 * HOUR),
    refreshExpiresAt: new Date(Date.now() + 20 * 24 * HOUR),
  });
  assert.equal(token, "act.vigente");
  assert.equal(updates.length, 0);
  assert.equal(refreshCalls.length, 0);
});

test("token vencido: renueva con el refresco en claro y guarda los nuevos cifrados", async () => {
  const { client, updates, refreshCalls } = cliente();
  const token = await client.validToken({
    id: "acc1",
    accessToken: mod.sealTikTokToken("act.viejo"),
    refreshToken: mod.sealTikTokToken("rft.viejo"),
    tokenExpiresAt: new Date(Date.now() - HOUR),
    refreshExpiresAt: new Date(Date.now() + 20 * 24 * HOUR),
  });
  assert.equal(token, "act.nuevo");
  assert.deepEqual(refreshCalls, ["rft.viejo"]);
  assert.equal(updates.length, 1);
  const saved = updates[0];
  assert.notEqual(saved.accessToken, "act.nuevo");
  assert.notEqual(saved.refreshToken, "rft.nuevo");
  assert.equal(mod.openTikTokToken(saved.accessToken as string), "act.nuevo");
  assert.equal(mod.openTikTokToken(saved.refreshToken as string), "rft.nuevo");
});

test("tokens de antes sin cifrar: se renuevan y quedan cifrados", async () => {
  const { client, updates, refreshCalls } = cliente();
  await client.validToken({
    id: "acc1",
    accessToken: "act.de-antes",
    refreshToken: "rft.de-antes",
    tokenExpiresAt: new Date(Date.now() - HOUR),
    refreshExpiresAt: new Date(Date.now() + 20 * 24 * HOUR),
  });
  assert.deepEqual(refreshCalls, ["rft.de-antes"]);
  assert.equal(mod.openTikTokToken(updates[0].refreshToken as string), "rft.nuevo");
  assert.ok((updates[0].refreshToken as string).startsWith("v1:"));
});

test("cifrado ilegible: la cuenta pasa a volver a conectar y no se llama a TikTok", async () => {
  const { client, updates, refreshCalls } = cliente();
  await assert.rejects(
    client.validToken({
      id: "acc1",
      accessToken: "v1:aaaa:bbbb:cccc",
      refreshToken: "v1:aaaa:bbbb:cccc",
      tokenExpiresAt: new Date(Date.now() + 10 * HOUR),
      refreshExpiresAt: new Date(Date.now() + 20 * 24 * HOUR),
    }),
    /vuelve a conectar/,
  );
  assert.equal(refreshCalls.length, 0);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].status, "reauth_required");
});
