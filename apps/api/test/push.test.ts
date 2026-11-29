/**
 * Avisos al celular: la cuenta de Firebase y lo que se dice cuando no sirve, a
 * quién le toca cada aviso, el texto que llega, y el envío.
 *
 * Sin base de datos y sin internet. Firebase y Google son un servidor que se
 * levanta dentro de la propia prueba y comprueba la firma de verdad: lo que se
 * manda, lo que se entiende de cada respuesta y qué se hace con cada celular.
 *
 *   npm run test:push --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Logger } from "@nestjs/common";
import { DEFAULT_PUSH_PREFS, effectivePushPrefs } from "@crm/shared";
import type { PrismaService } from "../src/infra/prisma/prisma.service";
import { explainPushError, fcmMessage, FcmSender, NoPushSender, readSendResponse, type PushMessage, type PushResult, type PushSender } from "../src/modules/push/fcm.sender";
import { describePushConfig, pushConfig, PushConfigError } from "../src/modules/push/push.config";
import { createPushSender } from "../src/modules/push/push.module";
import { aiAnswersAlone, chatNotice, noticeLocale, testNotice, wantsNotice, type NoticeConversation, type NoticeUser } from "../src/modules/push/push.rules";
import { PushService } from "../src/modules/push/push.service";

// Los fallos que aquí se provocan a propósito no tienen que llenar la salida.
Logger.overrideLogger(false);

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const ACCOUNT = {
  type: "service_account",
  project_id: "driony-app",
  private_key_id: "clave-1",
  private_key: privateKey,
  client_email: "avisos@driony-app.iam.gserviceaccount.com",
  token_uri: "https://oauth2.googleapis.com/token",
};
const asEnv = (account: unknown = ACCOUNT) => ({ FCM_SERVICE_ACCOUNT: JSON.stringify(account) });

// ── La cuenta de Firebase ──────────────────────────────────────────────────

test("sin la variable no hay avisos, y no es un error", () => {
  assert.equal(pushConfig({}), null);
  assert.equal(pushConfig({ FCM_SERVICE_ACCOUNT: "  " }), null);
  assert.match(describePushConfig(null).join("\n"), /sin configurar/);
  const sender = createPushSender({});
  assert.equal(sender.ready, false);
});

test("el archivo de la cuenta vale pegado tal cual, entre comillas o en base64", () => {
  const raw = JSON.stringify(ACCOUNT);
  for (const value of [raw, `'${raw}'`, Buffer.from(raw).toString("base64"), `"${Buffer.from(raw).toString("base64")}"`]) {
    const config = pushConfig({ FCM_SERVICE_ACCOUNT: value });
    assert.ok(config);
    assert.equal(config.projectId, "driony-app");
    assert.equal(config.clientEmail, ACCOUNT.client_email);
    assert.equal(config.privateKey, privateKey.trim());
    assert.equal(config.tokenUri, "https://oauth2.googleapis.com/token");
    assert.equal(config.apiUrl, "https://fcm.googleapis.com");
  }
});

test("los saltos de línea de la clave escritos como «\\n» se arreglan", () => {
  const config = pushConfig(asEnv({ ...ACCOUNT, private_key: privateKey.replace(/\n/g, "\\n") }));
  assert.equal(config?.privateKey, privateKey.trim());
});

test("un archivo que no es la cuenta de servicio se dice con todas sus faltas", () => {
  assert.throws(() => pushConfig({ FCM_SERVICE_ACCOUNT: "esto no es nada" }), (e: unknown) => e instanceof PushConfigError && /no se puede leer/.test(e.message));
  // El archivo de la app (google-services.json) es el que se suele pegar por error.
  assert.throws(
    () => pushConfig(asEnv({ project_info: { project_id: "driony-app" }, client: [] })),
    (e: unknown) => e instanceof PushConfigError && e.problems.length === 3 && /project_id/.test(e.message) && /private_key/.test(e.message),
  );
  assert.throws(() => pushConfig(asEnv({ ...ACCOUNT, type: "authorized_user" })), /no es una cuenta de servicio/);
  assert.throws(() => pushConfig(asEnv({ ...ACCOUNT, private_key: "abc" })), /no es una clave privada/);
});

test("una cuenta que no sirve no impide arrancar: sin avisos y con el motivo", () => {
  const sender = createPushSender({ FCM_SERVICE_ACCOUNT: "{mal" });
  assert.equal(sender.ready, false);
  assert.match(sender.problem ?? "", /FCM_SERVICE_ACCOUNT/);
});

test("al describir la configuración nunca sale la clave", () => {
  const text = describePushConfig(pushConfig(asEnv())).join("\n");
  assert.match(text, /driony-app/);
  assert.doesNotMatch(text, /PRIVATE KEY/);
  assert.ok(!text.includes(privateKey.slice(40, 80)));
});

// ── A quién le toca ────────────────────────────────────────────────────────

const convo = (over: Partial<NoticeConversation> = {}): NoticeConversation => ({ id: "c1", assignedAgentId: null, sourceId: null, aiAlone: false, ...over });
const person = (over: Partial<NoticeUser> = {}): NoticeUser => ({ id: "u1", role: "AGENT", isActive: true, permissions: null, pushPrefs: null, sourceIds: [], ...over });
const scope = (value: string) => ({ scope: value, sections: {}, actions: {} });

test("las preferencias que faltan nacen con su valor por defecto", () => {
  assert.deepEqual(effectivePushPrefs(null), DEFAULT_PUSH_PREFS);
  assert.deepEqual(effectivePushPrefs({ reply: false }), { ...DEFAULT_PUSH_PREFS, reply: false });
  assert.deepEqual(effectivePushPrefs("basura"), DEFAULT_PUSH_PREFS);
  assert.equal(DEFAULT_PUSH_PREFS.aiChats, false);
});

test("la IA atiende sola un chat en «Responde sola» que nadie ha pausado", () => {
  const now = new Date("2026-11-27T15:00:00Z");
  assert.equal(aiAnswersAlone({ aiMode: "AUTOPILOT", aiPausedUntil: null }, now), true);
  assert.equal(aiAnswersAlone({ aiMode: "AUTOPILOT", aiPausedUntil: new Date("2026-11-27T14:00:00Z") }, now), true);
  assert.equal(aiAnswersAlone({ aiMode: "AUTOPILOT", aiPausedUntil: new Date("2026-11-27T15:10:00Z") }, now), false);
  assert.equal(aiAnswersAlone({ aiMode: "COPILOT", aiPausedUntil: null }, now), false);
  assert.equal(aiAnswersAlone({ aiMode: "OFF", aiPausedUntil: null }, now), false);
});

test("cada persona recibe solo los avisos que quiere", () => {
  const admin = person({ role: "ADMIN" });
  assert.equal(wantsNotice(admin, "reply", convo()), true);
  assert.equal(wantsNotice(person({ role: "ADMIN", pushPrefs: { reply: false } }), "reply", convo()), false);
  assert.equal(wantsNotice(person({ role: "ADMIN", pushPrefs: { reply: false } }), "newChat", convo()), true);
  assert.equal(wantsNotice(person({ role: "ADMIN", isActive: false }), "reply", convo()), false);
});

test("si la IA atiende sola el chat no suena, salvo que se pida o que pase el chat", () => {
  const admin = person({ role: "ADMIN" });
  const solo = convo({ aiAlone: true });
  assert.equal(wantsNotice(admin, "reply", solo), false);
  assert.equal(wantsNotice(admin, "newChat", solo), false);
  assert.equal(wantsNotice(admin, "handoff", solo), true);
  const todo = person({ role: "ADMIN", pushPrefs: { aiChats: true } });
  assert.equal(wantsNotice(todo, "reply", solo), true);
  assert.equal(wantsNotice(todo, "newChat", solo), true);
});

test("un chat con responsable solo avisa a su responsable", () => {
  const mine = convo({ assignedAgentId: "u1" });
  assert.equal(wantsNotice(person({ id: "u1", permissions: scope("assigned") }), "reply", mine), true);
  assert.equal(wantsNotice(person({ id: "u2", role: "ADMIN" }), "reply", mine), false);
  assert.equal(wantsNotice(person({ id: "u2", permissions: scope("all") }), "handoff", mine), false);
});

test("un chat sin responsable avisa a quien lo puede ver", () => {
  const libre = convo({ sourceId: "s1" });
  assert.equal(wantsNotice(person({ role: "ADMIN" }), "reply", libre), true);
  assert.equal(wantsNotice(person({ permissions: scope("all") }), "reply", libre), true);
  assert.equal(wantsNotice(person({ permissions: scope("sources"), sourceIds: ["s1"] }), "reply", libre), true);
  assert.equal(wantsNotice(person({ permissions: scope("sources"), sourceIds: ["s2"] }), "reply", libre), false);
  assert.equal(wantsNotice(person({ permissions: scope("sources"), sourceIds: ["s1"] }), "reply", convo()), false);
  // Quien solo ve «sus» chats no recibe los que todavía no son de nadie.
  assert.equal(wantsNotice(person({ permissions: scope("assigned") }), "reply", libre), false);
});

// ── Lo que llega al celular ────────────────────────────────────────────────

test("el aviso lleva el nombre arriba, lo que dijo debajo y a qué chat abrir", () => {
  const reply = chatNotice({ kind: "reply", conversationId: "c9", contactName: "Lucía Rojas", text: "¿Tienen envío a Arequipa?" }, "es");
  assert.deepEqual(reply, {
    title: "Lucía Rojas",
    body: "¿Tienen envío a Arequipa?",
    data: { kind: "reply", conversationId: "c9", path: "/?c=c9" },
    tag: "chat-c9",
  });
  assert.equal(chatNotice({ kind: "newChat", conversationId: "c9", contactName: "Lucía", text: "Hola" }, "es").body, "Chat nuevo: Hola");
  assert.equal(chatNotice({ kind: "newChat", conversationId: "c9", contactName: "Lucía", text: "Hi" }, "en").body, "New chat: Hi");
  assert.equal(chatNotice({ kind: "handoff", conversationId: "c9", contactName: "Lucía", text: "pide hablar con una persona" }, "es").body, "La IA te pasó este chat: pide hablar con una persona");
  assert.equal(chatNotice({ kind: "handoff", conversationId: "c9", contactName: "Lucía", text: "" }, "en").body, "The AI handed you this chat");
});

test("un texto largo o con saltos de línea se recorta para que quepa", () => {
  const long = chatNotice({ kind: "reply", conversationId: "c1", contactName: "  ", text: `Hola\n\n  ${"muy largo ".repeat(40)}` }, "es");
  assert.equal(long.title, "Driony");
  assert.ok(long.body.length <= 180);
  assert.ok(long.body.endsWith("…"));
  assert.ok(!long.body.includes("\n"));
});

test("el idioma del aviso es el del celular; lo que no es inglés va en español", () => {
  assert.equal(noticeLocale("en-US"), "en");
  assert.equal(noticeLocale("EN"), "en");
  assert.equal(noticeLocale("es-PE"), "es");
  assert.equal(noticeLocale("pt-BR"), "es");
  assert.equal(noticeLocale(null), "es");
  assert.match(testNotice("es").body, /funcionan/);
  assert.match(testNotice("en").body, /work/);
});

test("el mensaje para Firebase: datos en texto, canal de Android y una sola línea por chat", () => {
  const m = fcmMessage("celular-1", { title: "Lucía", body: "Hola", data: { path: "/?c=c9" }, tag: "chat-c9" }) as {
    token: string;
    notification: { title: string; body: string };
    data: Record<string, string>;
    android: { priority: string; ttl: string; notification: Record<string, string> };
    apns: { headers: Record<string, string>; payload: { aps: Record<string, string> } };
  };
  assert.equal(m.token, "celular-1");
  assert.deepEqual(m.notification, { title: "Lucía", body: "Hola" });
  assert.deepEqual(m.data, { path: "/?c=c9" });
  assert.equal(m.android.priority, "HIGH");
  assert.deepEqual(m.android.notification, { channel_id: "chats", sound: "default", tag: "chat-c9" });
  assert.equal(m.apns.headers["apns-collapse-id"], "chat-c9");
  assert.equal(m.apns.payload.aps["thread-id"], "chat-c9");
  const sinMarca = fcmMessage("celular-1", { title: "a", body: "b", data: {} }) as { android: { notification: Record<string, string> } };
  assert.equal("tag" in sinMarca.android.notification, false);
});

// ── Qué se entiende de cada respuesta de Firebase ──────────────────────────

const fcmError = (code: number, status: string, message: string, errorCode?: string) => ({
  error: { code, status, message, details: errorCode ? [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode }] : [] },
});

test("cada respuesta de Firebase dice qué hacer con ese celular", () => {
  assert.deepEqual(readSendResponse(200, { name: "projects/x/messages/1" } as never), { ok: true });

  const gone = readSendResponse(404, fcmError(404, "NOT_FOUND", "Requested entity was not found.", "UNREGISTERED"));
  assert.deepEqual([gone.ok, !gone.ok && gone.gone, !gone.ok && gone.retry], [false, true, false]);

  const badToken = readSendResponse(400, fcmError(400, "INVALID_ARGUMENT", "The registration token is not a valid FCM registration token", "INVALID_ARGUMENT"));
  assert.equal(!badToken.ok && badToken.gone, true);

  // Un mensaje mal hecho es culpa nuestra: no se olvida el celular por eso.
  const badMessage = readSendResponse(400, fcmError(400, "INVALID_ARGUMENT", "Invalid value at 'message.data'", "INVALID_ARGUMENT"));
  assert.deepEqual([!badMessage.ok && badMessage.gone, !badMessage.ok && badMessage.retry], [false, false]);

  const otherProject = readSendResponse(403, fcmError(403, "PERMISSION_DENIED", "SenderId mismatch", "SENDER_ID_MISMATCH"));
  assert.equal(!otherProject.ok && otherProject.gone, true);

  for (const status of [429, 500, 503]) {
    const busy = readSendResponse(status, fcmError(status, "UNAVAILABLE", "The service is currently unavailable.", "UNAVAILABLE"));
    assert.deepEqual([!busy.ok && busy.gone, !busy.ok && busy.retry], [false, true]);
  }

  const denied = readSendResponse(403, fcmError(403, "PERMISSION_DENIED", "Firebase Cloud Messaging API has not been used in project 1 before or it is disabled."));
  assert.deepEqual([!denied.ok && denied.gone, !denied.ok && denied.retry], [false, false]);
  assert.match(!denied.ok ? denied.detail : "", /^PERMISSION_DENIED: Firebase Cloud Messaging API/);

  const html = readSendResponse(502, null);
  assert.equal(!html.ok && html.detail, "HTTP 502");
});

test("los fallos de configuración se explican para quien monta el servidor", () => {
  assert.match(explainPushError("invalid_grant: Invalid JWT Signature."), /clave nueva/);
  assert.match(explainPushError("PERMISSION_DENIED: Firebase Cloud Messaging API has not been used in project 1 before or it is disabled."), /habilitada/);
  assert.match(explainPushError("fetch failed (ENOTFOUND)"), /salida a internet/);
  assert.equal(explainPushError("algo raro"), "algo raro");
});

// ── El envío de verdad, contra un Google y un Firebase de prueba ───────────

interface FakeGoogle {
  url: string;
  tokenRequests: number;
  sends: Array<{ authorization: string; path: string; body: { validate_only?: boolean; message: { token: string } } }>;
  /** Estado HTTP que responderá el próximo envío a ese celular (una vez). */
  failNext: Map<string, number>;
  rejectTokens: boolean;
  close: () => Promise<void>;
}

