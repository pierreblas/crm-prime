import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import {
  AI_PACK_MONTHS,
  PLANS,
  addCalendarMonths,
  formatTokens,
  packPriceCents,
  packTokens,
  planPriceCents,
  type AiPackKey,
  type BillingPaymentDto,
  type BillingPeriodKey,
  type BillingStateDto,
  type CheckoutResultDto,
  type PlanKey,
  type StartCheckoutInput,
} from "@crm/shared";
import { env } from "../../common/utils/env";
import { publicApiBase } from "../../common/utils/public-api-base";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { runInOrg, runUnscoped, tenancyMode } from "../../infra/tenant/tenant.context";
import { orgWebUrl, webBaseUrl } from "../auth/system-email";
import { paymentEffect, type SubState } from "./billing.logic";
import { BILLING_GATEWAY, GatewayUnavailableError, type BillingGateway, type GatewayPayment } from "./gateway";

type PaymentRow = Prisma.BillingPaymentGetPayload<object>;
type NewPayment = {
  kind: "plan" | "pack";
  reason: "first" | "renewal" | "upgrade" | "pack";
  plan?: PlanKey;
  period?: BillingPeriodKey;
  pack?: AiPackKey;
  amountCents: number;
};

const PERIOD_WORDS: Record<string, string> = { month: "1 mes", half: "6 meses", year: "1 año" };
/** Pagos o registros de tarjeta que una empresa puede empezar por hora. */
const STARTS_PER_HOUR = 10;

/** «Plan Pro, 1 mes», «Cambio a Empresa», «Tokens extra, 20 M». */
export function paymentDescription(p: { kind: string; reason: string; plan?: string | null; period?: string | null; pack?: string | null }): string {
  if (p.kind === "pack") return `Tokens extra, ${formatTokens(packTokens(p.pack as AiPackKey))}`;
  const name = PLANS[p.plan as PlanKey]?.name ?? p.plan ?? "";
  if (p.reason === "upgrade") return `Cambio a ${name}`;
  return `Plan ${name}, ${PERIOD_WORDS[p.period ?? ""] ?? p.period}`;
}

