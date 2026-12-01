import { randomUUID } from "node:crypto";
import type { BillingGateway, GatewayPayment } from "./billing-gateway";

interface Checkout {
  orderId: string;
  amountCents: number;
  currency: string;
  returnUrl: string;
  status: GatewayPayment["status"];
  mediaLabel: string | null;
}

/**
 * Pasarela simulada, en memoria: para las pruebas y para probar el cobro en
 * desarrollo sin dinero (BILLING_GATEWAY=fake). Nunca cobra nada.
 *
 * Su «página de pago» es una ruta de la propia API (`<baseUrl>/pay`), con
 * botones para pagar o rechazar; las pruebas usan payCheckout y
 * completeCardRegistration en su lugar.
 */
export class FakeGateway implements BillingGateway {
  readonly name = "fake";
  /** El próximo cobro a tarjeta falla con este motivo (una sola vez). */
  nextChargeFails: string | null = null;
  /** Si se pone, la pasarela informa este importe en vez del pedido (para probar importes cambiados). */
  amountOverride: number | null = null;

  private readonly customers = new Map<string, string>();
  private readonly cards = new Map<string, { brand: string; last4: string }>();
  private readonly registrations = new Map<string, { customerId: string; returnUrl: string; done: boolean }>();
  private readonly checkouts = new Map<string, Checkout>();
  private readonly byOrder = new Map<string, GatewayPayment>();

  constructor(private readonly baseUrl = "https://fake-gateway.invalid") {}

  async ensureCustomer(a: { orgId: string }): Promise<{ customerId: string }> {
    let id = this.customers.get(a.orgId);
    if (!id) {
      id = `fake_cus_${a.orgId}`;
      this.customers.set(a.orgId, id);
    }
    return { customerId: id };
  }

  async startCardRegistration(a: { customerId: string; returnUrl: string }): Promise<{ url: string }> {
    const token = `reg_${randomUUID()}`;
    this.registrations.set(token, { customerId: a.customerId, returnUrl: a.returnUrl, done: false });
    return { url: `${this.baseUrl}/card?token=${token}` };
  }

  /** Lo que haría la persona en la página de la pasarela: registrar la tarjeta. */
  completeCardRegistration(token: string, card = { brand: "Visa", last4: "4242" }): string {
    const r = this.registrations.get(token);
    if (!r) throw new Error("registro desconocido");
    r.done = true;
    this.cards.set(r.customerId, card);
    return r.returnUrl;
  }

  async finishCardRegistration(token: string): Promise<{ ok: boolean; customerId: string; brand: string | null; last4: string | null }> {
    const r = this.registrations.get(token);
    if (!r) return { ok: false, customerId: "", brand: null, last4: null };
    const card = r.done ? this.cards.get(r.customerId) : undefined;
    return { ok: !!card, customerId: r.customerId, brand: card?.brand ?? null, last4: card?.last4 ?? null };
  }

  async removeCard(customerId: string): Promise<void> {
    this.cards.delete(customerId);
  }

  hasCard(customerId: string): boolean {
    return this.cards.has(customerId);
  }

  async chargeSavedCard(a: { customerId: string; orderId: string; amountCents: number; currency: string }): Promise<GatewayPayment> {
    const card = this.cards.get(a.customerId);
    const fail = !card ? "No hay tarjeta registrada" : this.nextChargeFails;
    this.nextChargeFails = null;
    const p: GatewayPayment = {
      orderId: a.orderId,
      status: fail ? "failed" : "paid",
      amountCents: this.amountOverride ?? a.amountCents,
      currency: a.currency,
      gatewayOrder: `fake_${this.byOrder.size + 1}`,
      mediaLabel: card?.brand ?? null,
      failureReason: fail,
    };
    this.byOrder.set(a.orderId, p);
    return p;
  }

  async createCheckout(a: { orderId: string; amountCents: number; currency: string; returnUrl: string }): Promise<{ url: string; token: string; gatewayOrder: string | null }> {
    const token = `chk_${randomUUID()}`;
    this.checkouts.set(token, { orderId: a.orderId, amountCents: a.amountCents, currency: a.currency, returnUrl: a.returnUrl, status: "pending", mediaLabel: null });
    return { url: `${this.baseUrl}/pay?token=${token}`, token, gatewayOrder: null };
  }

  /** Lo que haría la persona en la página de pago: pagar (o rechazar). Devuelve a dónde vuelve. */
  payCheckout(token: string, media = "Tarjeta", ok = true): string {
    const c = this.checkouts.get(token);
    if (!c) throw new Error("pago desconocido");
    c.status = ok ? "paid" : "failed";
    c.mediaLabel = media;
    return c.returnUrl;
  }

  async getPayment(token: string): Promise<GatewayPayment> {
    const c = this.checkouts.get(token);
    if (!c) throw new Error("token desconocido");
    return {
      orderId: c.orderId,
      status: c.status,
      amountCents: this.amountOverride ?? c.amountCents,
      currency: c.currency,
      gatewayOrder: null,
      mediaLabel: c.mediaLabel,
      failureReason: c.status === "failed" ? "Pago rechazado (simulado)" : null,
    };
  }

  async getPaymentByOrder(orderId: string): Promise<GatewayPayment> {
    const charged = this.byOrder.get(orderId);
    if (charged) return charged;
    for (const [token, c] of this.checkouts) if (c.orderId === orderId) return this.getPayment(token);
    throw new Error("orden desconocida");
  }
}