async function fakeGoogle(): Promise<FakeGoogle> {
  const state: FakeGoogle = { url: "", tokenRequests: 0, sends: [], failNext: new Map(), rejectTokens: false, close: async () => undefined };
  let issued = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url === "/token") {
        state.tokenRequests++;
        const form = new URLSearchParams(raw);
        const jwt = form.get("assertion") ?? "";
        const [h, c, s] = jwt.split(".");
        const header = JSON.parse(Buffer.from(h ?? "", "base64url").toString());
        const claims = JSON.parse(Buffer.from(c ?? "", "base64url").toString());
        const signed = createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s ?? "", "base64url"));
        const good =
          !state.rejectTokens &&
          signed &&
          form.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" &&
          header.alg === "RS256" &&
          header.typ === "JWT" &&
          header.kid === "clave-1" &&
          claims.iss === ACCOUNT.client_email &&
          claims.scope === "https://www.googleapis.com/auth/firebase.messaging" &&
          claims.aud === `${state.url}/token` &&
          claims.exp - claims.iat === 3600 &&
          req.headers["content-type"] === "application/x-www-form-urlencoded";
        if (!good) return reply(400, { error: "invalid_grant", error_description: "Invalid JWT Signature." });
        return reply(200, { access_token: `permiso-${++issued}`, expires_in: 3600, token_type: "Bearer" });
      }
      const body = JSON.parse(raw) as FakeGoogle["sends"][number]["body"];
      const authorization = String(req.headers.authorization ?? "");
      state.sends.push({ authorization, path: req.url ?? "", body });
      if (!/^Bearer permiso-\d+$/.test(authorization)) return reply(401, fcmError(401, "UNAUTHENTICATED", "Request had invalid authentication credentials."));
      const token = body.message.token;
      const forced = state.failNext.get(token);
      if (forced) {
        state.failNext.delete(token);
        return reply(forced, fcmError(forced, forced === 401 ? "UNAUTHENTICATED" : "UNAVAILABLE", "fallo provocado", forced === 401 ? undefined : "UNAVAILABLE"));
      }
      if (token.startsWith("desinstalado")) return reply(404, fcmError(404, "NOT_FOUND", "Requested entity was not found.", "UNREGISTERED"));
      return reply(200, { name: `projects/driony-app/messages/${state.sends.length}` });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return state;
}