/**
 * El cobro de los planes y de los tokens extra.
 *
 * Driony lleva la suscripción en sus tablas; la pasarela (BillingGateway) solo
 * guarda la tarjeta y mueve el dinero. Un pago se da por hecho solo cuando la
 * pasarela lo confirma, preguntándole a ella: nunca por lo que diga una
 * petición. Y se aplica una sola vez: el paso de `pending` a `paid` es una
 * única operación de la base, junto con el plan y los tokens que trae.
 *
 * Sin pasarela configurada, o en una instalación propia, no hace nada y
 * Ajustes › Plan sigue como antes.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger("Cobros");
  /** Cuándo empezó cada empresa sus últimos pagos o registros de tarjeta (tope por hora). */
  private readonly starts = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    @Optional() @Inject(BILLING_GATEWAY) private readonly gateway: BillingGateway | null = null,
  ) {}

  enabled(): boolean {
    return tenancyMode === "multi" && !!this.gateway;
  }

  currency(): string {
    return (env("BILLING_CURRENCY") ?? "USD").toUpperCase();
  }

  /** Lo que ve Ajustes › Plan: la suscripción, la tarjeta y los últimos pagos. */
  async state(): Promise<BillingStateDto> {
    const orgId = this.tenant.orgId();
    if (!this.enabled()) return { enabled: false, currency: this.currency(), subscription: null, card: null, payments: [] };
    const [sub, customer, payments] = await Promise.all([
      this.prisma.billingSubscription.findUnique({ where: { orgId } }),
      this.customer(orgId),
      this.prisma.billingPayment.findMany({ where: { orgId }, orderBy: { createdAt: "desc" }, take: 20 }),
    ]);
    return {
      enabled: true,
      currency: this.currency(),
      subscription: sub
        ? {
            plan: sub.plan,
            period: sub.period as BillingPeriodKey,
            status: sub.status as "active" | "past_due" | "ended",
            periodEnd: sub.periodEnd.toISOString(),
            cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
            pendingPlan: sub.pendingPlan,
            pendingPeriod: (sub.pendingPeriod as BillingPeriodKey | null) ?? null,
            graceEndsAt: sub.graceEndsAt?.toISOString() ?? null,
            lastFailure: sub.lastFailure,
          }
        : null,
      card: customer?.cardLast4 ? { brand: customer.cardBrand ?? "Tarjeta", last4: customer.cardLast4 } : null,
      payments: payments.map((p) => this.toDto(p)),
    };
  }

  async paymentStatus(id: string): Promise<BillingPaymentDto> {
    const p = await this.prisma.billingPayment.findFirst({ where: { id, orgId: this.tenant.orgId() } });
    if (!p) throw new NotFoundException("Pago no encontrado");
    return this.toDto(p);
  }

  /**
   * Pagar un plan o un paquete. Con tarjeta guardada se cobra al momento; con
   * pago único se devuelve la página de la pasarela a la que ir.
   */
  async startCheckout(input: StartCheckoutInput, userId: string): Promise<CheckoutResultDto> {
    const gateway = this.requireGateway();
    const orgId = this.tenant.orgId();
    this.assertRate(orgId);
    const spec = await this.specFor(orgId, input);

    // Pedir otro pago por lo mismo deja sin efecto el que seguía a medias en la pasarela.
    await this.prisma.billingPayment.updateMany({
      where: { orgId, status: "pending", method: "checkout" },
      data: { status: "canceled", failureReason: "Se pidió otro pago" },
    });

    const customer = input.method === "card" ? await this.customer(orgId) : null;
    const payment = await this.createPayment(orgId, spec, input.method === "card" ? "auto" : "checkout", userId);
    if (input.method === "card") {
      // Con tarjeta guardada se cobra ya; si no, primero se registra y se cobra al volver.
      if (customer?.cardLast4) return this.chargeCard(payment, customer.gatewayCustomerId);
      const reg = await this.registration(orgId, userId, { p: payment.id });
      return { status: "redirect", url: reg.url, paymentId: payment.id };
    }

    const base = this.publicBase();
    const email = await this.payerEmail(orgId, userId);
    try {
      const checkout = await gateway.createCheckout({
        orderId: payment.id,
        amountCents: payment.amountCents,
        currency: payment.currency,
        subject: `Driony · ${paymentDescription(payment)}`,
        email,
        confirmUrl: `${base}/api/v1/billing/gateway/confirm`,
        returnUrl: `${base}/api/v1/billing/gateway/return?p=${payment.id}`,
      });
      await this.prisma.billingPayment.update({
        where: { id: payment.id },
        data: { gatewayToken: checkout.token, gatewayOrder: checkout.gatewayOrder },
      });
      return { status: "redirect", url: checkout.url, paymentId: payment.id };
    } catch (e) {
      await this.markFailed(payment.id, (e as Error).message);
      throw new BadRequestException(`La pasarela de pagos no respondió: ${(e as Error).message}`);
    }
  }

  /**
   * La pasarela avisa (o el navegador vuelve) con un token. Se busca el pago
   * por ese token en cualquier empresa, se entra en la suya y se le pregunta a
   * la pasarela cómo quedó. Devuelve la empresa para redirigir, o null.
   */
  async confirm(token: string): Promise<{ orgSlug: string; paymentId: string } | null> {
    const gateway = this.gateway;
    if (!gateway || !token) return null;
    const found = await runUnscoped("cobros: aviso de la pasarela", () =>
      this.prisma.billingPayment.findFirst({
        where: { gateway: gateway.name, gatewayToken: token },
        select: { id: true, orgId: true, org: { select: { slug: true } } },
      }),
    );
    if (!found) return null;
    await runInOrg(found.orgId, async () => {
      const g = await gateway.getPayment(token);
      await this.settle(found.id, g);
    });
    return { orgSlug: found.org.slug, paymentId: found.id };
  }

  /** Para la vuelta del navegador: la empresa de un pago (el pago lo dice, no la petición). */
  async paymentOrg(paymentId: string): Promise<{ orgId: string; orgSlug: string; gatewayToken: string | null } | null> {
    const p = await runUnscoped("cobros: vuelta del navegador", () =>
      this.prisma.billingPayment.findUnique({
        where: { id: paymentId },
        select: { orgId: true, gatewayToken: true, org: { select: { slug: true } } },
      }),
    );
    return p ? { orgId: p.orgId, orgSlug: p.org.slug, gatewayToken: p.gatewayToken } : null;
  }

  /** Guardar o cambiar la tarjeta: a dónde mandar al navegador. */
  async startCardRegistration(userId: string): Promise<{ url: string }> {
    this.requireGateway();
    const orgId = this.tenant.orgId();
    this.assertRate(orgId);
    return this.registration(orgId, userId, {});
  }

  /**
   * La pasarela vuelve tras registrar la tarjeta, con un token. Solo vale si el
   * cliente que dice la pasarela es el de la referencia (`p`: el pago que
   * esperaba la tarjeta; `c`: el cliente que la cambiaba): una referencia ajena
   * o inventada no guarda nada. Con `p`, cobra ese pago.
   */
  async finishCardRegistration(token: string, ref: { p?: string; c?: string }): Promise<{ orgSlug: string; paymentId: string | null; ok: boolean } | null> {
    const gateway = this.gateway;
    if (!gateway || !token || (!ref.p && !ref.c)) return null;
    let result: Awaited<ReturnType<BillingGateway["finishCardRegistration"]>>;
    try {
      result = await gateway.finishCardRegistration(token);
    } catch (e) {
      this.logger.warn(`Registro de tarjeta sin confirmar: ${(e as Error).message}`);
      return null;
    }
    const owner = await runUnscoped("cobros: vuelta del registro de tarjeta", async () => {
      const orgId = ref.p
        ? (await this.prisma.billingPayment.findUnique({ where: { id: ref.p }, select: { orgId: true, status: true, method: true } }))?.orgId
        : (await this.prisma.billingCustomer.findUnique({ where: { id: ref.c! }, select: { orgId: true } }))?.orgId;
      if (!orgId) return null;
      const customer = await this.prisma.billingCustomer.findUnique({ where: { orgId_gateway: { orgId, gateway: gateway.name } } });
      const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { slug: true } });
      return customer && org ? { orgId, customer, slug: org.slug } : null;
    });
    if (!owner || owner.customer.gatewayCustomerId !== result.customerId) return null;

    return runInOrg(owner.orgId, async () => {
      const paymentId = ref.p ?? null;
      if (!result.ok) {
        if (paymentId) await this.markFailed(paymentId, "No se registró la tarjeta");
        await this.event(owner.orgId, "card_failed", paymentId);
        return { orgSlug: owner.slug, paymentId, ok: false };
      }
      await this.prisma.billingCustomer.update({
        where: { id: owner.customer.id },
        data: { cardBrand: result.brand ?? "Tarjeta", cardLast4: result.last4, cardSavedAt: new Date() },
      });
      await this.event(owner.orgId, "card_saved", paymentId, { brand: result.brand, last4: result.last4 });
      if (paymentId) {
        const payment = await this.prisma.billingPayment.findFirst({ where: { id: paymentId, orgId: owner.orgId } });
        if (payment?.status === "pending" && payment.method === "auto") await this.chargeCard(payment, owner.customer.gatewayCustomerId);
      }
      return { orgSlug: owner.slug, paymentId, ok: true };
    });
  }

  /**
   * A dónde vuelve el navegador después de pagar: se confirma el pago (por si
   * el aviso de la pasarela no llegó) y se va a Ajustes › Plan en el subdominio
   * de la empresa de ESE pago. Una referencia desconocida va a la web general.
   */
  async returnTarget(paymentId: string | undefined, token?: string): Promise<string> {
    if (token) {
      const done = await this.confirm(token).catch((e: Error) => {
        this.logger.warn(`Vuelta de la pasarela sin confirmar: ${e.message}`);
        return null;
      });
      if (done) return `${orgWebUrl(done.orgSlug)}/settings?tab=plan&pago=${done.paymentId}`;
    }
    const p = paymentId ? await this.paymentOrg(paymentId) : null;
    if (!p) return webBaseUrl();
    if (p.gatewayToken && !token) await this.confirm(p.gatewayToken).catch(() => null);
    return `${orgWebUrl(p.orgSlug)}/settings?tab=plan&pago=${paymentId}`;
  }

  /** A dónde vuelve el navegador después de registrar la tarjeta. */
  async cardReturnTarget(token: string | undefined, ref: { p?: string; c?: string }): Promise<string> {
    const done = token ? await this.finishCardRegistration(token, ref) : null;
    if (!done) return webBaseUrl();
    const query = done.paymentId ? `pago=${done.paymentId}` : `tarjeta=${done.ok ? "ok" : "error"}`;
    return `${orgWebUrl(done.orgSlug)}/settings?tab=plan&${query}`;
  }

  /** Quitar la tarjeta: la suscripción pasa a renovarse con pago único. */
  async removeCard(userId: string): Promise<void> {
    const gateway = this.requireGateway();
    const orgId = this.tenant.orgId();
    const customer = await this.customer(orgId);
    if (!customer?.cardLast4) throw new BadRequestException("No hay ninguna tarjeta guardada.");
    await gateway.removeCard(customer.gatewayCustomerId);
    await this.prisma.billingCustomer.update({ where: { id: customer.id }, data: { cardBrand: null, cardLast4: null, cardSavedAt: null } });
    await this.event(orgId, "card_removed", null, { by: userId });
  }

  /** Cancelar la renovación: sigue hasta el fin de lo pagado y ese día pasa a Gratis. */
  async cancelRenewal(userId: string): Promise<void> {
    await this.setCancel(true, userId);
  }

  async reactivate(userId: string): Promise<void> {
    await this.setCancel(false, userId);
  }

  /**
   * Aplica lo que dice la pasarela de un pago de la empresa en curso.
   * - paid con el importe y la moneda pedidos: el pago pasa a `paid` una sola
   *   vez y, en la misma operación, la suscripción, el plan y los tokens.
   * - otro importe o moneda: no activa nada; queda `failed` y en la bitácora.
   * - rechazado o anulado: `failed`, con el motivo.
   * - pendiente: nada todavía.
   * Devuelve «ignored» si no había nada que aplicar (ya aplicado, ajeno, pendiente).
   */
  async settle(paymentId: string, g: GatewayPayment): Promise<"paid" | "failed" | "ignored"> {
    const orgId = this.tenant.orgId();
    const payment = await this.prisma.billingPayment.findFirst({ where: { id: paymentId, orgId } });
    if (!payment || payment.status !== "pending") return "ignored";
    if (g.orderId !== payment.id) {
      await this.event(orgId, "payment_mismatch", payment.id, { reason: "order", got: g.orderId });
      return "ignored";
    }
    if (g.status === "pending") return "ignored";
    if (g.status !== "paid") {
      const failed = await this.markFailed(payment.id, g.failureReason ?? "La pasarela rechazó el pago", g.mediaLabel);
      if (failed) await this.onFailed(payment, g.failureReason ?? "La pasarela rechazó el pago");
      return failed ? "failed" : "ignored";
    }
    if (g.amountCents !== payment.amountCents || g.currency.toUpperCase() !== payment.currency) {
      const failed = await this.markFailed(payment.id, "El importe o la moneda no coinciden con lo pedido", g.mediaLabel);
      if (failed) {
        await this.event(orgId, "payment_mismatch", payment.id, {
          expected: { amountCents: payment.amountCents, currency: payment.currency },
          got: { amountCents: g.amountCents, currency: g.currency },
        });
      }
      return failed ? "failed" : "ignored";
    }

    const now = new Date();
    const applied = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.billingPayment.updateMany({
        where: { id: payment.id, orgId, status: "pending" },
        data: { status: "paid", paidAt: now, mediaLabel: g.mediaLabel, gatewayOrder: g.gatewayOrder ?? payment.gatewayOrder },
      });
      if (claimed.count !== 1) return false;

      const sub = await tx.billingSubscription.findUnique({ where: { orgId } });
      const effect = paymentEffect({ sub: sub as SubState | null, payment, paidAt: now });
      if (effect.sub) {
        await tx.billingSubscription.upsert({
          where: { orgId },
          create: {
            orgId,
            gateway: payment.gateway,
            plan: effect.sub.plan!,
            period: effect.sub.period!,
            status: "active",
            periodStart: effect.sub.periodStart!,
            periodEnd: effect.sub.periodEnd!,
          },
          update: { ...effect.sub, gateway: payment.gateway },
        });
        const covers = effect.sub.periodStart ? { coversFrom: effect.sub.periodStart, coversTo: effect.sub.periodEnd } : {};
        if (Object.keys(covers).length) await tx.billingPayment.update({ where: { id: payment.id }, data: covers });
      }
      if (effect.orgPlan) {
        await tx.organization.update({ where: { id: orgId }, data: { plan: effect.orgPlan, planExpiresAt: effect.orgPaidUntil } });
      }
      if (effect.pack) {
        await tx.aiPack.create({
          data: {
            orgId,
            tokens: effect.pack.tokens,
            priceCents: payment.currency === "USD" ? payment.amountCents : null,
            note: `Pago ${payment.id}`,
            createdBy: "billing",
            expiresAt: addCalendarMonths(now, AI_PACK_MONTHS),
          },
        });
      }
      await tx.billingEvent.create({
        data: { orgId, kind: "payment_paid", paymentId: payment.id, dedupeKey: `paid:${payment.id}`, details: { amountCents: payment.amountCents, currency: payment.currency } },
      });
      return true;
    });
    if (!applied) return "ignored";
    this.logger.log(`Pago ${payment.id} confirmado: ${paymentDescription(payment)}`);
    await this.onPaid(payment);
    return "paid";
  }

  // ── Puntos que completan las tareas siguientes ───────────────

  /** Tras un pago confirmado (avisos). */
  protected async onPaid(_payment: PaymentRow): Promise<void> {}

  /** Tras un cobro fallido (gracia y avisos). */
  protected async onFailed(_payment: PaymentRow, _reason: string): Promise<void> {}

  // ── Internos ────────────────────────────────────────────────

  /** La empresa como cliente de la pasarela (se da de alta la primera vez) y el registro de su tarjeta. */
  private async registration(orgId: string, userId: string, ref: { p?: string }): Promise<{ url: string }> {
    const gateway = this.requireGateway();
    const base = this.publicBase();
    let customer = await this.customer(orgId);
    if (!customer) {
      const [org, email] = await Promise.all([
        this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } }),
        this.payerEmail(orgId, userId),
      ]);
      const { customerId } = await gateway.ensureCustomer({ orgId, name: org?.name ?? orgId, email });
      customer = await this.prisma.billingCustomer.create({ data: { orgId, gateway: gateway.name, gatewayCustomerId: customerId, email } });
    }
    const query = ref.p ? `p=${ref.p}` : `c=${customer.id}`;
    return gateway.startCardRegistration({ customerId: customer.gatewayCustomerId, returnUrl: `${base}/api/v1/billing/gateway/card-return?${query}` });
  }

  /** Tope de pagos y registros por empresa y hora, contra abusos de la pasarela. */
  private assertRate(orgId: string): void {
    const now = Date.now();
    const recent = (this.starts.get(orgId) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= STARTS_PER_HOUR) {
      throw new HttpException("Demasiados intentos de pago seguidos. Espera un rato y vuelve a intentarlo.", HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.starts.set(orgId, recent);
  }

  private async setCancel(cancel: boolean, userId: string): Promise<void> {
    this.requireGateway();
    const orgId = this.tenant.orgId();
    const sub = await this.prisma.billingSubscription.findUnique({ where: { orgId } });
    if (!sub || sub.status !== "active") throw new BadRequestException("No hay una suscripción activa.");
    await this.prisma.billingSubscription.update({ where: { orgId }, data: { cancelAtPeriodEnd: cancel } });
    await this.event(orgId, cancel ? "renewal_canceled" : "renewal_reactivated", null, { by: userId });
  }

  /** Qué se cobra y por qué, según lo pedido y la suscripción que hay. */
  private async specFor(orgId: string, input: StartCheckoutInput): Promise<NewPayment> {
    if (input.kind === "pack") {
      return { kind: "pack", reason: "pack", pack: input.pack, amountCents: packPriceCents(input.pack) };
    }
    const sub = await this.prisma.billingSubscription.findUnique({ where: { orgId } });
    if (sub?.status === "past_due") {
      const plan = (sub.pendingPlan ?? sub.plan) as PlanKey;
      const period = (sub.pendingPeriod ?? sub.period) as BillingPeriodKey;
      if (input.plan !== plan || input.period !== period) {
        throw new BadRequestException("Tienes un pago pendiente: primero paga la renovación de tu plan.");
      }
      return { kind: "plan", reason: "renewal", plan, period, amountCents: planPriceCents(plan, period) };
    }
    if (sub?.status === "active") {
      if (sub.plan === input.plan && sub.period === input.period) {
        throw new BadRequestException("Ya tienes este plan.");
      }
      throw new BadRequestException("Para cambiar de plan usa «Cambiar plan».");
    }
    return { kind: "plan", reason: "first", plan: input.plan, period: input.period, amountCents: planPriceCents(input.plan, input.period) };
  }

  protected async createPayment(orgId: string, spec: NewPayment, method: "auto" | "checkout", createdBy: string): Promise<PaymentRow> {
    return this.prisma.billingPayment.create({
      data: {
        orgId,
        gateway: this.requireGateway().name,
        kind: spec.kind,
        reason: spec.reason,
        plan: spec.plan ?? null,
        period: spec.period ?? null,
        pack: spec.pack ?? null,
        amountCents: spec.amountCents,
        currency: this.currency(),
        status: "pending",
        method,
        createdBy,
      },
    });
  }

  /**
   * Cobra la tarjeta guardada y aplica el resultado. Si la pasarela no contesta
   * el pago queda pendiente: el barrido le preguntará después por la orden.
   */
  protected async chargeCard(payment: PaymentRow, customerId: string): Promise<CheckoutResultDto> {
    try {
      const g = await this.requireGateway().chargeSavedCard({
        customerId,
        orderId: payment.id,
        amountCents: payment.amountCents,
        currency: payment.currency,
        subject: `Driony · ${paymentDescription(payment)}`,
      });
      const r = await this.settle(payment.id, g);
      if (r === "paid") return { status: "paid", paymentId: payment.id };
      if (r === "failed") return { status: "failed", paymentId: payment.id, message: g.failureReason ?? "La pasarela rechazó el pago" };
      return { status: "pending", paymentId: payment.id };
    } catch (e) {
      if (e instanceof GatewayUnavailableError) {
        this.logger.warn(`Cobro ${payment.id} sin respuesta de la pasarela: queda pendiente (${e.message})`);
        return { status: "pending", paymentId: payment.id, message: "Estamos confirmando el cobro con la pasarela." };
      }
      throw e;
    }
  }

  /** `pending` → `failed` una sola vez. Devuelve si lo cambió. */
  protected async markFailed(paymentId: string, reason: string, mediaLabel: string | null = null): Promise<boolean> {
    const r = await this.prisma.billingPayment.updateMany({
      where: { id: paymentId, status: "pending" },
      data: { status: "failed", failureReason: reason.slice(0, 300), ...(mediaLabel ? { mediaLabel } : {}) },
    });
    return r.count === 1;
  }

  protected async customer(orgId: string) {
    if (!this.gateway) return null;
    return this.prisma.billingCustomer.findUnique({ where: { orgId_gateway: { orgId, gateway: this.gateway.name } } });
  }

  protected async event(orgId: string, kind: string, paymentId: string | null, details: Record<string, unknown> = {}, dedupeKey?: string): Promise<boolean> {
    try {
      await this.prisma.billingEvent.create({
        data: { orgId, kind, paymentId, dedupeKey: dedupeKey ?? null, details: details as Prisma.InputJsonValue },
      });
      return true;
    } catch (e) {
      // Un aviso ya registrado con la misma clave: no se repite.
      if ((e as { code?: string }).code === "P2002") return false;
      throw e;
    }
  }

  protected async payerEmail(orgId: string, userId: string): Promise<string> {
    const user = await this.prisma.user.findFirst({ where: { id: userId, orgId }, select: { email: true } });
    if (user?.email) return user.email;
    const admin = await this.prisma.user.findFirst({ where: { orgId, role: "ADMIN", isActive: true }, select: { email: true }, orderBy: { createdAt: "asc" } });
    if (!admin) throw new BadRequestException("La empresa no tiene un administrador con correo");
    return admin.email;
  }

  protected requireGateway(): BillingGateway {
    if (!this.enabled() || !this.gateway) throw new BadRequestException("El pago en línea no está disponible en este servidor.");
    return this.gateway;
  }

  protected publicBase(): string {
    const base = publicApiBase();
    if (!base) throw new BadRequestException("Falta la dirección pública de la API (API_PUBLIC_URL) para recibir los avisos de la pasarela.");
    return base;
  }

  protected toDto(p: PaymentRow): BillingPaymentDto {
    return {
      id: p.id,
      kind: p.kind as "plan" | "pack",
      reason: p.reason as BillingPaymentDto["reason"],
      description: paymentDescription(p),
      amountCents: p.amountCents,
      currency: p.currency,
      status: p.status as BillingPaymentDto["status"],
      method: p.method as "auto" | "checkout",
      mediaLabel: p.mediaLabel,
      failureReason: p.failureReason,
      createdAt: p.createdAt.toISOString(),
      paidAt: p.paidAt?.toISOString() ?? null,
    };
  }
}
