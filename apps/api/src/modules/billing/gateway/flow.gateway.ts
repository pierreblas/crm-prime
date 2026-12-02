import { Logger } from "@nestjs/common";
import { GatewayUnavailableError, type BillingGateway, type GatewayPayment, type GatewayPaymentStatus } from "./billing-gateway";
import { flowSign } from "./flow-sign";

const TIMEOUT_MS = 30_000;
/** Todos los medios de pago que tenga activos la cuenta de Flow. */
const ALL_METHODS = 9;

/**
 * Estados de un pago en Flow. La referencia de la API no los escribe; son los
 * de su documentación de pagos y se confirman contra el entorno de pruebas.
 */
const FLOW_STATUS: Record<number, GatewayPaymentStatus> = { 1: "pending", 2: "paid", 3: "failed", 4: "canceled" };

type Params = Record<string, string | number>;

/** Centavos a como los espera Flow: 4900 → «49», 1550 → «15.5». */
const amountOf = (cents: number) => String(cents / 100);
const centsOf = (amount: unknown) => Math.round(Number(amount ?? 0) * 100);
const str = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

/**
 * Lo que dice Flow, en español y como frase para la persona. Flow contesta en
 * inglés: los mensajes que ya conocemos van traducidos, uno que ya viene en
 * español se deja, y uno desconocido en inglés dice que Flow no aceptó la
 * operación (el original queda en FlowRefusal.raw y en el registro del servidor).
 */
const FLOW_MESSAGES: [RegExp, string][] = [
  [/daily transaction quota/i, "La tarjeta llegó al límite de cobros automáticos del día en Flow. Paga con pago único o inténtalo mañana."],
  [/(has not|does not have|without) a registered card|no registered card/i, "No hay una tarjeta guardada en Flow. Guarda una tarjeta o paga con pago único."],
  [/email.*(not valid|invalid)|invalid.*email/i, "Flow no aceptó el correo del administrador. Revisa que sea un correo real."],
  [/externalId/i, "Flow ya tiene registrada a esta empresa como cliente."],
  [/already paid/i, "Ese pago ya estaba pagado en Flow."],
];
const SPANISH = /[áéíóúñ¿¡]|\b(tarjeta|pago|rechazad[oa]|transacci[oó]n|cliente|monto|banco|fondos)\b/i;

export function flowMessageEs(raw: string): string {
  const text = raw.trim();
  const known = FLOW_MESSAGES.find(([re]) => re.test(text));
  if (known) return known[1];
  if (SPANISH.test(text)) return /[.!?]$/.test(text) ? text : `${text}.`;
  return "Flow no aceptó la operación. Si sigue pasando, prueba con otra tarjeta o con pago único.";
}

/** Flow contestó que no: `message` en español para la persona, `raw` lo que dijo Flow. */
export class FlowRefusal extends Error {
  constructor(readonly raw: string) {
    super(flowMessageEs(raw));
    this.name = "FlowRefusal";
  }
}

/** La marca de la tarjeta como se lee: Flow la da a veces en mayúsculas («MASTERCARD» → «Mastercard»). */
function brandOf(raw: unknown): string | null {
  const b = str(raw)?.trim();
  if (!b) return null;
  return b === b.toUpperCase() ? `${b[0]}${b.slice(1).toLowerCase()}` : b;
}

/**
 * El medio de pago en palabras. Flow escribe «TC» al pagar con tarjeta en su
 * página y «Transaccion completa sin CVV» al cobrar la tarjeta guardada (visto
 * en su entorno de pruebas); los demás medios ya vienen con su nombre.
 */
function mediaLabelOf(media: unknown): string | null {
  const m = str(media);
  if (!m) return null;
  if (m.toUpperCase() === "TC") return "Tarjeta de crédito";
  if (/sin cvv/i.test(m)) return "Tarjeta guardada";
  return m;
}

/**
 * Flow (flow.cl), por su API REST. Cada llamada lleva `apiKey` y la firma `s`;
 * las de lectura van por GET con los parámetros en la URL y las de escritura
 * por POST en formulario. La clave secreta nunca sale del servidor ni aparece
 * en un error.
 *
 * Producción: https://www.flow.cl/api · pruebas: https://sandbox.flow.cl/api
 */
export class FlowGateway implements BillingGateway {
  readonly name = "flow";
  private readonly logger = new Logger("Flow");