const senderFor = (google: FakeGoogle, over: Record<string, unknown> = {}): FcmSender => {
  const config = pushConfig({ ...asEnv({ ...ACCOUNT, token_uri: `${google.url}/token`, ...over }), FCM_API_URL: `${google.url}/` });
  assert.ok(config);
  return new FcmSender(config);
};

const HOLA: PushMessage = { title: "Lucía", body: "Hola", data: { path: "/?c=c9" }, tag: "chat-c9" };

test("envía con la cuenta de servicio: firma válida, un solo permiso para muchos envíos", async () => {
  const google = await fakeGoogle();
  try {
    const sender = senderFor(google);
    const results = await Promise.all([sender.send("celular-1", HOLA), sender.send("celular-2", HOLA), sender.send("celular-3", HOLA)]);
    assert.deepEqual(results, [{ ok: true }, { ok: true }, { ok: true }]);
    assert.equal(google.tokenRequests, 1, "tres envíos a la vez piden el permiso una sola vez");
    assert.deepEqual(await sender.send("celular-1", HOLA), { ok: true });
    assert.equal(google.tokenRequests, 1);
    const sent = google.sends[0]!;
    assert.equal(sent.path, "/v1/projects/driony-app/messages:send");
    assert.equal(sent.authorization, "Bearer permiso-1");
    assert.equal("validate_only" in sent.body, false);
  } finally {
    await google.close();
  }
});

