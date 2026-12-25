/**
 * API de mensajes de marketing de Meta: por qué vía sale cada plantilla, qué
 * pasa cuando la vía nueva rechaza un envío y cómo se sabe si una cuenta ya
 * aceptó sus condiciones. Sin Meta: sus respuestas se simulan.
 *
 *   npm run test:marketingapi --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { explainWhatsappError } from "@crm/shared";
import {
  RouteMemory,
  failureToTell,
  marketingApiEnabled,
  retryRoute,
  routeFor,
} from "../src/modules/whatsapp/marketing-route.rules";
import { MarketingStatusCache, groupByWaba, readOnboarding } from "../src/modules/whatsapp/marketing-api-status";
import { MetaWhatsAppProvider } from "../src/modules/whatsapp/providers/meta-whatsapp.provider";
import { normalizeWebhook } from "../src/modules/whatsapp/webhook.types";
import { TemplateFillService, fillableOf } from "../src/modules/campaigns/template-fill.service";
import type { TemplateSendSpec } from "../src/modules/whatsapp/whatsapp-provider.interface";

const PHONE = "+51900000001";
const USER_ID = "PE.1234567890123456";

// ── Reglas ────────────────────────────────────────────────────

test("solo las plantillas de marketing van por la vía nueva", () => {
  const on = { to: PHONE, enabled: true };
  assert.equal(routeFor({ ...on, category: "MARKETING" }), "marketing_messages");
  assert.equal(routeFor({ ...on, category: "UTILITY" }), "messages");
  assert.equal(routeFor({ ...on, category: "AUTHENTICATION" }), "messages");
  assert.equal(routeFor({ ...on }), "messages", "sin categoría, la vía de siempre");
  assert.equal(routeFor({ ...on, category: null }), "messages");
});

test("apagada en el servidor, recién rechazada o a un usuario sin número: la vía de siempre", () => {
  assert.equal(routeFor({ to: PHONE, category: "MARKETING", enabled: false }), "messages");
  assert.equal(routeFor({ to: PHONE, category: "MARKETING", enabled: true, skip: true }), "messages");
  assert.equal(routeFor({ to: USER_ID, category: "MARKETING", enabled: true }), "messages");
});

test("el interruptor del servidor solo apaga con «off»", () => {
  assert.equal(marketingApiEnabled({}), true);
  assert.equal(marketingApiEnabled({ WHATSAPP_MARKETING_API: "" }), true);
  assert.equal(marketingApiEnabled({ WHATSAPP_MARKETING_API: "on" }), true);
  assert.equal(marketingApiEnabled({ WHATSAPP_MARKETING_API: "off" }), false);
  assert.equal(marketingApiEnabled({ WHATSAPP_MARKETING_API: " OFF " }), false);
});

test("si la vía nueva rechaza algo suyo, se reintenta por la de siempre", () => {
  for (const code of [134100, 134101, 134102, 131055, 131009, 100, 10, 200, 132018, null]) {
    assert.equal(retryRoute("marketing_messages", { status: 400, code }, true), "messages", `código ${code}`);
  }
  assert.equal(retryRoute("marketing_messages", { status: 500, code: 134102 }, true), "messages");
});

test("acceso caducado, límites de envío y cuenta bloqueada no se reintentan: fallarían igual", () => {
  for (const code of [190, 4, 80007, 130429, 131048, 131056, 368, 131031]) {
    assert.equal(retryRoute("marketing_messages", { status: 400, code }, true), null, `código ${code}`);
  }
  assert.equal(retryRoute("marketing_messages", { status: 401, code: null }, true), null);
  assert.equal(retryRoute("marketing_messages", { status: 403, code: 190 }, true), null);
  // Un 403 con otro código es un permiso de esa vía: por la de siempre puede salir.
  assert.equal(retryRoute("marketing_messages", { status: 403, code: 10 }, true), "messages");
});

test("por la vía de siempre solo se cambia cuando Meta dice que ahí ya no va el marketing", () => {
  assert.equal(retryRoute("messages", { status: 400, code: 131063 }, true), "marketing_messages");
  assert.equal(retryRoute("messages", { status: 400, code: 131063 }, false), null, "apagada: no se usa la nueva");
  assert.equal(retryRoute("messages", { status: 400, code: 132000 }, true), null);
  assert.equal(retryRoute("messages", { status: 400, code: null }, true), null);
});

test("con dos rechazos se cuenta el que explica algo", () => {
  const syncing = { status: 400, code: 134101 };
  assert.equal(failureToTell(syncing, { status: 400, code: 131063 }), "first");
  assert.equal(failureToTell(syncing, { status: 400, code: 132000 }), "second");
  assert.equal(failureToTell({ status: 400, code: 131063 }, { status: 400, code: 134102 }), "second");
});

test("la memoria de vías dura su rato y no crece sin límite", () => {
  const m = new RouteMemory(1000, 3);
  assert.equal(m.skip("a", 0), false);
  m.remember("a", 0);
  assert.equal(m.skip("a", 999), true);
  assert.equal(m.skip("a", 1000), false, "caducó");
  assert.equal(m.skip("a", 1001), false);
  m.remember("a", 0);
  m.remember("b", 0);
  m.remember("c", 0);
  m.remember("d", 500); // lleno y nada caducado: se vacía antes de anotar
  assert.equal(m.skip("a", 600), false);
  assert.equal(m.skip("d", 600), true);
});

// ── Envío contra un Meta simulado ─────────────────────────────

type Reply = { status: number; body: unknown };
const ok = (id: string): Reply => ({ status: 200, body: { messages: [{ id }] } });
const fail = (status: number, code: number, message = "x"): Reply => ({ status, body: { error: { code, message: `(#${code}) ${message}` } } });

/** Un proveedor con credenciales fijas y un Meta que contesta lo que se le diga, en orden. */
function setup(replies: Reply[]) {
  const calls: { route: string; body: Record<string, unknown> }[] = [];
  const marked: string[] = [];
  const connection = {
    resolveCreds: async () => ({ token: "t", phoneNumberId: "111", version: "v24.0" }),
    markError: async (id: string) => void marked.push(id),
  };
  const provider = new MetaWhatsAppProvider(connection as never, {} as never);
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const reply = replies.shift();
    if (!reply) throw new Error("Meta simulado: llamada de más");
    calls.push({ route: String(url).split("/").pop()!, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }) as typeof fetch;
  return { provider, calls, marked, restore: () => void (globalThis.fetch = real) };
}

