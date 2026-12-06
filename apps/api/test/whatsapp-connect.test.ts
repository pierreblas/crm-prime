/**
 * Conectar un número de WhatsApp: antes de guardarlo se comprueba ante Meta
 * que el token de quien conecta alcanza ese número y esa cuenta.
 *
 * El número (`phone_number_id`) y la cuenta (`waba_id`) son lo que decide a
 * qué empresa van los webhooks de la plataforma. Hasta el 2026-12-06 se
 * guardaban tal cual los mandaba el administrador: con el id de un número
 * ajeno todavía sin conectar, una empresa se quedaba con los mensajes de los
 * clientes de otra.
 *
 * Meta, simulada: un token que solo alcanza lo suyo.
 *
 *   npm run test:waconnect --workspace=apps/api
 */
import test, { afterEach, before } from "node:test";
import assert from "node:assert/strict";

let nest: typeof import("@nestjs/common");
let WhatsappConnectionService: typeof import("../src/modules/whatsapp/whatsapp-connection.service").WhatsappConnectionService;

before(async () => {
  nest = await import("@nestjs/common");
  nest.Logger.overrideLogger(false);
  ({ WhatsappConnectionService } = await import("../src/modules/whatsapp/whatsapp-connection.service"));
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Lo que el token de la empresa A alcanza en Meta; lo demás, para ese token, «no existe». */
const MINE = { number: "111000111", waba: "900100" };
const THEIRS = { number: "222000222", waba: "900200" };

function meta(opts: { down?: boolean } = {}) {
  const calls: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  globalThis.fetch = (async (input: unknown, init?: { method?: string; headers?: Record<string, string> }) => {
    const path = new URL(String(input)).pathname.replace(/^\/v[\d.]+\//, "");
    calls.push(`${init?.method ?? "GET"} ${path}`);
    if (opts.down) throw new Error("fetch failed");
    const [id, edge] = path.split("/");
    const denied = () =>
      json({ error: { message: `Unsupported get request. Object with ID '${id}' does not exist, cannot be loaded due to missing permissions, or does not support this operation` } }, 400);
    if (init?.headers?.Authorization !== "Bearer token-de-A") return denied();
    if (edge === "phone_numbers") return id === MINE.waba ? json({ data: [{ id: MINE.number, display_phone_number: "+51 911 000 111", is_on_biz_app: true }] }) : denied();
    if (edge === "subscribed_apps") return id === MINE.waba ? json({ success: true }) : denied();
    if (edge === "smb_app_data") return id === MINE.number ? json({ success: true }) : denied();
    if (!edge && id === MINE.number) return json({ id, display_phone_number: "+51 911 000 111", is_on_biz_app: false });
    if (!edge && id === MINE.waba) return json({ id });
    return denied();
  }) as typeof fetch;
  return calls;
}

function service() {
  const saved: Array<{ create: { orgId: string; phoneNumberId: string; wabaId: string | null } }> = [];
  const prisma = {
    whatsappConnection: {
      findFirst: async () => null,
      findMany: async () => [],
      upsert: async (args: (typeof saved)[number]) => (saved.push(args), {}),
      update: async () => ({}),
      updateMany: async () => ({ count: 0 }),
    },
    source: { findFirst: async () => ({ id: "s1" }) },
  };
  const plans = { assertCanAdd: async () => undefined, assertFeature: async () => undefined };
  const svc = new WhatsappConnectionService(plans as never, prisma as never, { orgId: () => "org_a" } as never, {} as never);
  return { svc, saved };
}

test("con el id de un número que su token no alcanza, no se conecta nada", async () => {
  const calls = meta();
  const { svc, saved } = service();
  await assert.rejects(
    () => svc.connect({ accessToken: "token-de-A", phoneNumberId: THEIRS.number, wabaId: MINE.waba, mode: "api" }),
    (e: Error) => e instanceof nest.BadRequestException && /número de WhatsApp es tuyo/.test(e.message),
  );
  assert.deepEqual(saved, [], "el número ajeno quedó guardado como suyo");
  assert.ok(!calls.some((c) => c.startsWith("POST ")), "no se toca nada en Meta");
});

test("ni apuntando a la cuenta de WhatsApp de otra empresa", async () => {
  meta();
  const { svc, saved } = service();
  await assert.rejects(
    () => svc.connect({ accessToken: "token-de-A", phoneNumberId: MINE.number, wabaId: THEIRS.waba, mode: "api" }),
    (e: Error) => e instanceof nest.BadRequestException && /cuenta de WhatsApp es tuya/.test(e.message),
  );
  assert.deepEqual(saved, []);
});

test("si Meta no responde, no se conecta a ciegas", async () => {
  meta({ down: true });
  const { svc, saved } = service();
  await assert.rejects(() => svc.connect({ accessToken: "token-de-A", phoneNumberId: MINE.number, wabaId: MINE.waba, mode: "api" }), nest.BadRequestException);
  assert.deepEqual(saved, []);
});

test("con su número y su cuenta, se conecta: primero se comprueba y después se guarda", async () => {
  const calls = meta();
  const { svc, saved } = service();
  await svc.connect({ accessToken: "token-de-A", phoneNumberId: MINE.number, wabaId: MINE.waba, mode: "api" });
  assert.equal(saved.length, 1);
  assert.deepEqual(
    { orgId: saved[0]!.create.orgId, phoneNumberId: saved[0]!.create.phoneNumberId, wabaId: saved[0]!.create.wabaId },
    { orgId: "org_a", phoneNumberId: MINE.number, wabaId: MINE.waba },
  );
  assert.deepEqual(calls, [`GET ${MINE.number}`, `GET ${MINE.waba}`, `POST ${MINE.waba}/subscribed_apps`]);
});

test("sin cuenta (un token pegado a mano con solo el número), basta con que alcance el número", async () => {
  const calls = meta();
  const { svc, saved } = service();
  await svc.connect({ accessToken: "token-de-A", phoneNumberId: MINE.number, mode: "api" });
  assert.equal(saved.length, 1);
  assert.deepEqual(calls, [`GET ${MINE.number}`]);
});

test("en coexistencia el número lo da Meta al listar la cuenta con ese token: esa es la prueba", async () => {
  const calls = meta();
  const { svc, saved } = service();
  await svc.connect({ accessToken: "token-de-A", wabaId: MINE.waba, mode: "coexistence" });
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.create.phoneNumberId, MINE.number);
  assert.equal(calls[0], `GET ${MINE.waba}/phone_numbers`);
  assert.ok(!calls.includes(`GET ${MINE.waba}`), "no hace falta preguntar otra vez");

  // Y la cuenta de otra empresa no se puede listar.
  const otra = service();
  await assert.rejects(() => otra.svc.connect({ accessToken: "token-de-A", wabaId: THEIRS.waba, mode: "coexistence" }), nest.BadRequestException);
  assert.deepEqual(otra.saved, []);
});