test("el ensayo no entrega nada: va marcado para que Firebase solo lo revise", async () => {
  const google = await fakeGoogle();
  try {
    await senderFor(google).send("celular-1", HOLA, { dryRun: true });
    assert.equal(google.sends[0]!.body.validate_only, true);
  } finally {
    await google.close();
  }
});

test("un celular desinstalado se reconoce; uno ocupado se puede reintentar", async () => {
  const google = await fakeGoogle();
  try {
    const sender = senderFor(google);
    const gone = await sender.send("desinstalado-1", HOLA);
    assert.equal(!gone.ok && gone.gone, true);
    google.failNext.set("celular-1", 503);
    const busy = await sender.send("celular-1", HOLA);
    assert.deepEqual([!busy.ok && busy.gone, !busy.ok && busy.retry], [false, true]);
    assert.deepEqual(await sender.send("celular-1", HOLA), { ok: true });
  } finally {
    await google.close();
  }
});

test("si Firebase rechaza el permiso, el siguiente envío pide uno nuevo", async () => {
  const google = await fakeGoogle();
  try {
    const sender = senderFor(google);
    google.failNext.set("celular-1", 401);
    const denied = await sender.send("celular-1", HOLA);
    assert.equal(denied.ok, false);
    assert.deepEqual(await sender.send("celular-1", HOLA), { ok: true });
    assert.equal(google.tokenRequests, 2);
    assert.equal(google.sends.at(-1)!.authorization, "Bearer permiso-2");
  } finally {
    await google.close();
  }
});