const spec = (category?: TemplateSendSpec["category"], name = "promo"): TemplateSendSpec => ({
  name,
  language: "es",
  ...(category ? { category } : {}),
  header: null,
  buttons: [],
  bodyParams: ["Ana"],
});

test("una plantilla de marketing sale por /marketing_messages; una de utilidad, por /messages", async () => {
  const s = setup([ok("wamid.A"), ok("wamid.B"), ok("wamid.C")]);
  try {
    assert.deepEqual(await s.provider.sendTemplate(PHONE, spec("MARKETING")), { waMessageId: "wamid.A" });
    await s.provider.sendTemplate(PHONE, spec("UTILITY", "aviso"));
    await s.provider.sendTemplate(PHONE, spec(undefined, "vieja"));
    assert.deepEqual(s.calls.map((c) => c.route), ["marketing_messages", "messages", "messages"]);
    // Lo mismo que se manda por la Cloud API, más el tipo de destinatario que pide la vía nueva.
    assert.equal(s.calls[0]!.body.recipient_type, "individual");
    assert.equal(s.calls[0]!.body.to, PHONE);
    assert.deepEqual((s.calls[0]!.body.template as { name: string }).name, "promo");
    assert.equal("recipient_type" in s.calls[1]!.body, false, "la vía de siempre no cambia");
  } finally {
    s.restore();
  }
});

test("si la vía nueva aún prepara la plantilla, sale por la de siempre y los siguientes van directos", async () => {
  const s = setup([fail(400, 134101, "Your template is still syncing"), ok("wamid.cloud"), ok("wamid.cloud2"), ok("wamid.otra")]);
  try {
    assert.deepEqual(await s.provider.sendTemplate(PHONE, spec("MARKETING")), { waMessageId: "wamid.cloud" });
    assert.deepEqual(await s.provider.sendTemplate("+51900000002", spec("MARKETING")), { waMessageId: "wamid.cloud2" });
    // Otra plantilla no hereda el rodeo.
    await s.provider.sendTemplate(PHONE, spec("MARKETING", "otra"));
    assert.deepEqual(s.calls.map((c) => c.route), ["marketing_messages", "messages", "messages", "marketing_messages"]);
    assert.equal(s.marked.length, 0);
  } finally {
    s.restore();
  }
});

