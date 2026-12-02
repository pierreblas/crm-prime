import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import {
  AI_PACK_MONTHS,
  BILLING_CARD_NOTICE_DAYS,
  BILLING_GRACE_DAYS,
  BILLING_LINK_REMINDER_DAYS,
  PLANS,
  TRIAL_NOTICE_DAYS,
  TRIAL_PLAN,
  formatCents,
  addCalendarMonths,
  asSentence,
  formatTokens,
  inTrial,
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
import { SystemMailer } from "../auth/system-mailer";
import { billingEmail, type BillingNoticeData, type BillingNoticeKind } from "./billing-emails";
import { pastDueFields, paymentEffect, planChange, renewalAction, type SubState } from "./billing.logic";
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
const DAY_MS = 86_400_000;
/** Un pago en la página de la pasarela que nadie termina caduca a las 24 horas. */
const CHECKOUT_TTL_MS = DAY_MS;

/** Lo que se decide ante un pedido: cobrar algo, o un cambio que no se cobra. */
type Decision = NewPayment | { done: "scheduled" | "applied"; message: string };

/** La pasarela dijo que no (o no contestó) al empezar algo: un 400 con su motivo, no un error interno. */
class GatewayRefused extends BadRequestException {
  constructor(readonly reason: string) {
    super(`No se pudo continuar con la pasarela de pagos. ${asSentence(reason)}`);
  }
}

/** Una llamada a la pasarela cuyo fallo se le dice a la persona tal cual. */
async function viaGateway<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    throw new GatewayRefused((e as Error).message);
  }
}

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
    @Optional() @Inject(SystemMailer) private readonly mailer: SystemMailer | null = null,
  ) {}

  enabled(): boolean {
    return tenancyMode === "multi" && !!this.gateway;
  }

  currency(): string {
    return (env("BILLING_CURRENCY") ?? "USD").toUpperCase();
  }

  graceDays(): number {
    const n = Number(env("BILLING_GRACE_DAYS"));
    return Number.isFinite(n) && n >= 0 ? n : BILLING_GRACE_DAYS;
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
            nextAttemptAt: sub.status === "past_due" ? (sub.nextAttemptAt?.toISOString() ?? null) : null,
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
    const decision = await this.decide(orgId, input);
    if ("done" in decision) {
      return { status: decision.done === "applied" ? "paid" : "scheduled", paymentId: null, message: decision.message };
    }
    const spec = decision;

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
      try {
        const reg = await this.registration(orgId, userId, { p: payment.id });
        return { status: "redirect", url: reg.url, paymentId: payment.id };
      } catch (e) {
        if (e instanceof GatewayRefused) await this.markFailed(payment.id, e.reason);
        throw e;
      }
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
      throw new GatewayRefused((e as Error).message);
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
        if (payment?.status === "pending" && payment.method === "auto") {
          // Una página de tarjeta que quedó abierta y se termina después de pedir otro
          // pago: la tarjeta se guarda, pero cobrar sería cobrar dos veces.
          const newer = await this.prisma.billingPayment.count({ where: { orgId: owner.orgId, createdAt: { gt: payment.createdAt } } });
          if (newer) {
            await this.prisma.billingPayment.updateMany({
              where: { id: payment.id, status: "pending" },
              data: { status: "canceled", failureReason: "Se pidió otro pago" },
            });
            return { orgSlug: owner.slug, paymentId: null, ok: true };
          }
          await this.chargeCard(payment, owner.customer.gatewayCustomerId);
        }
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
    await viaGateway(() => gateway.removeCard(customer.gatewayCustomerId));
    await this.prisma.billingCustomer.update({ where: { id: customer.id }, data: { cardBrand: null, cardLast4: null, cardSavedAt: null } });
    await this.event(orgId, "card_removed", null, { by: userId });
  }

  /** La consola del operador: el cobro de una empresa (fuera de su contexto). */
  async forOperator(orgId: string): Promise<BillingStateDto | null> {
    if (!this.enabled()) return null;
    return runInOrg(orgId, () => this.state());
  }

  /** La consola cancela la renovación de una empresa; queda en su bitácora con el operador. */
  async operatorCancel(orgId: string, actor: string): Promise<void> {
    await runInOrg(orgId, async () => {
      const sub = await this.prisma.billingSubscription.findUnique({ where: { orgId } });
      if (!sub || sub.status !== "active") throw new BadRequestException("Esta empresa no tiene una suscripción activa.");
      await this.prisma.billingSubscription.update({ where: { orgId }, data: { cancelAtPeriodEnd: true } });
      await this.event(orgId, "renewal_canceled", null, { by: actor, operator: true });
    });
  }

  /** Cancelar la renovación: sigue hasta el fin de lo pagado y ese día pasa a Gratis. */
  async cancelRenewal(userId: string): Promise<void> {
    await this.setCancel(true, userId);
    const orgId = this.tenant.orgId();
    const sub = await this.prisma.billingSubscription.findUnique({ where: { orgId } });
    if (sub) {
      await this.notify(orgId, "canceled", `${sub.periodEnd.toISOString()}:${Date.now()}`, {
        planName: PLANS[sub.plan as PlanKey]?.name ?? sub.plan,
        amount: formatCents(planPriceCents(sub.plan as PlanKey, sub.period as BillingPeriodKey), this.currency()),
        date: this.day(sub.periodEnd),
      });
    }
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
      // En la prueba del alta, el periodo pagado empieza cuando termina la prueba.
      const org = await tx.organization.findUnique({ where: { id: orgId }, select: { plan: true, trialEndsAt: true } });
      const trialEndsAt = org && inTrial(org.plan, org.trialEndsAt, now) ? org.trialEndsAt : null;
      const effect = paymentEffect({ sub: sub as SubState | null, payment, paidAt: now, trialEndsAt });
      if (effect.sub) {
        if (sub) {
          await tx.billingSubscription.update({ where: { orgId }, data: { ...effect.sub, gateway: payment.gateway } });
        } else {
          await tx.billingSubscription.create({
            data: {
              orgId,
              gateway: payment.gateway,
              plan: effect.sub.plan!,
              period: effect.sub.period!,
              status: "active",
              periodStart: effect.sub.periodStart!,
              periodEnd: effect.sub.periodEnd!,
            },
          });
        }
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

  /** Tras un pago confirmado: aviso con lo pagado y hasta cuándo. */
  protected async onPaid(payment: PaymentRow): Promise<void> {
    const sub = payment.kind === "plan" ? await this.prisma.billingSubscription.findUnique({ where: { orgId: payment.orgId } }) : null;
    const isPack = payment.kind === "pack";
    const paidAt = payment.paidAt ?? new Date();
    await this.notify(payment.orgId, "paid", payment.id, {
      planName: isPack ? paymentDescription(payment) : (PLANS[payment.plan as PlanKey]?.name ?? ""),
      amount: formatCents(payment.amountCents, payment.currency),
      date: this.day(isPack ? addCalendarMonths(paidAt, AI_PACK_MONTHS) : (sub?.periodEnd ?? paidAt)),
      isPack,
    });
  }

  /**
   * Tras un cobro fallido. Una renovación cobrada a la tarjeta deja la
   * suscripción pendiente de pago, con su gracia y el próximo reintento; un
   * pago único fallido solo guarda el motivo.
   */
  protected async onFailed(payment: PaymentRow, reason: string): Promise<void> {
    if (payment.kind !== "plan" || payment.reason !== "renewal") return;
    const sub = await this.prisma.billingSubscription.findUnique({ where: { orgId: payment.orgId } });
    if (!sub || sub.status === "ended") return;
    if (payment.method === "auto") {
      const attempt = (sub.status === "past_due" ? sub.attempts : 0) + 1;
      await this.prisma.billingSubscription.update({
        where: { orgId: payment.orgId },
        data: pastDueFields({ periodEnd: sub.periodEnd, attempt, graceDays: this.graceDays(), auto: true, reason }),
      });
    } else {
      await this.prisma.billingSubscription.update({ where: { orgId: payment.orgId }, data: { lastFailure: reason.slice(0, 300) } });
    }
    await this.onRenewalFailed(payment, reason);
  }

  /**
   * Tras una renovación fallida: aviso con el motivo, hasta cuándo conserva el
   * plan (el fin de la gracia o, si aún no vence, el del periodo) y cuándo se
   * reintenta; sin reintento pendiente no se promete otro.
   */
  protected async onRenewalFailed(payment: PaymentRow, reason: string): Promise<void> {
    const sub = await this.prisma.billingSubscription.findUnique({ where: { orgId: payment.orgId } });
    const retry = sub?.status === "past_due" ? sub.nextAttemptAt : null;
    await this.notify(payment.orgId, "charge_failed", payment.id, {
      planName: PLANS[payment.plan as PlanKey]?.name ?? "",
      amount: formatCents(payment.amountCents, payment.currency),
      date: this.day(sub?.graceEndsAt ?? sub?.periodEnd ?? new Date()),
      reason,
      ...(retry ? { retryDate: this.day(retry) } : {}),
    });
  }

  /** Al terminar una suscripción: aviso de que pasó a Gratis. */
  protected async onEnded(orgId: string, _reason: "canceled" | "unpaid"): Promise<void> {
    const sub = await this.prisma.billingSubscription.findUnique({ where: { orgId } });
    if (!sub) return;
    await this.notify(orgId, "downgraded", sub.periodEnd.toISOString(), {
      planName: PLANS[sub.plan as PlanKey]?.name ?? sub.plan,
      amount: formatCents(planPriceCents(sub.plan as PlanKey, sub.period as BillingPeriodKey), this.currency()),
      date: this.day(new Date()),
    });
  }

  /**
   * Manda un aviso a los administradores de la empresa, una sola vez por clave
   * (la bitácora lo recuerda). Sin correo del sistema, queda solo en la bitácora.
   */
  protected async notify(orgId: string, kind: BillingNoticeKind, key: string, data: Omit<BillingNoticeData, "orgName" | "url">): Promise<boolean> {
    const fresh = await this.event(orgId, "notice", null, { kind }, `notice:${kind}:${key}`);
    if (!fresh || !this.mailer?.enabled()) return fresh;
    const [org, admins] = await Promise.all([
      this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true, slug: true } }),
      this.prisma.user.findMany({ where: { orgId, role: "ADMIN", isActive: true }, select: { email: true } }),
    ]);
    if (!org) return fresh;
    const mail = billingEmail(kind, { ...data, orgName: org.name, url: `${orgWebUrl(org.slug)}/settings?tab=plan` });
    for (const a of admins) {
      await this.mailer.send({ to: a.email, ...mail }).catch((e: Error) => this.logger.warn(`Aviso «${kind}» sin enviar a un administrador de ${orgId}: ${e.message}`));
    }
    return fresh;
  }

  /** «30 de diciembre», en la zona de cobro (por omisión, la de Lima). */
  private day(d: Date): string {
    const timeZone = env("BILLING_TIME_ZONE") ?? "America/Lima";
    try {
      return d.toLocaleDateString("es", { day: "numeric", month: "long", timeZone });
    } catch {
      return d.toLocaleDateString("es", { day: "numeric", month: "long", timeZone: "UTC" });
    }
  }

  // ── Barrido (lo llama BillingRenewalsService, ya dentro de la empresa) ──

  /**
   * Avisos que dependen de la fecha, en todas las empresas con suscripción:
   * sin tarjeta, «toca pagar» 7 y 3 días antes y el día del vencimiento; con
   * tarjeta y periodo de 6 meses o un año, «se renueva» 7 días antes; y el
   * último día de la gracia. Cada uno una sola vez. Devuelve cuántos mandó.
   */
  async sendReminders(now: Date = new Date()): Promise<number> {
    if (!this.gateway) return 0;
    const soon = new Date(now.getTime() + Math.max(...BILLING_LINK_REMINDER_DAYS, BILLING_CARD_NOTICE_DAYS) * DAY_MS);
    const subs = await runUnscoped("cobros: avisos por fecha", () =>
      this.prisma.billingSubscription.findMany({
        where: { status: { in: ["active", "past_due"] }, OR: [{ periodEnd: { lte: soon } }, { graceEndsAt: { lte: new Date(now.getTime() + DAY_MS) } }] },
        take: 500,
      }),
    );
    let sent = 0;
    for (const sub of subs) {
      try {
        sent += await runInOrg(sub.orgId, () => this.remindersFor(sub, now));
      } catch (e) {
        this.logger.error(`Avisos de ${sub.orgId}: ${(e as Error).message}`);
      }
    }
    return sent;
  }

  /**
   * La prueba del alta: un correo TRIAL_NOTICE_DAYS días antes de que termine,
   * una vez por prueba, a las empresas que siguen en Gratis (si ya pagan un
   * plan, la prueba no manda). No depende de la pasarela: la prueba existe en
   * la nube aunque el cobro en línea no esté configurado. Devuelve cuántos mandó.
   */
  async sendTrialReminders(now: Date = new Date()): Promise<number> {
    if (tenancyMode !== "multi") return 0;
    const orgs = await runUnscoped("cobros: pruebas que terminan", () =>
      this.prisma.organization.findMany({
        where: { isActive: true, plan: "free", trialEndsAt: { gt: now, lte: new Date(now.getTime() + TRIAL_NOTICE_DAYS * DAY_MS) } },
        select: { id: true, trialEndsAt: true },
        take: 500,
      }),
    );
    const plan = PLANS[TRIAL_PLAN];
    let sent = 0;
    for (const o of orgs) {
      try {
        const fresh = await runInOrg(o.id, () =>
          this.notify(o.id, "trial_ending", o.trialEndsAt!.toISOString(), {
            planName: plan.name,
            amount: `${formatCents(planPriceCents(TRIAL_PLAN, "month"), this.currency())} al mes`,
            date: this.day(o.trialEndsAt!),
          }),
        );
        if (fresh) sent++;
      } catch (e) {
        this.logger.error(`Aviso de fin de prueba de ${o.id}: ${(e as Error).message}`);
      }
    }
    return sent;
  }

  private async remindersFor(sub: Prisma.BillingSubscriptionGetPayload<object>, now: Date): Promise<number> {
    const hasCard = !!(await this.customer(sub.orgId))?.cardLast4;
    const plan = (sub.pendingPlan ?? sub.plan) as PlanKey;
    const period = (sub.pendingPeriod ?? sub.period) as BillingPeriodKey;
    const data = { planName: PLANS[plan]?.name ?? plan, amount: formatCents(planPriceCents(plan, period), this.currency()) };
    let sent = 0;
    if (sub.status === "past_due" && sub.graceEndsAt && sub.graceEndsAt > now && sub.graceEndsAt.getTime() - now.getTime() <= DAY_MS) {
      if (await this.notify(sub.orgId, "grace_last_day", sub.graceEndsAt.toISOString(), { ...data, date: this.day(sub.graceEndsAt) })) sent++;
    }
    if (sub.cancelAtPeriodEnd) return sent;
    const daysLeft = (sub.periodEnd.getTime() - now.getTime()) / DAY_MS;
    if (!hasCard && daysLeft <= Math.max(...BILLING_LINK_REMINDER_DAYS)) {
      const step = daysLeft > 3 ? 7 : daysLeft > 0 ? 3 : 0;
      if (await this.notify(sub.orgId, "pay_due", `${sub.periodEnd.toISOString()}:${step}`, { ...data, date: this.day(sub.periodEnd) })) sent++;
    } else if (hasCard && sub.status === "active" && sub.period !== "month" && daysLeft > 0 && daysLeft <= BILLING_CARD_NOTICE_DAYS) {
      if (await this.notify(sub.orgId, "renews_soon", sub.periodEnd.toISOString(), { ...data, date: this.day(sub.periodEnd) })) sent++;
    }
    return sent;
  }

  /** Lo que toca con la suscripción de la empresa en curso: cobrar, esperar, reintentar o terminar. */
  async processRenewal(now: Date = new Date()): Promise<"none" | "charged" | "failed" | "awaiting" | "ended"> {
    const orgId = this.tenant.orgId();
    const sub = await this.prisma.billingSubscription.findUnique({ where: { orgId } });
    if (!sub || !this.gateway) return "none";
    const customer = await this.customer(orgId);
    const action = renewalAction({ sub, hasCard: !!customer?.cardLast4, now, graceDays: this.graceDays() });
    if (action.kind === "none") return "none";
    if (action.kind === "end") {
      await this.prisma.$transaction([
        this.prisma.billingSubscription.update({ where: { orgId }, data: { status: "ended", nextAttemptAt: null } }),
        this.prisma.organization.update({ where: { id: orgId }, data: { plan: "free" } }),
      ]);
      await this.event(orgId, "subscription_ended", null, { reason: action.reason, plan: sub.plan });
      this.logger.log(`Suscripción de ${orgId} terminada (${action.reason === "canceled" ? "cancelada" : "sin pago"}): pasa a Gratis`);
      await this.onEnded(orgId, action.reason);
      return "ended";
    }
    if (action.kind === "await_link") {
      await this.prisma.billingSubscription.update({
        where: { orgId },
        data: pastDueFields({ periodEnd: sub.periodEnd, attempt: 0, graceDays: this.graceDays(), auto: false, reason: null }),
      });
      await this.event(orgId, "renewal_due", null, { periodEnd: sub.periodEnd.toISOString() });
      return "awaiting";
    }
    // Un cobro de renovación cuyo resultado aún no se sabe: no se cobra otra vez.
    const inFlight = await this.prisma.billingPayment.findFirst({ where: { orgId, status: "pending", reason: "renewal", method: "auto" } });
    if (inFlight) return "none";
    const plan = (sub.pendingPlan ?? sub.plan) as PlanKey;
    const period = (sub.pendingPeriod ?? sub.period) as BillingPeriodKey;
    const payment = await this.createPayment(orgId, { kind: "plan", reason: "renewal", plan, period, amountCents: planPriceCents(plan, period) }, "auto", "system");
    const r = await this.chargeCard(payment, customer!.gatewayCustomerId);
    return r.status === "paid" ? "charged" : r.status === "failed" ? "failed" : "none";
  }

  /**
   * Un pago que sigue pendiente pasado un rato: se le pregunta a la pasarela
   * (por si su aviso se perdió). Un pago en su página que nadie terminó caduca
   * a las 24 horas; un cobro a tarjeta que la pasarela no conoce, también.
   */
  async recheckPayment(id: string, now: Date = new Date()): Promise<"settled" | "expired" | "skipped"> {
    const orgId = this.tenant.orgId();
    const gateway = this.gateway;
    const p = await this.prisma.billingPayment.findFirst({ where: { id, orgId, status: "pending" } });
    if (!p || !gateway || p.gateway !== gateway.name) return "skipped";
    const old = now.getTime() - p.createdAt.getTime() > CHECKOUT_TTL_MS;
    try {
      const g = p.gatewayToken ? await gateway.getPayment(p.gatewayToken) : p.method === "auto" ? await gateway.getPaymentByOrder(p.id) : null;
      if (g && (await this.settle(p.id, g)) !== "ignored") return "settled";
    } catch (e) {
      if (e instanceof GatewayUnavailableError) return "skipped";
      // La pasarela no conoce esa orden: nunca llegó a cobrarse.
    }
    if (!old) return "skipped";
    const r = await this.prisma.billingPayment.updateMany({
      where: { id: p.id, status: "pending" },
      data: { status: "expired", failureReason: "El pago no se completó" },
    });
    return r.count ? "expired" : "skipped";
  }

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
      const { customerId } = await viaGateway(() => gateway.ensureCustomer({ orgId, name: org?.name ?? orgId, email }));
      customer = await this.prisma.billingCustomer.create({ data: { orgId, gateway: gateway.name, gatewayCustomerId: customerId, email } });
    }
    const query = ref.p ? `p=${ref.p}` : `c=${customer.id}`;
    return viaGateway(() => gateway.startCardRegistration({ customerId: customer.gatewayCustomerId, returnUrl: `${base}/api/v1/billing/gateway/card-return?${query}` }));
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

  /**
   * Qué se cobra y por qué, según lo pedido y la suscripción que hay; o un
   * cambio que no se cobra (bajar de plan o cambiar de periodo se deja para la
   * renovación; una subida de menos de un dólar se aplica sin más).
   */
  private async decide(orgId: string, input: StartCheckoutInput): Promise<Decision> {
    if (input.kind === "pack") {
      return { kind: "pack", reason: "pack", pack: input.pack, amountCents: packPriceCents(input.pack) };
    }
    const now = new Date();
    const sub = await this.prisma.billingSubscription.findUnique({ where: { orgId } });
    const live = sub && sub.status !== "ended";
    if (!live) {
      return { kind: "plan", reason: "first", plan: input.plan, period: input.period, amountCents: planPriceCents(input.plan, input.period) };
    }
    const nextPlan = (sub.pendingPlan ?? sub.plan) as PlanKey;
    const nextPeriod = (sub.pendingPeriod ?? sub.period) as BillingPeriodKey;
    const renewal = { kind: "plan" as const, reason: "renewal" as const, plan: nextPlan, period: nextPeriod, amountCents: planPriceCents(nextPlan, nextPeriod) };

    if (sub.status === "past_due") {
      if (input.plan !== nextPlan || input.period !== nextPeriod) {
        throw new BadRequestException("Tienes un pago pendiente: primero paga la renovación de tu plan.");
      }
      return renewal;
    }

    // Sin tarjeta, la renovación se paga a mano: se puede en la última semana.
    const dueSoon = sub.periodEnd.getTime() - now.getTime() <= Math.max(...BILLING_LINK_REMINDER_DAYS) * DAY_MS;
    if (input.plan === nextPlan && input.period === nextPeriod && dueSoon && !(await this.customer(orgId))?.cardLast4) return renewal;

    const change = planChange({ sub, to: input.plan, period: input.period, now });
    switch (change.kind) {
      case "same":
        if (sub.pendingPlan || sub.pendingPeriod) {
          await this.prisma.billingSubscription.update({ where: { orgId }, data: { pendingPlan: null, pendingPeriod: null } });
          await this.event(orgId, "plan_change_cleared", null);
          return { done: "scheduled", message: "Listo: seguirás con tu plan actual." };
        }
        throw new BadRequestException("Ya tienes este plan.");
      case "blocked_past_due":
        throw new BadRequestException("Tienes un pago pendiente: primero paga la renovación de tu plan.");
      case "at_renewal": {
        const samePlan = input.plan === sub.plan;
        const samePeriod = input.period === sub.period;
        await this.prisma.billingSubscription.update({
          where: { orgId },
          data: { pendingPlan: samePlan ? null : input.plan, pendingPeriod: samePeriod ? null : input.period },
        });
        await this.event(orgId, "plan_change_scheduled", null, { plan: input.plan, period: input.period });
        return { done: "scheduled", message: "El cambio se aplica en tu próxima renovación." };
      }
      case "upgrade_free":
        await this.prisma.$transaction([
          this.prisma.billingSubscription.update({ where: { orgId }, data: { plan: input.plan } }),
          this.prisma.organization.update({ where: { id: orgId }, data: { plan: input.plan } }),
        ]);
        await this.event(orgId, "plan_upgraded", null, { plan: input.plan, cents: 0 });
        return { done: "applied", message: `Listo: ya tienes ${PLANS[input.plan].name}.` };
      case "upgrade":
        return { kind: "plan", reason: "upgrade", plan: input.plan, period: sub.period as BillingPeriodKey, amountCents: change.cents };
    }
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
