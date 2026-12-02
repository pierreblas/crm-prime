/**
 * La pasarela de pagos: la firma de Flow, cómo se le habla (qué ruta, qué
 * parámetros, en qué formato), cómo se leen sus respuestas y la pasarela
 * simulada que usan las pruebas y el desarrollo.
 *
 *   npm run test:billinggateway --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { flowSign } from "../src/modules/billing/gateway/flow-sign";
import { FlowGateway, FlowRefusal, flowMessageEs } from "../src/modules/billing/gateway/flow.gateway";
import { FakeGateway } from "../src/modules/billing/gateway/fake.gateway";
import { GatewayUnavailableError, createGateway } from "../src/modules/billing/gateway";

const API = "https://sandbox.flow.cl/api";
const KEY = "1F90971E-8276-4715-97FF-2BLG5030EE3B";
const SECRET = "secreto-de-prueba";

type Call = { url: string; method: string; body: string | null; contentType: string | null };

/** fetch de mentira: apunta cada llamada y responde lo que diga `reply` según la ruta. */
function fakeFetch(reply: (path: string) => { status?: number; json: unknown }) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method ?? "GET", body: (init?.body as string) ?? null, contentType: headers.get("content-type") });
    const path = new URL(url).pathname.replace(/^\/api\//, "");
    const r = reply(path);
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, impl };
}
const form = (body: string | null) => Object.fromEntries(new URLSearchParams(body ?? ""));
const query = (url: string) => Object.fromEntries(new URL(url).searchParams);
/** La firma esperada de unos parámetros (sin «s»), calculada aquí aparte. */
function expectedSig(params: Record<string, string>): string {
  const toSign = Object.keys(params)
    .filter((k) => k !== "s")
    .sort()
    .map((k) => `${k}${params[k]}`)
    .join("");
  return createHmac("sha256", SECRET).update(toSign).digest("hex");
}

test("la firma de Flow: parámetros ordenados por nombre, nombre y valor pegados, HMAC-SHA256", () => {
  const s = flowSign({ currency: "CLP", apiKey: "XXXX-XXXX-XXXX", amount: 5000 }, "k");
  assert.equal(s, createHmac("sha256", "k").update("amount5000apiKeyXXXX-XXXX-XXXXcurrencyCLP").digest("hex"));
  assert.equal(flowSign({ s: "lo-que-sea", b: "2", a: "1" }, "k"), createHmac("sha256", "k").update("a1b2").digest("hex"), "«s» no se firma");
});

test("pago en la página de Flow: POST a payment/create, formulario firmado, y la URL con el token", async () => {
  const { calls, impl } = fakeFetch(() => ({ json: { url: "https://sandbox.flow.cl/app/web/pay.php", token: "tok123", flowOrder: 8765 } }));
  const flow = new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl);

  const out = await flow.createCheckout({
    orderId: "pay_1",
    amountCents: 1550,
    currency: "USD",
    subject: "Driony · Plan Pro, 1 mes",
    email: "admin@acme.test",
    confirmUrl: "https://api.driony.com/api/v1/billing/gateway/confirm",
    returnUrl: "https://api.driony.com/api/v1/billing/gateway/return?p=pay_1",
  });

  assert.deepEqual(out, { url: "https://sandbox.flow.cl/app/web/pay.php?token=tok123", token: "tok123", gatewayOrder: "8765" });
  assert.equal(calls.length, 1);
  const c = calls[0]!;
  assert.equal(c.method, "POST");
  assert.equal(c.url, `${API}/payment/create`);
  assert.equal(c.contentType, "application/x-www-form-urlencoded");
  const p = form(c.body);
  assert.equal(p.commerceOrder, "pay_1");
  assert.equal(p.amount, "15.5", "los centavos van como decimales");
  assert.equal(p.currency, "USD");
  assert.equal(p.email, "admin@acme.test");
  assert.equal(p.paymentMethod, "9", "todos los medios de pago");
  assert.equal(p.urlConfirmation, "https://api.driony.com/api/v1/billing/gateway/confirm");
  assert.equal(p.urlReturn, "https://api.driony.com/api/v1/billing/gateway/return?p=pay_1");
  assert.equal(p.apiKey, KEY);
  assert.equal(p.s, expectedSig(p));
  assert.ok(!c.body!.includes(SECRET), "la clave secreta nunca viaja");
});