test("acceso caducado o límite de envíos: un solo intento y el motivo claro", async () => {
  const s = setup([fail(401, 190, "token"), fail(400, 130429, "Rate limit hit")]);
  try {
    await assert.rejects(s.provider.sendTemplate(PHONE, spec("MARKETING")), /El acceso al número caducó/);
    assert.deepEqual(s.marked, ["111"], "el número queda marcado para volver a conectarlo");
    await assert.rejects(s.provider.sendTemplate(PHONE, spec("MARKETING", "otra")), /límite de envíos por segundo/);
    assert.deepEqual(s.calls.map((c) => c.route), ["marketing_messages", "marketing_messages"]);
  } finally {
    s.restore();
  }
});

test("si fallan las dos vías, se cuenta el motivo que sirve", async () => {
  // Tras el cierre: la nueva no puede y la antigua ya no acepta marketing.
  const closed = setup([fail(500, 134102, "Template unavailable for use"), fail(400, 131063, "Marketing templates disabled for Cloud API")]);
  try {
    await assert.rejects(closed.provider.sendTemplate(PHONE, spec("MARKETING")), /no está disponible en la API de mensajes de marketing.*Meta #134102/);
  } finally {
    closed.restore();
  }
  // El envío está mal de verdad: manda lo que dice la vía de siempre.
  const wrong = setup([fail(400, 134101), fail(400, 132000, "Number of parameters does not match"), ok("wamid.Z")]);
  try {
    await assert.rejects(wrong.provider.sendTemplate(PHONE, spec("MARKETING")), /La cantidad de variables no coincide.*Meta #132000/);
    // Como la de siempre tampoco pudo, el siguiente vuelve a probar por la nueva.
    await wrong.provider.sendTemplate(PHONE, spec("MARKETING"));
    assert.deepEqual(wrong.calls.map((c) => c.route), ["marketing_messages", "messages", "marketing_messages"]);
  } finally {
    wrong.restore();
  }
});

test("una plantilla que Meta pasó a marketing sale por la vía nueva aunque aquí conste de utilidad", async () => {
  const s = setup([fail(400, 131063), ok("wamid.mm"), ok("wamid.mm2")]);
  try {
    assert.deepEqual(await s.provider.sendTemplate(PHONE, spec("UTILITY")), { waMessageId: "wamid.mm" });
    await s.provider.sendTemplate(PHONE, spec("UTILITY"));
    assert.deepEqual(s.calls.map((c) => c.route), ["messages", "marketing_messages", "marketing_messages"]);
  } finally {
    s.restore();
  }
});

test("con la vía nueva apagada en el servidor, todo sale como antes", async () => {
  const before = process.env.WHATSAPP_MARKETING_API;
  process.env.WHATSAPP_MARKETING_API = "off";
  const s = setup([ok("wamid.A"), fail(400, 131063)]);
  try {
    await s.provider.sendTemplate(PHONE, spec("MARKETING"));
    await assert.rejects(s.provider.sendTemplate(PHONE, spec("MARKETING")), /Meta #131063/);
    assert.deepEqual(s.calls.map((c) => c.route), ["messages", "messages"]);
  } finally {
    s.restore();
    if (before === undefined) delete process.env.WHATSAPP_MARKETING_API;
    else process.env.WHATSAPP_MARKETING_API = before;
  }
});

test("los mensajes que no son plantilla nunca cambian de vía ni se reintentan", async () => {
  const s = setup([ok("wamid.T"), fail(400, 131063)]);
  try {
    await s.provider.sendText(PHONE, "hola");
    await assert.rejects(s.provider.sendText(PHONE, "hola"), /Meta #131063/);
    assert.deepEqual(s.calls.map((c) => c.route), ["messages", "messages"]);
  } finally {
    s.restore();
  }
});

test("a un usuario de WhatsApp sin número se le envía por la vía de siempre, en `recipient`", async () => {
  const s = setup([ok("wamid.U")]);
  try {
    await s.provider.sendTemplate(USER_ID, spec("MARKETING"));
    assert.equal(s.calls[0]!.route, "messages");
    assert.equal(s.calls[0]!.body.recipient, USER_ID);
    assert.equal("to" in s.calls[0]!.body, false);
  } finally {
    s.restore();
  }
});

// ── La categoría llega hasta el envío ─────────────────────────

test("la categoría guardada de la plantilla viaja hasta el envío", async () => {
  const fills = new TemplateFillService({} as never, {} as never);
  const row = { id: "t1", name: "promo", language: "es", header: null, buttons: [], body: "Hola", readOnly: false };
  const contact = { name: null, phone: PHONE };
  const fill = { body: [], urlButtons: [] };
  assert.equal((await fills.build(fillableOf({ ...row, category: "MARKETING" }), fill, contact)).category, "MARKETING");
  assert.equal((await fills.build(fillableOf({ ...row, category: "UTILITY" }), fill, contact)).category, "UTILITY");
  assert.equal("category" in (await fills.build(fillableOf(row), fill, contact)), false);
  assert.equal("category" in (await fills.build(fillableOf({ ...row, category: "OTRA" }), fill, contact)), false);
});

// ── ¿Aceptó ya la cuenta? ─────────────────────────────────────

test("lo que dice Meta de una cuenta se lee como aceptó, falta o no se sabe", () => {
  assert.equal(readOnboarding("ONBOARDED"), "accepted");
  assert.equal(readOnboarding("ELIGIBLE"), "pending");
  assert.equal(readOnboarding({ status: "TERM_OF_SERVICE_SIGNED", time: 1 }), "accepted");
  assert.equal(readOnboarding({ status: "REQUEST_SENT" }), "pending");
  assert.equal(readOnboarding({ status: "NOT_STARTED" }), "pending");
  for (const v of [undefined, null, "", "INELIGIBLE", {}, 3]) assert.equal(readOnboarding(v), "unknown");
});

test("los números se agrupan por su cuenta de WhatsApp", () => {
  const row = (wabaId: string | null, phoneNumberId: string, o: Partial<{ label: string; displayPhoneNumber: string; accessToken: string }> = {}) => ({
    wabaId,
    phoneNumberId,
    accessToken: o.accessToken ?? `tok-${phoneNumberId}`,
    displayPhoneNumber: o.displayPhoneNumber ?? null,
    label: o.label ?? null,
  });
  assert.deepEqual(
    groupByWaba([
      row("W1", "1", { label: "Ventas", displayPhoneNumber: "+51 900 000 001" }),
      row("W2", "2", { displayPhoneNumber: "+51 900 000 002" }),
      row("W1", "3"),
      row(null, "4"),
      row("W3", "5", { accessToken: "" }),
    ]),
    [
      { wabaId: "W1", token: "tok-1", numbers: ["Ventas", "3"] },
      { wabaId: "W2", token: "tok-2", numbers: ["+51 900 000 002"] },
    ],
  );
});

test("la respuesta de Meta se guarda un rato; «comprobar ahora» la renueva salvo que ya haya aceptado", () => {
  const c = new MarketingStatusCache();
  const min = 60_000;
  assert.equal(c.get("W", false, 0), null);
  c.set("W", "pending", 0);
  assert.equal(c.get("W", false, 9 * min), "pending");
  assert.equal(c.get("W", false, 10 * min), null, "a los 10 minutos se vuelve a preguntar");
  assert.equal(c.get("W", true, 14_000), "pending", "dos pulsaciones seguidas no llaman dos veces a Meta");
  assert.equal(c.get("W", true, 15_000), null);
  c.set("W", "unknown", 0);
  assert.equal(c.get("W", false, 2 * min), null);
  c.set("W", "accepted", 0);
  assert.equal(c.get("W", true, 5 * 60 * min), "accepted", "aceptar no se deshace");
  assert.equal(c.get("W", false, 6 * 60 * min), null);
});

test("el aviso de Meta «aceptó las condiciones» se reconoce por la cuenta que trae dentro", () => {
  const body = (value: Record<string, unknown>) => ({
    object: "whatsapp_business_account",
    entry: [{ id: "NEGOCIO_DE_LA_PLATAFORMA", time: 1, changes: [{ field: "account_update", value }] }],
  });
  assert.deepEqual(normalizeWebhook(body({ event: "MM_LITE_TERMS_SIGNED", waba_info: { owner_business_id: "B1", waba_id: "W1" } })), [
    { kind: "marketing_terms", wabaId: "W1" },
  ]);
  // Otros avisos de la cuenta, o uno sin cuenta, no generan nada.
  assert.deepEqual(normalizeWebhook(body({ event: "PARTNER_ADDED", waba_info: { waba_id: "W1" } })), []);
  assert.deepEqual(normalizeWebhook(body({ event: "MM_LITE_TERMS_SIGNED" })), []);
});

test("los rechazos nuevos de Meta se explican en claro", () => {
  assert.match(explainWhatsappError({ code: 131063, message: "(#131063) Marketing templates disabled for Cloud API" }), /^Meta ya no envía plantillas de marketing por la vía antigua/);
  assert.match(explainWhatsappError({ code: 134101, message: "(#134101) Your template is still syncing" }), /Reintenta en unos 10 minutos \(Meta #134101/);
  assert.match(explainWhatsappError({ code: 131066 }), /calidad de la plantilla o por el precio máximo/);
  assert.match(explainWhatsappError({ code: 134100 }), /solo acepta plantillas de marketing/);
});