test("una clave que Google no acepta, o un Google que no responde, no revientan: se dice", async () => {
  const google = await fakeGoogle();
  const sender = senderFor(google);
  google.rejectTokens = true;
  const rejected = await sender.send("celular-1", HOLA);
  assert.equal(rejected.ok, false);
  assert.match(!rejected.ok ? rejected.detail : "", /invalid_grant: Invalid JWT Signature/);
  assert.match(explainPushError(!rejected.ok ? rejected.detail : ""), /clave nueva/);
  await google.close();
  const down = await sender.send("celular-1", HOLA);
  assert.deepEqual([down.ok, !down.ok && down.retry, !down.ok && down.gone], [false, true, false]);
  assert.match(explainPushError(!down.ok ? down.detail : ""), /salida a internet/);
});

test("sin cuenta de Firebase no se envía nada y se dice por qué", async () => {
  const none = new NoPushSender("Falta FCM_SERVICE_ACCOUNT");
  assert.equal(none.ready, false);
  assert.deepEqual(await none.send(), { ok: false, gone: false, retry: false, detail: "Falta FCM_SERVICE_ACCOUNT" });
});

// ── El servicio: celulares, preferencias y reparto ─────────────────────────

interface Row {
  id: string;
  userId: string;
  pushToken: string;
  platform: string;
  locale: string | null;
  installationId: string | null;
  sessionId: string | null;
  isActive: boolean;
  lastSeenAt: Date;
}
interface Person {
  id: string;
  orgId: string;
  role: string;
  isActive: boolean;
  permissions: unknown;
  pushPrefs: unknown;
  sources: Array<{ sourceId: string }>;
}
interface Chat {
  id: string;
  orgId: string;
  assignedAgentId: string | null;
  aiMode: string;
  aiPausedUntil: Date | null;
  contact: { sourceId: string | null };
}