  constructor(
    private readonly cfg: { apiKey: string; secretKey: string; apiUrl: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /**
   * La empresa como cliente de Flow, con nuestro id de empresa como `externalId`.
   * Si Flow ya la tiene (un alta que no quedó guardada en Driony, o dos pedidos a
   * la vez), contesta que el externalId existe: entonces se busca en su lista.
   */
  async ensureCustomer(a: { orgId: string; name: string; email: string }): Promise<{ customerId: string }> {
    try {
      const r = await this.call("POST", "customer/create", { name: a.name, email: a.email, externalId: a.orgId });
      return { customerId: String(r.customerId) };
    } catch (e) {
      if (!(e instanceof FlowRefusal) || !/externalId/i.test(e.raw)) throw e;
      const found = await this.findCustomer(a.orgId);
      if (!found) throw e;
      return { customerId: found };
    }
  }

  async startCardRegistration(a: { customerId: string; returnUrl: string }): Promise<{ url: string }> {
    const r = await this.call("POST", "customer/register", { customerId: a.customerId, url_return: a.returnUrl });
    return { url: `${r.url}?token=${r.token}` };
  }

  async finishCardRegistration(token: string): Promise<{ ok: boolean; customerId: string; brand: string | null; last4: string | null }> {
    const r = await this.call("GET", "customer/getRegisterStatus", { token });
    return {
      ok: String(r.status) === "1",
      customerId: String(r.customerId ?? ""),
      brand: brandOf(r.creditCardType),
      last4: str(r.last4CardDigits),
    };
  }

  async removeCard(customerId: string): Promise<void> {
    await this.call("POST", "customer/unRegister", { customerId });
  }

  async chargeSavedCard(a: { customerId: string; orderId: string; amountCents: number; currency: string; subject: string }): Promise<GatewayPayment> {
    try {
      const r = await this.call("POST", "customer/charge", {
        customerId: a.customerId,
        amount: amountOf(a.amountCents),
        subject: a.subject,
        commerceOrder: a.orderId,
        currency: a.currency,
      });
      return this.payment(r, a.orderId);
    } catch (e) {
      if (e instanceof GatewayUnavailableError) throw e;
      // Flow contestó que no: tarjeta rechazada, sin tarjeta registrada… Es un cobro fallido.
      return {
        orderId: a.orderId,
        status: "failed",
        amountCents: a.amountCents,
        currency: a.currency,
        gatewayOrder: null,
        mediaLabel: null,
        failureReason: (e as Error).message,
      };
    }
  }

  async createCheckout(a: {
    orderId: string;
    amountCents: number;
    currency: string;
    subject: string;
    email: string;
    confirmUrl: string;
    returnUrl: string;
  }): Promise<{ url: string; token: string; gatewayOrder: string | null }> {
    const r = await this.call("POST", "payment/create", {
      commerceOrder: a.orderId,
      subject: a.subject,
      currency: a.currency,
      amount: amountOf(a.amountCents),
      email: a.email,
      paymentMethod: ALL_METHODS,
      urlConfirmation: a.confirmUrl,
      urlReturn: a.returnUrl,
    });
    return { url: `${r.url}?token=${r.token}`, token: String(r.token), gatewayOrder: str(r.flowOrder) };
  }

  async getPayment(token: string): Promise<GatewayPayment> {
    return this.payment(await this.call("GET", "payment/getStatus", { token }));
  }

  async getPaymentByOrder(orderId: string): Promise<GatewayPayment> {
    return this.payment(await this.call("GET", "payment/getStatusByCommerceId", { commerceId: orderId }), orderId);
  }

  // ── Internos ────────────────────────────────────────────────

  /** El cliente de Flow con ese externalId, recorriendo su lista de 100 en 100. */
  private async findCustomer(externalId: string): Promise<string | null> {
    const PAGE = 100;
    for (let start = 0; ; ) {
      const r = await this.call("GET", "customer/list", { start, limit: PAGE });
      const data = (Array.isArray(r.data) ? r.data : []) as Record<string, unknown>[];
      const hit = data.find((c) => String(c.externalId ?? "") === externalId);
      if (hit?.customerId) return String(hit.customerId);
      if (!r.hasMore || !data.length) return null;
      start += data.length;
    }
  }

  private payment(r: Record<string, unknown>, fallbackOrder = ""): GatewayPayment {
    const data = (r.paymentData ?? {}) as Record<string, unknown>;
    const lastError = (r.lastError ?? null) as { message?: unknown } | null;
    const status = FLOW_STATUS[Number(r.status)] ?? "pending";
    return {
      orderId: String(r.commerceOrder ?? fallbackOrder),
      status,
      amountCents: centsOf(r.amount),
      currency: String(r.currency ?? ""),
      gatewayOrder: str(r.flowOrder),
      mediaLabel: mediaLabelOf(data.media),
      failureReason: status === "failed" || status === "canceled" ? flowMessageEs(str(lastError?.message) ?? "La pasarela rechazó el pago") : null,
    };
  }

  private async call(method: "GET" | "POST", path: string, params: Params): Promise<Record<string, unknown>> {
    const all: Params = { apiKey: this.cfg.apiKey, ...params };
    const body = new URLSearchParams(Object.entries(all).map(([k, v]): [string, string] => [k, String(v)]));
    body.set("s", flowSign(all, this.cfg.secretKey));
    const base = `${this.cfg.apiUrl.replace(/\/+$/, "")}/${path}`;
    let res: Response;
    try {
      res =
        method === "GET"
          ? await this.fetchImpl(`${base}?${body.toString()}`, { method: "GET", signal: AbortSignal.timeout(TIMEOUT_MS) })
          : await this.fetchImpl(base, {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: body.toString(),
              signal: AbortSignal.timeout(TIMEOUT_MS),
            });
    } catch (e) {
      throw new GatewayUnavailableError(`Flow no respondió (${path}): ${(e as Error).message}`);
    }
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      // Una respuesta que no es JSON se trata como la pasarela caída.
    }
    if (res.status >= 500 || (!res.ok && !Object.keys(json).length)) {
      throw new GatewayUnavailableError(`Flow respondió ${res.status} en ${path}`);
    }
    if (!res.ok) {
      const message = String(json.message ?? `Flow respondió ${res.status}`);
      this.logger.warn(`${path}: ${res.status} ${message}`);
      throw new FlowRefusal(message);
    }
    return json;
  }
}
