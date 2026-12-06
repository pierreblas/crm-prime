/**
 * El guardia de la API pública y el token heredado del webhook de leads.
 *
 * En una instalación de una sola empresa se sigue aceptando el
 * LEAD_WEBHOOK_TOKEN del .env para no romper landings y n8n antiguos. Ese
 * token es para mandar leads y nada más: antes pasaba el guardia de toda la
 * API pública sin mirar permisos (leer contactos y chats, enviar WhatsApp,
 * cambiar el catálogo).
 *
 *   npm run test:apikeyguard --workspace=apps/api
 */
import test, { before } from "node:test";
import assert from "node:assert/strict";

// Una sola empresa: es el único modo en que el token heredado vale.
process.env.TENANCY_MODE = "single";
process.env.LEAD_WEBHOOK_TOKEN = "token-heredado-de-prueba";

let ApiKeyGuard: typeof import("../src/common/guards/api-key.guard").ApiKeyGuard;
let nest: typeof import("@nestjs/common");

before(async () => {
  ({ ApiKeyGuard } = await import("../src/common/guards/api-key.guard"));
  nest = await import("@nestjs/common");
});

const KEY = { id: "key_1", name: "n8n", orgId: "org_1", orgSlug: "acme", scopes: ["contacts:read"] };

/** Una petición al endpoint que exige esos permisos, con esas cabeceras. */
function attempt(required: string[], headers: Record<string, string>) {
  const req: { headers: Record<string, string>; apiKey?: unknown } = { headers };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const guard = new ApiKeyGuard({ getAllAndOverride: () => required } as any, { verify: async (k: string) => (k === "crm_ok_1" ? KEY : null) } as any);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ctx = { switchToHttp: () => ({ getRequest: () => req }), getHandler: () => null, getClass: () => null } as any;
  return { req, run: () => guard.canActivate(ctx) };
}

const LEGACY = { "x-webhook-token": "token-heredado-de-prueba" };

test("el token heredado sigue sirviendo para lo suyo: mandar leads (y la sonda)", async () => {
  const lead = attempt(["leads:write"], LEGACY);
  assert.equal(await lead.run(), true);
  assert.equal(lead.req.apiKey, null);
  // También como Bearer, que es como lo mandan algunas integraciones.
  assert.equal(await attempt(["leads:write"], { authorization: "Bearer token-heredado-de-prueba" }).run(), true);
  // `ping` no exige ningún permiso ni devuelve datos.
  assert.equal(await attempt([], LEGACY).run(), true);
});

test("el token heredado no abre el resto de la API pública", async () => {
  for (const scope of ["contacts:read", "contacts:write", "deals:read", "deals:write", "conversations:read", "messages:send", "analytics:read", "products:read", "products:write"]) {
    await assert.rejects(() => attempt([scope], LEGACY).run(), nest.ForbiddenException, scope);
  }
  // Tampoco un endpoint que pida leads y algo más.
  await assert.rejects(() => attempt(["leads:write", "contacts:read"], LEGACY).run(), nest.ForbiddenException);
});

test("el rechazo dice qué hacer, y un token que no es el heredado sigue siendo un 401", async () => {
  await assert.rejects(
    () => attempt(["contacts:read"], LEGACY).run(),
    (e: Error) => e instanceof nest.ForbiddenException && /solo sirve para enviar leads/.test(e.message) && /Claves de API/.test(e.message),
  );
  await assert.rejects(() => attempt(["leads:write"], { "x-webhook-token": "otro-token" }).run(), nest.UnauthorizedException);
  await assert.rejects(() => attempt(["leads:write"], {}).run(), nest.UnauthorizedException);
});

test("las claves de verdad no cambian: valen para sus permisos y solo para esos", async () => {
  const ok = attempt(["contacts:read"], { authorization: "Bearer crm_ok_1" });
  assert.equal(await ok.run(), true);
  assert.deepEqual(ok.req.apiKey, KEY);
  await assert.rejects(() => attempt(["messages:send"], { authorization: "Bearer crm_ok_1" }).run(), nest.ForbiddenException);
  await assert.rejects(() => attempt(["contacts:read"], { authorization: "Bearer crm_mala_1" }).run(), nest.UnauthorizedException);
});