/** Lo justo de la base para este servicio, en memoria. */
function fakeDb(seed: { users?: Person[]; devices?: Array<Partial<Row> & { userId: string; pushToken: string }>; chats?: Chat[] } = {}) {
  let n = 0;
  const users = seed.users ?? [];
  const chats = seed.chats ?? [];
  const devices: Row[] = (seed.devices ?? []).map((d) => ({ id: `d${++n}`, platform: "ANDROID", locale: null, installationId: null, sessionId: "s1", isActive: true, lastSeenAt: new Date(0), ...d }));
  /** Sesiones cerradas o caducadas: sus celulares no reciben nada. */
  const closed = new Set<string>();
  // Lo que en la base hace el filtro por sesión abierta.
  const receiving = (d: Row) => d.isActive && !!d.sessionId && !closed.has(d.sessionId);
  const db = {
    devices,
    users,
    closed,
    broken: false,
    device: {
      upsert: async ({ where, update, create }: { where: { pushToken: string }; update: Partial<Row>; create: Omit<Row, "id"> }) => {
        const found = devices.find((d) => d.pushToken === where.pushToken);
        if (found) Object.assign(found, update);
        else devices.push({ id: `d${++n}`, ...create });
      },
      deleteMany: async ({ where }: { where: { id?: { in: string[] }; userId?: string; pushToken?: string | { not: string }; installationId?: string } }) => {
        const match = (d: Row) =>
          (!where.id || where.id.in.includes(d.id)) &&
          (!where.userId || d.userId === where.userId) &&
          (!where.installationId || d.installationId === where.installationId) &&
          (where.pushToken === undefined || (typeof where.pushToken === "string" ? d.pushToken === where.pushToken : d.pushToken !== where.pushToken.not));
        const before = devices.length;
        for (let i = devices.length - 1; i >= 0; i--) if (match(devices[i]!)) devices.splice(i, 1);
        return { count: before - devices.length };
      },
      findMany: async ({ where }: { where: { userId: string } }) => devices.filter((d) => d.userId === where.userId && receiving(d)),
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const u = users.find((x) => x.id === where.id);
        return u ? { ...u, devices: devices.filter((d) => d.userId === u.id && receiving(d)) } : null;
      },
      update: async ({ where, data }: { where: { id: string }; data: { pushPrefs: unknown } }) => {
        const u = users.find((x) => x.id === where.id)!;
        u.pushPrefs = data.pushPrefs;
        return u;
      },
      findMany: async ({ where }: { where: { orgId: string } }) => {
        if (db.broken) throw new Error("la base no responde");
        return users
          .filter((u) => u.orgId === where.orgId && u.isActive)
          .map((u) => ({ ...u, devices: devices.filter((d) => d.userId === u.id && receiving(d)) }))
          .filter((u) => u.devices.length);
      },
    },
    conversation: {
      findUnique: async ({ where }: { where: { id: string } }) => chats.find((c) => c.id === where.id) ?? null,
    },
  };
  return db;
}

/** Un Firebase de mentira para el servicio: apunta qué se mandó a cada celular. */
function fakeSender(behaviour: Record<string, PushResult[]> = {}): PushSender & { sent: Array<{ token: string; message: PushMessage }> } {
  const sent: Array<{ token: string; message: PushMessage }> = [];
  return {
    ready: true,
    problem: null,
    sent,
    async send(token, message) {
      sent.push({ token, message });
      return behaviour[token]?.shift() ?? { ok: true };
    },
  };
}

const service = (db: ReturnType<typeof fakeDb>, sender: PushSender) => new PushService(db as unknown as PrismaService, sender, 0);
const admin = (id: string, over: Partial<Person> = {}): Person => ({ id, orgId: "o1", role: "ADMIN", isActive: true, permissions: null, pushPrefs: null, sources: [], ...over });
const chat = (over: Partial<Chat> = {}): Chat => ({ id: "c1", orgId: "o1", assignedAgentId: null, aiMode: "COPILOT", aiPausedUntil: null, contact: { sourceId: null }, ...over });
const TOKEN = "celular-de-ana-0123456789";
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("el celular se apunta, vuelve a apuntarse sin duplicarse y puede cambiar de persona", async () => {
  const db = fakeDb({ users: [admin("ana"), admin("luis")] });
  const push = service(db, fakeSender());
  await push.register("ana", "s-ana", { token: TOKEN, platform: "ANDROID", locale: "es-PE", installationId: "inst-1" });
  await push.register("ana", "s-ana", { token: TOKEN, platform: "ANDROID", locale: "es-PE", installationId: "inst-1" });
  assert.equal(db.devices.length, 1);
  assert.equal(db.devices[0]!.locale, "es-PE");
  // Otra persona inicia sesión en ese mismo celular: los avisos pasan a ser para ella.
  await push.register("luis", "s-luis", { token: TOKEN, platform: "ANDROID" });
  assert.deepEqual(db.devices.map((d) => [d.userId, d.sessionId]), [["luis", "s-luis"]]);
});

test("cuando Firebase cambia la dirección del celular, la anterior de esa instalación se olvida", async () => {
  const db = fakeDb({ users: [admin("ana")] });
  const push = service(db, fakeSender());
  await push.register("ana", "s-ana", { token: TOKEN, platform: "ANDROID", installationId: "inst-1" });
  await push.register("ana", "s-ana", { token: `${TOKEN}-nuevo`, platform: "ANDROID", installationId: "inst-1" });
  assert.deepEqual(db.devices.map((d) => d.pushToken), [`${TOKEN}-nuevo`]);
});

