/**
 * Lo único que Driony necesita de una pasarela de pagos. Planes, precios,
 * renovaciones, gracia y avisos son de Driony (BillingService); la pasarela
 * solo da de alta a la empresa, guarda su tarjeta y mueve el dinero.
 *
 * Sumar otra pasarela es escribir esta interfaz y sus rutas de aviso: nada
 * más del cobro cambia. Todo importe va en centavos.
 */
export const BILLING_GATEWAY = Symbol("BILLING_GATEWAY");

export type GatewayPaymentStatus = "pending" | "paid" | "failed" | "canceled";

/** Cómo quedó un pago, contado por la pasarela. */
export interface GatewayPayment {
  /** Nuestra orden: el id de BillingPayment que se le mandó. */
  orderId: string;
  status: GatewayPaymentStatus;
  amountCents: number;
  currency: string;
  /** El número de la operación en la pasarela, si lo da. */
  gatewayOrder: string | null;
  /** Con qué se pagó («Visa», «Yape»). */
  mediaLabel: string | null;
  /** Por qué no se pudo, tal como lo dice la pasarela. */
  failureReason: string | null;
}

export interface BillingGateway {
  readonly name: string;
  /** Da de alta a la empresa como cliente (o devuelve el que ya tenía). */
  ensureCustomer(a: { orgId: string; name: string; email: string }): Promise<{ customerId: string }>;
  /** A dónde mandar al navegador para que registre su tarjeta. La pasarela vuelve a `returnUrl` con un token. */
  startCardRegistration(a: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  /** El resultado del registro, con el token que mandó la pasarela. */
  finishCardRegistration(token: string): Promise<{ ok: boolean; customerId: string; brand: string | null; last4: string | null }>;
  removeCard(customerId: string): Promise<void>;
  /**
   * Cobro a la tarjeta guardada. Un rechazo es un pago `failed` con su motivo;
   * si la pasarela no contesta lanza GatewayUnavailableError: no se sabe si se
   * cobró, y hay que preguntarlo después con getPaymentByOrder.
   */
  chargeSavedCard(a: { customerId: string; orderId: string; amountCents: number; currency: string; subject: string }): Promise<GatewayPayment>;
  /** Pago en la página de la pasarela: a dónde mandar al navegador y el token con que avisará. */
  createCheckout(a: {
    orderId: string;
    amountCents: number;
    currency: string;
    subject: string;
    email: string;
    confirmUrl: string;
    returnUrl: string;
  }): Promise<{ url: string; token: string; gatewayOrder: string | null }>;
  /** Cómo quedó un pago, por el token que mandó la pasarela. */
  getPayment(token: string): Promise<GatewayPayment>;
  /** Cómo quedó un pago, por nuestra orden (el cobro a tarjeta no deja token). */
  getPaymentByOrder(orderId: string): Promise<GatewayPayment>;
}

/** La pasarela no contestó (caída, tiempo agotado, error 5xx): no se sabe qué pasó. */
export class GatewayUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayUnavailableError";
  }
}