test("estado de un pago: GET a payment/getStatus firmado, y cada estado de Flow en el nuestro", async () => {
  const statuses: Record<number, string> = { 1: "pending", 2: "paid", 3: "failed", 4: "canceled" };
  for (const [flowStatus, ours] of Object.entries(statuses)) {
    const { calls, impl } = fakeFetch(() => ({
      json: {
        flowOrder: 8765,
        commerceOrder: "pay_1",
        status: Number(flowStatus),
        currency: "USD",
        amount: "49.00",
        paymentData: { media: "Webpay", amount: 49, currency: "USD" },
      },
    }));
    const flow = new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl);
    const g = await flow.getPayment("tok123");
    assert.equal(g.status, ours, `Flow ${flowStatus}`);
    assert.equal(g.orderId, "pay_1");
    assert.equal(g.amountCents, 4900);
    assert.equal(g.currency, "USD");
    assert.equal(g.gatewayOrder, "8765");
    assert.equal(g.mediaLabel, "Webpay");
    const c = calls[0]!;
    assert.equal(c.method, "GET");
    assert.equal(new URL(c.url).pathname, "/api/payment/getStatus");
    const q = query(c.url);
    assert.equal(q.token, "tok123");
    assert.equal(q.s, expectedSig(q));
  }
});

test("el medio de pago se dice en palabras, no con lo que escribe Flow", async () => {
  // Lo que devolvió el entorno de pruebas de Flow el 2-12-2026: «TC» al pagar en su página con
  // tarjeta, y «Transaccion completa sin CVV» al cobrar la tarjeta guardada.
  const cases: [string, string][] = [
    ["TC", "Tarjeta de crédito"],
    ["Transaccion completa sin CVV", "Tarjeta guardada"],
    ["Yape", "Yape"],
  ];
  for (const [media, label] of cases) {
    const { impl } = fakeFetch(() => ({ json: { commerceOrder: "pay_1", status: 2, currency: "USD", amount: "12", paymentData: { media } } }));
    const g = await new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl).getPayment("tok");
    assert.equal(g.mediaLabel, label, media);
  }
});

test("un pago rechazado trae el motivo que dio Flow", async () => {
  const { impl } = fakeFetch(() => ({
    json: { commerceOrder: "pay_2", status: 3, currency: "USD", amount: 49, lastError: { code: "-7", message: "Tarjeta bloqueada" } },
  }));
  const g = await new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl).getPayment("t");
  assert.equal(g.status, "failed");
  assert.equal(g.failureReason, "Tarjeta bloqueada.", "en español se deja, como frase");
});

test("tarjeta: registrar (customer/register), resultado (getRegisterStatus), cobrar (customer/charge) y quitar", async () => {
  const { calls, impl } = fakeFetch((path) => {
    if (path === "customer/create") return { json: { customerId: "cus_9", status: "1" } };
    if (path === "customer/register") return { json: { url: "https://sandbox.flow.cl/app/customer/disclaimer.php", token: "reg_tok" } };
    if (path === "customer/getRegisterStatus") return { json: { status: "1", customerId: "cus_9", creditCardType: "Visa", last4CardDigits: "0366" } };
    if (path === "customer/charge") return { json: { commerceOrder: "pay_3", status: 2, currency: "USD", amount: 49, flowOrder: 99 } };
    if (path === "customer/unRegister") return { json: { customerId: "cus_9" } };
    return { status: 404, json: { message: "?" } };
  });
  const flow = new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl);

  assert.deepEqual(await flow.ensureCustomer({ orgId: "o_a", name: "Acme", email: "admin@acme.test" }), { customerId: "cus_9" });
  assert.deepEqual(form(calls[0]!.body), { ...form(calls[0]!.body), name: "Acme", email: "admin@acme.test", externalId: "o_a" });

  const reg = await flow.startCardRegistration({ customerId: "cus_9", returnUrl: "https://api.x/card-return?c=bc_1" });
  assert.equal(reg.url, "https://sandbox.flow.cl/app/customer/disclaimer.php?token=reg_tok");
  assert.equal(form(calls[1]!.body).url_return, "https://api.x/card-return?c=bc_1");

  assert.deepEqual(await flow.finishCardRegistration("reg_tok"), { ok: true, customerId: "cus_9", brand: "Visa", last4: "0366" });
  assert.equal(calls[2]!.method, "GET");

  const charge = await flow.chargeSavedCard({ customerId: "cus_9", orderId: "pay_3", amountCents: 4900, currency: "USD", subject: "Driony · Plan Pro, 1 mes" });
  assert.equal(charge.status, "paid");
  assert.equal(charge.amountCents, 4900);
  const p = form(calls[3]!.body);
  assert.equal(calls[3]!.url, `${API}/customer/charge`);
  assert.equal(p.commerceOrder, "pay_3");
  assert.equal(p.amount, "49");
  assert.equal(p.customerId, "cus_9");
  assert.equal(p.s, expectedSig(p));

  await flow.removeCard("cus_9");
  assert.equal(calls[4]!.url, `${API}/customer/unRegister`);
});