test("al cerrar sesión en el celular deja de recibir; nadie borra el celular de otro", async () => {
  const db = fakeDb({ users: [admin("ana"), admin("luis")], devices: [{ userId: "ana", pushToken: TOKEN }] });
  const push = service(db, fakeSender());
  await push.unregister("luis", TOKEN);
  assert.equal(db.devices.length, 1);
  await push.unregister("ana", TOKEN);
  assert.equal(db.devices.length, 0);
});

test("el estado: si el servidor puede enviar, las preferencias y los celulares", async () => {
  const db = fakeDb({ users: [admin("ana", { pushPrefs: { reply: false } })], devices: [{ userId: "ana", pushToken: TOKEN, lastSeenAt: new Date("2026-11-27T10:00:00Z") }] });
  const state = await service(db, fakeSender()).state("ana");
  assert.equal(state.available, true);
  assert.deepEqual(state.prefs, { ...DEFAULT_PUSH_PREFS, reply: false });
  assert.deepEqual(state.devices, [{ id: "d1", platform: "ANDROID", lastSeenAt: "2026-11-27T10:00:00.000Z" }]);
  assert.equal((await service(db, new NoPushSender("x")).state("ana")).available, false);
});

test("cambiar una preferencia conserva las demás", async () => {
  const db = fakeDb({ users: [admin("ana", { pushPrefs: { reply: false } })] });
  const state = await service(db, fakeSender()).updatePrefs("ana", { aiChats: true });
  assert.deepEqual(state.prefs, { newChat: true, reply: false, handoff: true, aiChats: true });
  assert.deepEqual(db.users[0]!.pushPrefs, { newChat: true, reply: false, handoff: true, aiChats: true });
});

test("reparte el aviso a quien le toca, cada celular en su idioma", async () => {
  const db = fakeDb({
    users: [admin("ana"), admin("luis", { pushPrefs: { reply: false } }), admin("eva", { orgId: "o2" }), admin("sin-celular")],
    devices: [
      { userId: "ana", pushToken: "ana-android", locale: "es-PE" },
      { userId: "ana", pushToken: "ana-iphone", locale: "en-US", platform: "IOS" },
      { userId: "luis", pushToken: "luis-android" },
      { userId: "eva", pushToken: "eva-android" },
    ],
    chats: [chat()],
  });
  const sender = fakeSender();
  const result = await service(db, sender).deliver({ kind: "newChat", conversationId: "c1", contactName: "Lucía", text: "Hola" });
  assert.deepEqual(result, { sent: 3, failed: 0, forgotten: 0 });
  assert.deepEqual(
    sender.sent.map((s) => [s.token, s.message.body]).sort(),
    [
      ["ana-android", "Chat nuevo: Hola"],
      ["ana-iphone", "New chat: Hola"],
      ["luis-android", "Chat nuevo: Hola"],
    ],
  );
  // Luis no quiere «un cliente responde»; Eva es de otra empresa y nunca lo recibe.
  sender.sent.length = 0;
  await service(db, sender).deliver({ kind: "reply", conversationId: "c1", contactName: "Lucía", text: "¿Siguen ahí?" });
  assert.deepEqual(sender.sent.map((s) => s.token).sort(), ["ana-android", "ana-iphone"]);
});

test("un chat que la IA atiende sola no suena hasta que pasa el chat", async () => {
  const db = fakeDb({ users: [admin("ana")], devices: [{ userId: "ana", pushToken: "ana-android" }], chats: [chat({ aiMode: "AUTOPILOT" })] });
  const sender = fakeSender();
  const push = service(db, sender);
  assert.deepEqual(await push.deliver({ kind: "reply", conversationId: "c1", contactName: "Lucía", text: "Hola" }), { sent: 0, failed: 0, forgotten: 0 });
  assert.equal((await push.deliver({ kind: "handoff", conversationId: "c1", contactName: "Lucía", text: "pide una persona" })).sent, 1);
  assert.equal(sender.sent[0]!.message.body, "La IA te pasó este chat: pide una persona");
});

test("al cerrar la sesión, ese celular deja de recibir avisos", async () => {
  const db = fakeDb({
    users: [admin("ana")],
    devices: [
      { userId: "ana", pushToken: "ana-celular", sessionId: "s-celular" },
      { userId: "ana", pushToken: "ana-tablet", sessionId: "s-tablet" },
    ],
    chats: [chat()],
  });
  const sender = fakeSender();
  const push = service(db, sender);
  db.closed.add("s-celular");
  assert.equal((await push.deliver({ kind: "reply", conversationId: "c1", contactName: "Lucía", text: "Hola" })).sent, 1);
  assert.deepEqual(sender.sent.map((s) => s.token), ["ana-tablet"]);
  assert.equal((await push.state("ana")).devices.length, 1);
  db.closed.add("s-tablet");
  assert.match((await push.sendTest("ana")).problem ?? "", /Ningún celular tuyo/);
});

