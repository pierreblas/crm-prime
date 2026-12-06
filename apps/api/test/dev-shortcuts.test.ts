/**
 * Los dos atajos de desarrollo que NO deben existir en producción:
 *
 * - `whatsapp/dev/simulate-inbound`, que mete un mensaje entrante de mentira y
 *   descarga la imagen que se le indique. Estaba registrado siempre y lo podía
 *   usar cualquier usuario con sesión.
 * - Aceptar webhooks de Meta sin firma cuando no hay app secret. Sin esa
 *   comprobación cualquiera que conozca la dirección puede inyectar mensajes.
 *
 * Los dos valen solo en desarrollo local de una sola empresa.
 *
 *   npm run test:devshortcuts --workspace=apps/api
 */
import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

// Una sola empresa: el único modo donde puede haber atajos.
process.env.TENANCY_MODE = "single";

let nest: typeof import("@nestjs/common");
let devMode: typeof import("../src/common/utils/dev-mode");
let DevOnlyGuard: typeof import("../src/common/guards/dev-only.guard").DevOnlyGuard;
let WebhookSignatureGuard: typeof import("../src/modules/whatsapp/webhook-signature.guard").WebhookSignatureGuard;

before(async () => {
  nest = await import("@nestjs/common");
  devMode = await import("../src/common/utils/dev-mode");
  ({ DevOnlyGuard } = await import("../src/common/guards/dev-only.guard"));
  ({ WebhookSignatureGuard } = await import("../src/modules/whatsapp/webhook-signature.guard"));
});

beforeEach(() => {
  delete process.env.NODE_ENV;
});

test("desarrollo local es: una sola empresa y fuera de producción", () => {
  assert.equal(devMode.isLocalDev("development", "single"), true);
  assert.equal(devMode.isLocalDev(undefined, "single"), true);
  assert.equal(devMode.isLocalDev("production", "single"), false, "la imagen de Docker corre con NODE_ENV=production");
  assert.equal(devMode.isLocalDev("development", "multi"), false, "en la nube nunca hay atajos");
  assert.equal(devMode.isLocalDev("production", "multi"), false);
});

test("las rutas de desarrollo no existen en producción (404), ni para un administrador", () => {
  const guard = new DevOnlyGuard();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ctx = {} as any;

  process.env.NODE_ENV = "production";
  assert.throws(() => guard.canActivate(ctx), nest.NotFoundException);

  process.env.NODE_ENV = "development";
  assert.equal(guard.canActivate(ctx), true);
});

test("el punto de simulación lleva ese guardia y además pide ser administrador", async () => {
  const { DevController } = await import("../src/modules/whatsapp/dev.controller");
  const { GUARDS_METADATA } = await import("@nestjs/common/constants");
  const { ROLES_KEY } = await import("../src/common/decorators/roles.decorator");
  const { RolesGuard } = await import("../src/common/guards/roles.guard");
  const { JwtAuthGuard } = await import("../src/common/guards/jwt-auth.guard");
  const guards = Reflect.getMetadata(GUARDS_METADATA, DevController) as unknown[];
  // El de desarrollo va primero: en producción la ruta responde 404 antes de mirar la sesión.
  assert.deepEqual(guards, [DevOnlyGuard, JwtAuthGuard, RolesGuard]);
  assert.deepEqual(Reflect.getMetadata(ROLES_KEY, DevController), ["ADMIN"]);
});

/** Una petición de webhook con ese cuerpo y esa firma (o sin ella). */
function hook(secret: string | null, body: string, signature?: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const guard = new WebhookSignatureGuard({ whatsappAppSecret: async () => secret } as any);
  const req = { headers: signature ? { "x-hub-signature-256": signature } : {}, rawBody: Buffer.from(body) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return () => guard.canActivate({ switchToHttp: () => ({ getRequest: () => req }) } as any);
}
const sign = (secret: string, body: string) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
const BODY = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: "51999888777", text: { body: "hola" } }] } }] }] });

test("sin app secret, en producción el webhook de Meta se rechaza en vez de pasar sin firma", async () => {
  process.env.NODE_ENV = "production";
  await assert.rejects(hook(null, BODY), nest.UnauthorizedException);
  await assert.rejects(hook("", BODY), nest.UnauthorizedException);
  // Tampoco pasa por traer una firma cualquiera: no hay con qué comprobarla.
  await assert.rejects(hook(null, BODY, sign("lo-que-sea", BODY)), nest.UnauthorizedException);
});

test("sin app secret, en desarrollo local sigue pasando (es como se prueba sin cuenta de Meta)", async () => {
  process.env.NODE_ENV = "development";
  assert.equal(await hook(null, BODY)(), true);
});

test("con app secret la firma manda siempre: buena pasa; mala, ausente o de otro cuerpo, no", async () => {
  for (const env of ["production", "development"]) {
    process.env.NODE_ENV = env;
    assert.equal(await hook("s3cr3t0", BODY, sign("s3cr3t0", BODY))(), true);
    await assert.rejects(hook("s3cr3t0", BODY, sign("otro", BODY)), nest.UnauthorizedException);
    await assert.rejects(hook("s3cr3t0", BODY, sign("s3cr3t0", BODY + " ")), nest.UnauthorizedException);
    await assert.rejects(hook("s3cr3t0", BODY), nest.UnauthorizedException);
  }
});