test("una empresa que Flow ya tiene como cliente (alta que no quedó guardada en Driony) se busca y se reutiliza", async () => {
  // Visto en el entorno de pruebas: customer/create contesta 401 con este mensaje si el externalId ya existe.
  const { calls, impl } = fakeFetch((path) => {
    if (path === "customer/create") return { status: 401, json: { code: 401, message: "Internal Server Error - There is a customer with this externalId: o_a" } };
    if (path === "customer/list") {
      const start = Number(query(calls[calls.length - 1]!.url).start);
      return start === 0
        ? { json: { total: 3, hasMore: true, data: [{ customerId: "cus_x", externalId: "otra" }, { customerId: "cus_y", externalId: "o_ab" }] } }
        : { json: { total: 3, hasMore: false, data: [{ customerId: "cus_7", externalId: "o_a" }] } };
    }
    return { status: 404, json: { message: "?" } };
  });
  const flow = new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl);

  assert.deepEqual(await flow.ensureCustomer({ orgId: "o_a", name: "Acme", email: "admin@acme.test" }), { customerId: "cus_7" });
  const lists = calls.filter((c) => new URL(c.url).pathname === "/api/customer/list");
  assert.equal(lists.length, 2, "recorre las páginas hasta encontrarla");
  assert.equal(lists[0]!.method, "GET");
  const q = query(lists[1]!.url);
  assert.equal(q.start, "2");
  assert.equal(q.s, expectedSig(q));
});

test("si Flow dice que el cliente ya existe pero no aparece en su lista, el error se ve tal cual", async () => {
  const { impl } = fakeFetch((path) =>
    path === "customer/create"
      ? { status: 401, json: { code: 401, message: "There is a customer with this externalId: o_a" } }
      : { json: { total: 0, hasMore: false, data: [] } },
  );
  const flow = new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl);
  await assert.rejects(
    flow.ensureCustomer({ orgId: "o_a", name: "Acme", email: "a@b.c" }),
    (e: Error) => e instanceof FlowRefusal && /ya tiene registrada a esta empresa/.test(e.message) && /externalId/.test(e.raw),
  );
});

test("lo que dice Flow llega en español: los mensajes conocidos traducidos, uno en español tal cual y uno desconocido sin inglés", () => {
  assert.match(flowMessageEs("The customer id: 109519 has exceeded the daily transaction quota"), /^La tarjeta llegó al límite de cobros automáticos del día en Flow\./);
  assert.match(flowMessageEs("Customer has not a registered card"), /^No hay una tarjeta guardada en Flow\./);
  assert.match(flowMessageEs("The userEmail: x@y.test is not valid"), /^Flow no aceptó el correo/);
  assert.match(flowMessageEs("commerceOrder already paid"), /^Ese pago ya estaba pagado en Flow\./);
  assert.equal(flowMessageEs("Transacción rechazada por el banco"), "Transacción rechazada por el banco.", "en español se deja (como frase)");
  const unknown = flowMessageEs("Internal Server Error - Something odd happened");
  assert.match(unknown, /^Flow no aceptó la operación\./);
  assert.doesNotMatch(unknown, /Internal|Something/, "nada de inglés");
});

test("la marca de la tarjeta se escribe como se lee: «Mastercard», no «MASTERCARD»", async () => {
  const brands: Record<string, string> = { MASTERCARD: "Mastercard", VISA: "Visa", AMEX: "Amex", "American Express": "American Express", Diners: "Diners" };
  for (const [raw, want] of Object.entries(brands)) {
    const { impl } = fakeFetch(() => ({ json: { status: "1", customerId: "cus_9", creditCardType: raw, last4CardDigits: "0769" } }));
    const r = await new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl).finishCardRegistration("t");
    assert.equal(r.brand, want, raw);
  }
});

test("un rechazo de Flow al cobrar la tarjeta es un cobro fallido; si Flow no contesta, no se sabe y se avisa aparte", async () => {
  const rejected = fakeFetch(() => ({ status: 401, json: { code: 401, message: "Customer has not a registered card" } }));
  const g = await new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, rejected.impl).chargeSavedCard({
    customerId: "cus_9",
    orderId: "pay_4",
    amountCents: 4900,
    currency: "USD",
    subject: "x",
  });
  assert.equal(g.status, "failed");
  assert.match(g.failureReason!, /No hay una tarjeta guardada en Flow/, "el motivo, en español");

  const down = new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, (async () => new Response("bad gateway", { status: 502 })) as typeof fetch);
  await assert.rejects(down.chargeSavedCard({ customerId: "c", orderId: "pay_5", amountCents: 1, currency: "USD", subject: "x" }), GatewayUnavailableError);
  const broken = new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch);
  await assert.rejects(broken.getPayment("t"), GatewayUnavailableError);
});