test("un celular que Firebase ya no reconoce se olvida; uno ocupado se reintenta una vez", async () => {
  const db = fakeDb({
    users: [admin("ana")],
    devices: [
      { userId: "ana", pushToken: "viejo" },
      { userId: "ana", pushToken: "ocupado" },
      { userId: "ana", pushToken: "caido" },
    ],
    chats: [chat()],
  });
  const sender = fakeSender({
    viejo: [{ ok: false, gone: true, retry: false, detail: "UNREGISTERED" }],
    ocupado: [{ ok: false, gone: false, retry: true, detail: "UNAVAILABLE" }],
    caido: [
      { ok: false, gone: false, retry: true, detail: "UNAVAILABLE" },
      { ok: false, gone: false, retry: true, detail: "UNAVAILABLE" },
    ],
  });
  const result = await service(db, sender).deliver({ kind: "reply", conversationId: "c1", contactName: "Lucía", text: "Hola" });
  assert.deepEqual(result, { sent: 1, failed: 2, forgotten: 1 });
  assert.deepEqual(db.devices.map((d) => d.pushToken).sort(), ["caido", "ocupado"]);
  assert.equal(sender.sent.filter((s) => s.token === "ocupado").length, 2);
  assert.equal(sender.sent.filter((s) => s.token === "viejo").length, 1);
});

test("de la bandeja al celular: mensaje nuevo, respuesta y traspaso; lo viejo no suena", async () => {
  const db = fakeDb({ users: [admin("ana")], devices: [{ userId: "ana", pushToken: "ana-android" }], chats: [chat()] });
  const sender = fakeSender();
  const push = service(db, sender);
  push.onInboxChanged({ conversationId: "c1", orgId: "o1" });
  push.onInboxChanged({ conversationId: "c1", orgId: "o1", inbound: { contactName: "Lucía", preview: "Hola", isNew: true } });
  push.onInboxChanged({ conversationId: "c1", orgId: "o1", inbound: { contactName: "Lucía", preview: "¿Precio?", isNew: false } });
  push.onInboxChanged({ conversationId: "c1", orgId: "o1", inbound: { contactName: "Lucía", preview: "de hace un mes", stale: true } });
  push.onInboxChanged({ conversationId: "c1", orgId: "o1", handoff: { contactName: "Lucía", reason: "pide una persona" } });
  await settle();
  assert.deepEqual(sender.sent.map((s) => s.message.body).sort(), ["Chat nuevo: Hola", "La IA te pasó este chat: pide una persona", "¿Precio?"]);
  assert.ok(sender.sent.every((s) => s.message.data.path === "/?c=c1" && s.message.tag === "chat-c1"));
});

test("un aviso que falla nunca rompe a quien avisó, y sin Firebase no se intenta", async () => {
  const db = fakeDb({ users: [admin("ana")], devices: [{ userId: "ana", pushToken: "ana-android" }], chats: [chat()] });
  db.broken = true;
  const sender = fakeSender();
  service(db, sender).onInboxChanged({ conversationId: "c1", orgId: "o1", inbound: { contactName: "Lucía", preview: "Hola" } });
  service(db, sender).onInboxChanged({ conversationId: "no-existe", orgId: "o1", inbound: { contactName: "Lucía", preview: "Hola" } });
  await settle();
  assert.equal(sender.sent.length, 0);

  db.broken = false;
  const off = new NoPushSender("Falta FCM_SERVICE_ACCOUNT");
  service(db, off).onInboxChanged({ conversationId: "c1", orgId: "o1", inbound: { contactName: "Lucía", preview: "Hola" } });
  assert.deepEqual(await service(db, off).deliver({ kind: "reply", conversationId: "c1", contactName: "Lucía", text: "Hola" }), { sent: 0, failed: 0, forgotten: 0 });
});

test("«Probar aviso» dice qué falta cuando no puede llegar", async () => {
  const db = fakeDb({ users: [admin("ana"), admin("luis")], devices: [{ userId: "ana", pushToken: "ana-android", locale: "en" }] });
  const sender = fakeSender();
  assert.deepEqual(await service(db, sender).sendTest("ana"), { sent: 1, problem: null });
  assert.equal(sender.sent[0]!.message.body, "Notifications work on this phone.");
  assert.match((await service(db, sender).sendTest("luis")).problem ?? "", /Ningún celular tuyo/);
  assert.match((await service(db, new NoPushSender("x")).sendTest("ana")).problem ?? "", /todavía no tiene configurados/);
  const failing = fakeSender({ "ana-android": [{ ok: false, gone: false, retry: false, detail: "PERMISSION_DENIED" }] });
  assert.match((await service(db, failing).sendTest("ana")).problem ?? "", /no entregó/);
});