test("los errores de Flow dicen su motivo en español y guardan el original, nunca la clave secreta", async () => {
  const { impl } = fakeFetch(() => ({ status: 400, json: { code: 105, message: "commerceOrder already paid" } }));
  const flow = new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl);
  await assert.rejects(
    flow.createCheckout({ orderId: "pay_1", amountCents: 100, currency: "USD", subject: "x", email: "a@b.c", confirmUrl: "https://a", returnUrl: "https://b" }),
    (e: Error) => e instanceof FlowRefusal && /ya estaba pagado/.test(e.message) && e.raw === "commerceOrder already paid" && !e.message.includes(SECRET),
  );
});

test("un pago rechazado en la página de Flow trae su motivo en español", async () => {
  const { impl } = fakeFetch(() => ({ json: { commerceOrder: "pay_7", status: 3, currency: "USD", amount: 19, lastError: { code: "X", message: "Card declined by issuer" } } }));
  const g = await new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl).getPayment("t");
  assert.equal(g.status, "failed");
  assert.match(g.failureReason!, /^Flow no aceptó la operación\./);
});

test("buscar un pago por nuestra orden: el cobro a tarjeta no deja token", async () => {
  const { calls, impl } = fakeFetch(() => ({ json: { commerceOrder: "pay_6", status: 2, currency: "USD", amount: 19 } }));
  const g = await new FlowGateway({ apiKey: KEY, secretKey: SECRET, apiUrl: API }, impl).getPaymentByOrder("pay_6");
  assert.equal(g.status, "paid");
  assert.equal(new URL(calls[0]!.url).pathname, "/api/payment/getStatusByCommerceId");
  assert.equal(query(calls[0]!.url).commerceId, "pay_6");
});

test("pasarela simulada: tarjeta, cobro, pago en su página y fallos a voluntad", async () => {
  const fake = new FakeGateway("https://api.x/api/v1/billing/gateway/fake");
  const { customerId } = await fake.ensureCustomer({ orgId: "o_a", name: "Acme", email: "a@acme.test" });
  assert.deepEqual(await fake.ensureCustomer({ orgId: "o_a", name: "Acme", email: "a@acme.test" }), { customerId }, "la misma empresa, el mismo cliente");

  const reg = await fake.startCardRegistration({ customerId, returnUrl: "https://api.x/card-return?c=bc_1" });
  const token = new URL(reg.url).searchParams.get("token")!;
  assert.equal((await fake.finishCardRegistration(token)).ok, false, "aún no la registró");
  fake.completeCardRegistration(token, { brand: "Visa", last4: "0366" });
  assert.deepEqual(await fake.finishCardRegistration(token), { ok: true, customerId, brand: "Visa", last4: "0366" });

  const ok = await fake.chargeSavedCard({ customerId, orderId: "pay_a", amountCents: 4900, currency: "USD", subject: "x" });
  assert.deepEqual([ok.status, ok.amountCents, ok.orderId], ["paid", 4900, "pay_a"]);
  fake.nextChargeFails = "Tarjeta bloqueada";
  const ko = await fake.chargeSavedCard({ customerId, orderId: "pay_b", amountCents: 4900, currency: "USD", subject: "x" });
  assert.deepEqual([ko.status, ko.failureReason], ["failed", "Tarjeta bloqueada"]);
  assert.equal(fake.nextChargeFails, null, "el fallo es de un solo cobro");

  const co = await fake.createCheckout({ orderId: "pay_c", amountCents: 1200, currency: "USD", subject: "x", email: "a@b.c", confirmUrl: "https://a", returnUrl: "https://b" });
  assert.equal((await fake.getPayment(co.token)).status, "pending");
  fake.payCheckout(co.token, "Yape");
  const paid = await fake.getPayment(co.token);
  assert.deepEqual([paid.status, paid.amountCents, paid.mediaLabel], ["paid", 1200, "Yape"]);
  assert.equal((await fake.getPaymentByOrder("pay_a")).status, "paid");

  await fake.removeCard(customerId);
  const noCard = await fake.chargeSavedCard({ customerId, orderId: "pay_d", amountCents: 1, currency: "USD", subject: "x" });
  assert.equal(noCard.status, "failed");
});

test("qué pasarela se usa: ninguna sin configurar; la simulada solo si se pide", () => {
  const keep = { ...process.env };
  try {
    for (const k of ["BILLING_GATEWAY", "BILLING_FLOW_API_KEY", "BILLING_FLOW_SECRET_KEY", "BILLING_FLOW_API_URL"]) delete process.env[k];
    assert.equal(createGateway(), null);
    process.env.BILLING_GATEWAY = "flow";
    assert.equal(createGateway(), null, "Flow sin claves no se activa");
    process.env.BILLING_FLOW_API_KEY = KEY;
    process.env.BILLING_FLOW_SECRET_KEY = SECRET;
    assert.equal(createGateway()?.name, "flow");
    process.env.BILLING_GATEWAY = "fake";
    assert.equal(createGateway()?.name, "fake");
  } finally {
    process.env = keep;
  }
});
