import { BadRequestException, ConflictException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  AI_PACK_MONTHS,
  BILLING_CARD_NOTICE_DAYS,
  BILLING_GRACE_DAYS,
  BILLING_LINK_REMINDER_DAYS,
  PLANS,
  PLATFORM_PAYMENTS_LIMIT,
  PLATFORM_EMAIL_GROUPS,
  PLATFORM_TRIALS_DAYS,
  PLATFORM_TRIALS_LIMIT,
  TRIAL_EMAIL_KINDS,
  TRIAL_EMAIL_STAGES,
  TRIAL_ENDED_NOTICE_DAYS,
  TRIAL_ENDED_WINDOW_DAYS,
  TRIAL_NOTICE_DAYS,
  TRIAL_PLAN,
  formatCents,
  addCalendarMonths,
  applyCredit,
  asSentence,
  formatTokens,
  inTrial,
  packPriceCents,
  packTokens,
  planFor,
  planPriceCents,
  referralRewardCents,
  trialEmailDue,
  trialEmailDueAt,
  type AiPackKey,
  type BillingPaymentDto,
  type BillingPeriodKey,
  type BillingQuoteDto,
  type BillingStateDto,
  type CheckoutResultDto,
  type PlanKey,
  type PlatformPaymentsDto,
  type PlatformTrialEmail,
  type PlatformEmailGroup,
  type PlatformEmailRow,
  type PlatformEmailsDto,
  type PlatformEmailsQuery,
  type PlatformTrialRow,
  type PlatformTrialsDto,
  type StartCheckoutInput,
  type TrialEmailKind,
  type TrialEmailStage,
} from "@crm/shared";
import { env } from "../../common/utils/env";
import { publicApiBase } from "../../common/utils/public-api-base";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { runInOrg, runUnscoped, tenancyMode } from "../../infra/tenant/tenant.context";
import { orgWebUrl, webBaseUrl } from "../auth/system-email";
import { SystemMailer } from "../auth/system-mailer";
import { AiSettingsService } from "../ai/ai-settings.service";
import { creditBalance, lockCredit } from "./billing-credit";
import { readReferralSettings } from "./referral-settings";
import { billingEmail, type BillingNoticeData, type BillingNoticeKind } from "./billing-emails";
import { pastDueFields, paymentEffect, planChange, renewalAction, type SubState } from "./billing.logic";
import { BILLING_GATEWAY, GatewayUnavailableError, type BillingGateway, type GatewayPayment } from "./gateway";
import { readTrialUsage, trialEmailFacts } from "./trial-usage";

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
/** Hasta cuántos días atrás repasa el barrido los pagos confirmados sin premio de referido. */
const REWARD_REPAIR_DAYS = 35;

/** Lo que se decide ante un pedido: cobrar algo, o un cambio que no se cobra. */
type Decision = NewPayment | { done: "scheduled" | "applied"; message: string };
/**
 * Lo mismo, antes de escribir nada: el pago que habría que crear, o el cambio
 * que no se cobra («clear»: olvidar el cambio pedido; «at_renewal»: dejarlo
 * para la renovación; «upgrade_free»: una subida de menos de un dólar).
 */
type Resolved = NewPayment | { change: "clear" | "at_renewal" | "upgrade_free"; message: string };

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
    if (!this.enabled()) return { enabled: false, currency: this.currency(), creditCents: 0, subscription: null, card: null, payments: [] };
    const [sub, customer, payments, creditCents] = await Promise.all([
      this.prisma.billingSubscription.findUnique({ where: { orgId } }),
      this.customer(orgId),
      this.prisma.billingPayment.findMany({ where: { orgId }, orderBy: { createdAt: "desc" }, take: 20 }),
      creditBalance(this.prisma, orgId),
    ]);
    const next = sub ? applyCredit({ priceCents: planPriceCents((sub.pendingPlan ?? sub.plan) as PlanKey, (sub.pendingPeriod ?? sub.period) as BillingPeriodKey), balanceCents: creditCents }) : null;
    return {
      enabled: true,
      currency: this.currency(),
      creditCents,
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
            nextChargeCents: next!.chargeCents,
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

  /** El saldo de referidos de la empresa en curso, en centavos. */
  creditBalance(): Promise<number> {
    return creditBalance(this.prisma, this.tenant.orgId());
  }

  /** Lo que costaría ahora un plan de la empresa en curso: su precio, el saldo que se usaría y lo que queda por cobrar. */
  async nextCharge(plan: PlanKey, period: BillingPeriodKey): Promise<{ priceCents: number; creditCents: number; chargeCents: number }> {
    const priceCents = planPriceCents(plan, period);
    return { priceCents, ...applyCredit({ priceCents, balanceCents: await this.creditBalance() }) };
  }

  /**
   * La cifra antes de cobrar: qué se cobraría por este pedido con el saldo de
   * ahora. No escribe nada. Cuenta también el saldo apartado por un pago que
   * sigue a medias, porque pedir este lo anula y lo devuelve.
   */
  async quote(input: StartCheckoutInput): Promise<BillingQuoteDto> {
    this.requireGateway();
    const orgId = this.tenant.orgId();
    const currency = this.currency();
    const r = await this.resolve(orgId, input);
    if ("change" in r) {
      const description = input.kind === "plan" ? `Plan ${PLANS[input.plan].name}` : "";
      return { action: r.change === "upgrade_free" ? "applied" : "scheduled", description, priceCents: 0, creditCents: 0, chargeCents: 0, currency, message: r.message };
    }
    let balanceCents = 0;
    if (r.kind === "plan") {
      const held = await this.stalePending(orgId);
      balanceCents = (await creditBalance(this.prisma, orgId)) + held.reduce((n, p) => n + p.creditCents, 0);
    }
    const use = applyCredit({ priceCents: r.amountCents, balanceCents });
    return { action: "pay", description: paymentDescription(r), priceCents: r.amountCents, creditCents: use.creditCents, chargeCents: use.chargeCents, currency, message: null };
  }

  /**
   * Los pagos a medias que un pedido nuevo deja sin efecto: los de la página de
   * la pasarela, los de cero que no llegaron a confirmarse y, sin tarjeta
   * guardada, los «con tarjeta» (están esperando el registro de la tarjeta: no
   * hay cobro en vuelo).
   */
  private async stalePending(orgId: string): Promise<{ id: string; creditCents: number }[]> {
    const hasCard = !!(await this.customer(orgId))?.cardLast4;
    return this.prisma.billingPayment.findMany({
      where: { orgId, status: "pending", method: { in: hasCard ? ["checkout", "credit"] : ["checkout", "credit", "auto"] } },
      select: { id: true, creditCents: true },
    });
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

    // Pedir otro pago deja sin efecto el que seguía a medias, y devuelve el saldo
    // que tenía apartado.
    for (const p of await this.stalePending(orgId)) await this.closePending(p.id, "canceled", "Se pidió otro pago");
    const customer = await this.customer(orgId);

    // Si la pantalla dijo cuánto iba a cobrar y ya es otro importe, no se crea el pago.
    const payment = await this.createPayment(orgId, spec, input.method === "card" ? "auto" : "checkout", userId, input.expectedChargeCents);
    // El saldo lo cubre entero: no hay nada que cobrar ni tarjeta que pedir.
    if (payment.method === "credit") return this.payWithCredit(payment);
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
        // El pago que esperaba esta tarjeta ya se anuló al pedir otro: la tarjeta
        // se guarda, pero no hay pago que mirar.
        if (payment?.status === "canceled") return { orgSlug: owner.slug, paymentId: null, ok: true };
        if (payment?.status === "pending" && payment.method === "auto") {
          // Una página de tarjeta que quedó abierta y se termina después de pedir otro
          // pago: la tarjeta se guarda, pero cobrar sería cobrar dos veces.
          const newer = await this.prisma.billingPayment.count({ where: { orgId: owner.orgId, createdAt: { gt: payment.createdAt } } });
          if (newer) {
            await this.closePending(payment.id, "canceled", "Se pidió otro pago");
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

  /**
   * La consola del operador: los pagos de todas las empresas en un periodo
   * (sin periodo, el mes en curso), del más reciente al más antiguo. Un pago
   * cuenta en el día en que se confirmó; si no se confirmó, en el que se pidió.
   * Los totales son de todo el periodo aunque la lista se corte en el tope.
   */
  async operatorPayments(range?: { from: Date; to: Date }, limit = PLATFORM_PAYMENTS_LIMIT): Promise<PlatformPaymentsDto> {
    const now = new Date();
    const from = range?.from ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const to = range?.to ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const within = { gte: from, lt: to };
    const where = { OR: [{ paidAt: within }, { paidAt: null, createdAt: within }] };
    return runUnscoped("consola de plataforma: pagos", async () => {
      const [found, byStatus] = await Promise.all([
        this.prisma.billingPayment.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: limit + 1,
          include: { org: { select: { id: true, name: true } } },
        }),
        this.prisma.billingPayment.groupBy({ by: ["status"], where, _sum: { amountCents: true, creditCents: true }, _count: { _all: true } }),
      ]);
      const of = (status: string) => byStatus.find((g) => g.status === status);
      const when = (p: PaymentRow) => (p.paidAt ?? p.createdAt).getTime();
      return {
        available: this.enabled(),
        currency: this.currency(),
        from: from.toISOString(),
        to: to.toISOString(),
        totals: {
          paidCents: of("paid")?._sum.amountCents ?? 0,
          paidCount: of("paid")?._count._all ?? 0,
          creditCents: of("paid")?._sum.creditCents ?? 0,
          failedCount: of("failed")?._count._all ?? 0,
          pendingCount: of("pending")?._count._all ?? 0,
        },
        rows: found
          .slice(0, limit)
          .sort((a, b) => when(b) - when(a))
          .map((p) => ({ ...this.toDto(p), org: p.org })),
        truncated: found.length > limit,
      };
    });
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
    const applied = await this.applyPaid(payment, now, { mediaLabel: g.mediaLabel, gatewayOrder: g.gatewayOrder ?? payment.gatewayOrder });
    if (!applied) return "ignored";
    this.logger.log(`Pago ${payment.id} confirmado: ${paymentDescription(payment)}`);
    await this.onPaid(payment);
    await this.rewardReferrer(payment, now);
    return "paid";
  }

  /**
   * `pending` → `paid` una sola vez y, en la misma operación de la base, todo lo
   * que trae ese pago: el periodo de la suscripción, el plan de la empresa o
   * los tokens. Devuelve false si el pago ya no estaba pendiente.
   */
  protected async applyPaid(payment: PaymentRow, now: Date, g: { mediaLabel: string | null; gatewayOrder: string | null }): Promise<boolean> {
    const orgId = payment.orgId;
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.billingPayment.updateMany({
        where: { id: payment.id, orgId, status: "pending" },
        data: { status: "paid", paidAt: now, mediaLabel: g.mediaLabel, gatewayOrder: g.gatewayOrder },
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
  }

  /**
   * Un pago que el saldo cubre entero: se confirma al momento, sin pasarela, y
   * hace todo lo que hace un pago confirmado.
   */
  protected async payWithCredit(payment: PaymentRow): Promise<CheckoutResultDto> {
    const now = new Date();
    const applied = await this.applyPaid(payment, now, { mediaLabel: "Saldo", gatewayOrder: null });
    if (applied) {
      this.logger.log(`Pago ${payment.id} cubierto con saldo: ${paymentDescription(payment)}`);
      await this.onPaid(payment);
      await this.rewardReferrer(payment, now);
    }
    return { status: "paid", paymentId: payment.id };
  }

  // ── Referidos: el premio a quien recomendó ───────────────────

  /**
   * Tras un pago confirmado, el premio a quien recomendó a esta empresa. Va
   * después y aparte del pago, que ya está aplicado: un fallo aquí se registra
   * y no cambia nada del pago (el barrido lo repasa con `awardMissingRewards`).
   */
  private async rewardReferrer(payment: PaymentRow, now: Date): Promise<void> {
    try {
      await this.awardReferral(payment, now);
    } catch (e) {
      this.logger.error(`Premio de referido del pago ${payment.id} sin dar: ${(e as Error).message}`);
    }
  }

  /**
   * Da a quien recomendó a la empresa de este pago su saldo: el importe por mes
   * de los ajustes del programa (el de ahora, no el de cuando llegó el referido)
   * por cada mes que cubre, solo por un primer pago o una renovación de plan, y
   * solo si sigue activa. Con el programa apagado los referidos que ya existen
   * siguen dando premio: apagarlo solo cierra la entrada de nuevos.
   * Es una fila de OTRA empresa, por eso va fuera de la operación
   * del pago y sin acotar; es única por pago, así que repetirlo no da dos.
   * La primera vez que ese referido paga se avisa por correo. Si quien recomendó
   * tenía su plan pendiente de pago y el saldo ya lo cubre, lo renueva el
   * siguiente barrido: aquí no se toca la suscripción de otra empresa.
   * Devuelve si dio el premio.
   */
  protected async awardReferral(payment: PaymentRow, now: Date): Promise<boolean> {
    if (payment.kind !== "plan" || (payment.reason !== "first" && payment.reason !== "renewal") || !payment.period) return false;
    const period = payment.period as BillingPeriodKey;
    const given = await runUnscoped("referidos: premio por un pago confirmado", async () => {
      const referral = await this.prisma.referral.findUnique({
        where: { referredOrgId: payment.orgId },
        select: { id: true, referrerOrgId: true, referrer: { select: { isActive: true } }, referred: { select: { name: true } } },
      });
      if (!referral || !referral.referrer.isActive) return null;
      const perMonthCents = (await readReferralSettings(this.prisma)).settings.rewardCentsPerMonth;
      const cents = referralRewardCents(period, perMonthCents);
      try {
        await this.prisma.billingCredit.create({
          data: { orgId: referral.referrerOrgId, kind: "reward", cents, referralId: referral.id, paymentId: payment.id, createdBy: "system" },
        });
      } catch (e) {
        // Ya se dio por este pago (otro aviso de la pasarela, o el barrido).
        if ((e as { code?: string }).code === "P2002") return null;
        throw e;
      }
      const first = await this.prisma.referral.updateMany({ where: { id: referral.id, firstPaidAt: null }, data: { firstPaidAt: now } });
      return { referralId: referral.id, referrerOrgId: referral.referrerOrgId, referredName: referral.referred.name, first: first.count === 1, cents, perMonthCents };
    });
    if (!given) return false;
    this.logger.log(`Premio de referido: ${formatCents(given.cents, payment.currency)} para ${given.referrerOrgId} por el pago ${payment.id}`);
    if (given.first) {
      await runInOrg(given.referrerOrgId, () =>
        this.notify(given.referrerOrgId, "referral_first_paid", given.referralId, {
          planName: "",
          amount: formatCents(given.cents, payment.currency),
          date: this.day(now),
          referredName: given.referredName,
          monthlyReward: formatCents(given.perMonthCents, payment.currency),
        }),
      );
    }
    return true;
  }

  /**
   * El repaso del barrido: pagos de plan confirmados de empresas referidas que
   * se quedaron sin premio (el paso de después del pago no llegó a correr). Solo
   * los de los últimos REWARD_REPAIR_DAYS días y posteriores a que existiera el
   * referido: poner un referido a mano no premia pagos anteriores. Devuelve
   * cuántos dio.
   */
  async awardMissingRewards(now: Date = new Date()): Promise<number> {
    if (!this.gateway) return 0;
    const since = new Date(now.getTime() - REWARD_REPAIR_DAYS * DAY_MS);
    const missing = await runUnscoped("referidos: premios que faltaron", async () => {
      const referrals = await this.prisma.referral.findMany({ select: { referredOrgId: true, createdAt: true } });
      if (!referrals.length) return [];
      const from = new Map(referrals.map((r) => [r.referredOrgId, r.createdAt]));
      const payments = await this.prisma.billingPayment.findMany({
        where: { orgId: { in: [...from.keys()] }, status: "paid", kind: "plan", reason: { in: ["first", "renewal"] }, paidAt: { gte: since } },
        orderBy: { paidAt: "asc" },
        take: 500,
      });
      if (!payments.length) return [];
      const done = new Set(
        (await this.prisma.billingCredit.findMany({ where: { kind: "reward", paymentId: { in: payments.map((p) => p.id) } }, select: { paymentId: true } })).map((c) => c.paymentId),
      );
      return payments.filter((p) => !done.has(p.id) && p.paidAt! >= from.get(p.orgId)!);
    });
    let given = 0;
    for (const p of missing) {
      try {
        if (await runInOrg(p.orgId, () => this.awardReferral(p, p.paidAt ?? now))) given++;
      } catch (e) {
        this.logger.error(`Premio de referido del pago ${p.id} sin dar: ${(e as Error).message}`);
      }
    }
    return given;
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
      ...(payment.creditCents > 0 ? { credit: formatCents(payment.creditCents, payment.currency), coveredByCredit: payment.method === "credit" } : {}),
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
   * En la bitácora queda también cómo salió: a cuántos iba, a cuántos llegó al
   * servidor de correo y, si falló, por qué. La consola lo enseña.
   */
  protected async notify(
    orgId: string,
    kind: BillingNoticeKind,
    key: string,
    data: Omit<BillingNoticeData, "orgName" | "url" | "orgUrl" | "helpUrl" | "contactEmail">,
    extra: Record<string, unknown> = {},
  ): Promise<boolean> {
    const dedupeKey = `notice:${kind}:${key}`;
    const fresh = await this.event(orgId, "notice", null, { kind, ...extra }, dedupeKey);
    if (!fresh) return false;
    const outcome = (result: { to: number; sent: number; failed: number; error?: string }) =>
      this.prisma.billingEvent
        .updateMany({ where: { orgId, dedupeKey }, data: { details: { kind, ...extra, ...result } as Prisma.InputJsonValue } })
        .catch((e: Error) => this.logger.warn(`Aviso «${kind}» de ${orgId}: no se apuntó cómo salió: ${e.message}`));
    if (!this.mailer?.enabled()) {
      await outcome({ to: 0, sent: 0, failed: 0, error: "Este servidor no tiene correo del sistema." });
      return fresh;
    }
    const [org, admins] = await Promise.all([
      this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true, slug: true } }),
      this.prisma.user.findMany({ where: { orgId, role: "ADMIN", isActive: true }, select: { email: true } }),
    ]);
    if (!org) return fresh;
    const contactEmail = env("NEXT_PUBLIC_CONTACT_EMAIL") ?? env("CONTACT_EMAIL");
    const mail = billingEmail(kind, {
      ...data,
      orgName: org.name,
      url: `${orgWebUrl(org.slug)}/settings?tab=plan`,
      orgUrl: orgWebUrl(org.slug),
      helpUrl: `${webBaseUrl()}/diagnostico`,
      ...(contactEmail ? { contactEmail } : {}),
    });
    let sent = 0;
    const errors: string[] = [];
    for (const a of admins) {
      try {
        await this.mailer.send({ to: a.email, ...mail });
        sent++;
      } catch (e) {
        errors.push((e as Error).message);
        this.logger.warn(`Aviso «${kind}» sin enviar a un administrador de ${orgId}: ${(e as Error).message}`);
      }
    }
    const error = admins.length === 0 ? "La empresa no tiene administradores activos." : errors[0]?.slice(0, 300);
    await outcome({ to: admins.length, sent, failed: errors.length, ...(error ? { error } : {}) });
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
   * La prueba del alta, en tres correos (TRIAL_EMAIL_KINDS): TRIAL_NOTICE_DAYS
   * días antes de que termine, el último día y TRIAL_ENDED_NOTICE_DAYS días
   * después. Cada uno una vez por prueba y solo a las empresas que siguen en
   * Gratis (si ya pagan un plan, la prueba no manda). Hablan del caso de cada
   * una: lo que atendió su agente, el plan que le calza y lo que cambia en
   * Gratis; a quien no llegó a usarla se le ofrece ayuda en vez de un plan.
   * No depende de la pasarela: la prueba existe en la nube aunque el cobro en
   * línea no esté configurado. Devuelve cuántos mandó.
   */
  async sendTrialReminders(now: Date = new Date()): Promise<number> {
    if (tenancyMode !== "multi") return 0;
    const orgs = await runUnscoped("cobros: correos de la prueba", () =>
      this.prisma.organization.findMany({
        where: {
          isActive: true,
          plan: "free",
          trialEndsAt: {
            gte: new Date(now.getTime() - (TRIAL_ENDED_NOTICE_DAYS + TRIAL_ENDED_WINDOW_DAYS) * DAY_MS),
            lte: new Date(now.getTime() + TRIAL_NOTICE_DAYS * DAY_MS),
          },
        },
        select: { id: true, trialEndsAt: true, createdAt: true },
        orderBy: { trialEndsAt: "asc" },
        take: 500,
      }),
    );
    let sent = 0;
    for (const o of orgs) {
      const kind = trialEmailDue(o.trialEndsAt, now);
      if (!kind || !o.trialEndsAt) continue;
      try {
        if (await runInOrg(o.id, () => this.sendTrialEmail({ id: o.id, createdAt: o.createdAt, trialEndsAt: o.trialEndsAt! }, kind, now))) sent++;
      } catch (e) {
        this.logger.error(`Correo de la prueba («${kind}») de ${o.id}: ${(e as Error).message}`);
      }
    }
    return sent;
  }

  /** Un correo de la prueba de una empresa, ya en su contexto. Devuelve si salió ahora. */
  private async sendTrialEmail(org: { id: string; createdAt: Date; trialEndsAt: Date }, kind: TrialEmailKind, now: Date): Promise<boolean> {
    const key = org.trialEndsAt.toISOString();
    // El barrido pasa cada pocos minutos: si ya salió, no se vuelven a contar sus datos.
    const done = await this.prisma.billingEvent.findFirst({ where: { orgId: org.id, dedupeKey: `notice:${kind}:${key}` }, select: { id: true } });
    if (done) return false;
    const [usage, saldo] = await Promise.all([readTrialUsage(this.prisma, org.id, org.createdAt), creditBalance(this.prisma, org.id)]);
    const trial = trialEmailFacts(usage, {
      since: org.createdAt,
      endsAt: org.trialEndsAt,
      now,
      aiIncluded: AiSettingsService.includedEnabled(),
      currency: this.currency(),
      timeZone: env("BILLING_TIME_ZONE") ?? "America/Lima",
    });
    return this.notify(
      org.id,
      kind,
      key,
      {
        planName: PLANS[TRIAL_PLAN].name,
        amount: `${formatCents(planPriceCents(TRIAL_PLAN, "month"), this.currency())} al mes`,
        date: this.day(org.trialEndsAt),
        ...(saldo > 0 ? { credit: formatCents(saldo, this.currency()) } : {}),
        trial,
        canPay: this.enabled(),
      },
      { stage: trial.stage, fit: trial.fit?.key ?? null },
    );
  }

  /**
   * Consola › Pruebas: las pruebas en curso y las que terminaron en los últimos
   * PLATFORM_TRIALS_DAYS días, con lo que usó cada empresa, los correos que
   * salieron (y cómo) y el que le toca ahora. Las cifras son de la lista.
   */
  async operatorTrials(now: Date = new Date(), limit = PLATFORM_TRIALS_LIMIT): Promise<PlatformTrialsDto> {
    const from = new Date(now.getTime() - PLATFORM_TRIALS_DAYS * DAY_MS);
    return runUnscoped("consola de plataforma: pruebas", async () => {
      const found = await this.prisma.organization.findMany({
        where: { trialEndsAt: { gte: from } },
        select: { id: true, name: true, slug: true, plan: true, isActive: true, createdAt: true, trialEndsAt: true },
        orderBy: [{ trialEndsAt: "desc" }, { id: "asc" }],
        take: limit + 1,
      });
      const orgs = found.slice(0, limit);
      const ids = orgs.map((o) => o.id);
      const [events, usage] = await Promise.all([
        ids.length
          ? this.prisma.billingEvent.findMany({
              where: { orgId: { in: ids }, kind: "notice", dedupeKey: { startsWith: "notice:trial_" } },
              select: { orgId: true, dedupeKey: true, details: true, createdAt: true },
              orderBy: { createdAt: "asc" },
            })
          : [],
        ids.length
          ? this.prisma.$queryRaw<Array<{ id: string; channels: bigint; chats: bigint; ai_chats: bigint }>>`
              SELECT o.id,
                (SELECT count(*) FROM whatsapp_connections w WHERE w."orgId" = o.id AND w."isActive")
                  + (SELECT count(*) FROM meta_pages p WHERE p."orgId" = o.id AND p."isActive")
                  + (SELECT count(*) FROM tiktok_accounts t WHERE t."orgId" = o.id AND t."isActive") AS channels,
                (SELECT count(*) FROM conversations c WHERE c."orgId" = o.id) AS chats,
                (SELECT count(DISTINCT m."conversationId") FROM messages m
                  WHERE m."orgId" = o.id AND m.author = 'AI' AND m.direction = 'OUTBOUND') AS ai_chats
              FROM organizations o WHERE o.id = ANY(${ids}::text[])
            `
          : [],
      ]);
      const usageOf = new Map(usage.map((u) => [u.id, u]));
      const eventOf = new Map(events.map((e) => [`${e.orgId}|${e.dedupeKey}`, e]));
      const count = (v: unknown) => (typeof v === "number" ? v : null);
      const rows: PlatformTrialRow[] = orgs.map((o) => {
        const endsAt = o.trialEndsAt!;
        const key = endsAt.toISOString();
        // Solo los de ESTA prueba: si el operador la alargó, los de la fecha anterior no cuentan.
        const emails: PlatformTrialEmail[] = [];
        for (const kind of TRIAL_EMAIL_KINDS) {
          const ev = eventOf.get(`${o.id}|notice:${kind}:${key}`);
          if (!ev) continue;
          const d = (ev.details ?? {}) as Record<string, unknown>;
          emails.push({
            kind,
            at: ev.createdAt.toISOString(),
            to: count(d.to),
            sent: count(d.sent),
            failed: count(d.failed),
            error: typeof d.error === "string" ? d.error : null,
            stage: (TRIAL_EMAIL_STAGES as readonly unknown[]).includes(d.stage) ? (d.stage as TrialEmailStage) : null,
          });
        }
        const paid = planFor(o.plan).key !== "free";
        const state: PlatformTrialRow["state"] = !o.isActive ? "off" : paid ? "paid" : endsAt > now ? "trial" : "free";
        // El que le toca: el primero que aún no salió y cuyo plazo sigue abierto.
        let next: PlatformTrialRow["next"] = null;
        if (state === "trial" || state === "free") {
          const closes: Record<TrialEmailKind, number> = {
            trial_ending: endsAt.getTime() - DAY_MS,
            trial_last_day: endsAt.getTime(),
            trial_ended: endsAt.getTime() + (TRIAL_ENDED_NOTICE_DAYS + TRIAL_ENDED_WINDOW_DAYS) * DAY_MS,
          };
          const kind = TRIAL_EMAIL_KINDS.find((k) => !emails.some((e) => e.kind === k) && now.getTime() <= closes[k]);
          if (kind) next = { kind, at: trialEmailDueAt(kind, endsAt).toISOString() };
        }
        const u = usageOf.get(o.id);
        return {
          org: { id: o.id, name: o.name, slug: o.slug },
          startedAt: o.createdAt.toISOString(),
          endsAt: key,
          state,
          planName: planFor(o.plan).name,
          channels: Number(u?.channels ?? 0),
          chats: Number(u?.chats ?? 0),
          aiChats: Number(u?.ai_chats ?? 0),
          emails,
          next,
        };
      });
      const all = rows.flatMap((r) => r.emails);
      return {
        mailer: !!this.mailer?.enabled(),
        sweep: env("BILLING_SWEEP") !== "off",
        days: PLATFORM_TRIALS_DAYS,
        totals: {
          running: rows.filter((r) => r.state === "trial").length,
          ended: rows.filter((r) => r.state === "free" || r.state === "off").length,
          paid: rows.filter((r) => r.state === "paid").length,
          emailsSent: all.filter((e) => (e.sent ?? 0) > 0).length,
          emailsFailed: all.filter((e) => e.sent === 0 || (e.failed ?? 0) > 0).length,
        },
        rows,
        truncated: found.length > limit,
      };
    });
  }

  /**
   * Consola › Correos: los avisos que el cobro mandó por correo a los
   * administradores de las empresas en los últimos `days` días (la prueba, los
   * pagos, el plan y los referidos), del más nuevo al más viejo: a cuántos iba
   * cada uno, a cuántos salió y, si falló, por qué. Las cifras son del periodo
   * y de la búsqueda, sin los filtros de estado y de familia. De página en
   * página: `nextCursor` es desde dónde sigue.
   */
  async operatorEmails(query: PlatformEmailsQuery, now: Date = new Date()): Promise<PlatformEmailsDto> {
    const cursor = readEmailCursor(query.cursor);
    // Las fechas van como texto y se leen como «sin zona»: así están guardadas (en UTC), tenga la zona que tenga la sesión.
    const from = new Date(now.getTime() - query.days * DAY_MS).toISOString();
    const like = query.q ? `%${query.q.replace(/[\\%_]/g, "\\$&")}%` : null;
    // Los números de la entrega se sacan con CASE: un aviso viejo no los trae, y uno raro no rompe la lista.
    const source = Prisma.sql`
      SELECT e.id, e."createdAt" AS sent_at, e.details, o.id AS org_id, o.name AS org_name, o.slug AS org_slug,
             e.details->>'kind' AS notice,
             CASE WHEN jsonb_typeof(e.details->'sent') = 'number' THEN (e.details->>'sent')::numeric END AS sent_n,
             CASE WHEN jsonb_typeof(e.details->'failed') = 'number' THEN (e.details->>'failed')::numeric END AS failed_n
      FROM billing_events e JOIN organizations o ON o.id = e."orgId"
      WHERE e.kind = 'notice' AND e."createdAt" >= ${from}::timestamp
      ${like ? Prisma.sql`AND (o.name ILIKE ${like} OR o.slug ILIKE ${like})` : Prisma.empty}`;
    const whole = Prisma.sql`sent_n > 0 AND coalesce(failed_n, 0) = 0`;
    const broken = Prisma.sql`sent_n IS NOT NULL AND (sent_n = 0 OR failed_n > 0)`;
    const inGroup = (g: PlatformEmailGroup) => Prisma.sql`notice IN (${Prisma.join([...PLATFORM_EMAIL_GROUPS[g]])})`;
    const where = [Prisma.sql`TRUE`];
    if (query.status === "sent") where.push(whole);
    if (query.status === "failed") where.push(broken);
    if (query.group !== "all") where.push(inGroup(query.group));
    if (cursor) where.push(Prisma.sql`(sent_at, id) < (${cursor.at}::timestamp, ${cursor.id})`);

    return runUnscoped("consola de plataforma: correos", async () => {
      const [[totals], found] = await Promise.all([
        this.prisma.$queryRaw<Array<{ total: number; sent: number; failed: number; unknown: number; trial: number; billing: number; referral: number }>>(Prisma.sql`
          WITH n AS (${source})
          SELECT count(*)::int AS total,
                 count(*) FILTER (WHERE ${whole})::int AS sent,
                 count(*) FILTER (WHERE ${broken})::int AS failed,
                 count(*) FILTER (WHERE sent_n IS NULL)::int AS unknown,
                 count(*) FILTER (WHERE ${inGroup("trial")})::int AS trial,
                 count(*) FILTER (WHERE ${inGroup("billing")})::int AS billing,
                 count(*) FILTER (WHERE ${inGroup("referral")})::int AS referral
          FROM n`),
        this.prisma.$queryRaw<Array<{ id: string; sent_at: Date; details: unknown; org_id: string; org_name: string; org_slug: string }>>(Prisma.sql`
          WITH n AS (${source})
          SELECT id, sent_at, details, org_id, org_name, org_slug FROM n
          WHERE ${Prisma.join(where, " AND ")}
          ORDER BY sent_at DESC, id DESC
          LIMIT ${query.limit + 1}`),
      ]);
      const page = found.slice(0, query.limit);
      const rows: PlatformEmailRow[] = page.map((r) => {
        const d = (r.details && typeof r.details === "object" ? r.details : {}) as Record<string, unknown>;
        return {
          id: r.id,
          at: r.sent_at.toISOString(),
          org: { id: r.org_id, name: r.org_name, slug: r.org_slug },
          kind: typeof d.kind === "string" ? d.kind : "",
          to: numberOrNull(d.to),
          sent: numberOrNull(d.sent),
          failed: numberOrNull(d.failed),
          error: typeof d.error === "string" ? d.error : null,
          stage: (TRIAL_EMAIL_STAGES as readonly unknown[]).includes(d.stage) ? (d.stage as TrialEmailStage) : null,
        };
      });
      const last = page.at(-1);
      return {
        mailer: !!this.mailer?.enabled(),
        sweep: env("BILLING_SWEEP") !== "off",
        days: query.days,
        totals: {
          all: totals?.total ?? 0,
          sent: totals?.sent ?? 0,
          failed: totals?.failed ?? 0,
          unknown: totals?.unknown ?? 0,
          byGroup: { trial: totals?.trial ?? 0, billing: totals?.billing ?? 0, referral: totals?.referral ?? 0 },
        },
        rows,
        nextCursor: found.length > query.limit && last ? `${last.sent_at.toISOString()}~${last.id}` : null,
      };
    });
  }

  private async remindersFor(sub: Prisma.BillingSubscriptionGetPayload<object>, now: Date): Promise<number> {
    const hasCard = !!(await this.customer(sub.orgId))?.cardLast4;
    const plan = (sub.pendingPlan ?? sub.plan) as PlanKey;
    const period = (sub.pendingPeriod ?? sub.period) as BillingPeriodKey;
    // Lo que se va a cobrar de verdad, con el saldo de ahora.
    const next = await this.nextCharge(plan, period);
    const data = {
      planName: PLANS[plan]?.name ?? plan,
      amount: formatCents(next.chargeCents, this.currency()),
      ...(next.creditCents > 0 ? { credit: formatCents(next.creditCents, this.currency()) } : {}),
    };
    // El saldo cubre la renovación entera: se renueva sola (también en la gracia,
    // en la siguiente pasada del barrido). No hay nada que pedir ni que avisar.
    if (next.creditCents > 0 && next.chargeCents === 0 && !sub.cancelAtPeriodEnd) return 0;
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
    const plan = (sub.pendingPlan ?? sub.plan) as PlanKey;
    const period = (sub.pendingPeriod ?? sub.period) as BillingPeriodKey;
    const next = await this.nextCharge(plan, period);
    const covered = next.creditCents > 0 && next.chargeCents === 0;
    const action = renewalAction({ sub, hasCard: !!customer?.cardLast4, now, graceDays: this.graceDays(), covered });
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
    const payment = await this.createPayment(orgId, { kind: "plan", reason: "renewal", plan, period, amountCents: planPriceCents(plan, period) }, "auto", "system");
    if (action.kind === "credit") {
      // El saldo cubre la renovación entera: se renueva sin pasarela. Si entre
      // medias dejó de cubrirla, se suelta y la siguiente pasada decide de nuevo.
      if (payment.method !== "credit") {
        await this.closePending(payment.id, "canceled", "El saldo ya no cubre la renovación");
        return "none";
      }
      await this.payWithCredit(payment);
      return "charged";
    }
    // Un saldo que acaba de llegar y cubre el cobro entero: tampoco se toca la tarjeta.
    if (payment.method === "credit") {
      await this.payWithCredit(payment);
      return "charged";
    }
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
    return (await this.closePending(p.id, "expired", "El pago no se completó")) ? "expired" : "skipped";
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
   * renovación; una subida de menos de un dólar se aplica sin más). Solo lee:
   * lo usan igual la cifra previa (`quote`) y el pago (`decide`).
   */
  private async resolve(orgId: string, input: StartCheckoutInput): Promise<Resolved> {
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
        if (sub.pendingPlan || sub.pendingPeriod) return { change: "clear", message: "Listo: seguirás con tu plan actual." };
        throw new BadRequestException("Ya tienes este plan.");
      case "blocked_past_due":
        throw new BadRequestException("Tienes un pago pendiente: primero paga la renovación de tu plan.");
      case "at_renewal":
        return { change: "at_renewal", message: "El cambio se aplica en tu próxima renovación." };
      case "upgrade_free":
        return { change: "upgrade_free", message: `Listo: ya tienes ${PLANS[input.plan].name}.` };
      case "upgrade":
        return { kind: "plan", reason: "upgrade", plan: input.plan, period: sub.period as BillingPeriodKey, amountCents: change.cents };
    }
  }

  /** Lo que resuelve `resolve`, aplicando ya los cambios que no se cobran. */
  private async decide(orgId: string, input: StartCheckoutInput): Promise<Decision> {
    const r = await this.resolve(orgId, input);
    if (!("change" in r)) return r;
    if (input.kind !== "plan") return { done: "scheduled", message: r.message };
    switch (r.change) {
      case "clear":
        await this.prisma.billingSubscription.update({ where: { orgId }, data: { pendingPlan: null, pendingPeriod: null } });
        await this.event(orgId, "plan_change_cleared", null);
        return { done: "scheduled", message: r.message };
      case "at_renewal": {
        const sub = await this.prisma.billingSubscription.findUnique({ where: { orgId } });
        await this.prisma.billingSubscription.update({
          where: { orgId },
          data: { pendingPlan: input.plan === sub?.plan ? null : input.plan, pendingPeriod: input.period === sub?.period ? null : input.period },
        });
        await this.event(orgId, "plan_change_scheduled", null, { plan: input.plan, period: input.period });
        return { done: "scheduled", message: r.message };
      }
      case "upgrade_free":
        await this.prisma.$transaction([
          this.prisma.billingSubscription.update({ where: { orgId }, data: { plan: input.plan } }),
          this.prisma.organization.update({ where: { id: orgId }, data: { plan: input.plan } }),
        ]);
        await this.event(orgId, "plan_upgraded", null, { plan: input.plan, cents: 0 });
        return { done: "applied", message: r.message };
    }
  }

  /**
   * Crea el pago y, si es de un plan, le aparta el saldo de referidos que
   * quepa: `amountCents` queda en lo que hay que cobrar en la pasarela, y el
   * precio y el saldo usado van aparte. Leer el saldo y apartarlo ocurre con el
   * candado de la empresa: dos pagos a la vez no gastan el mismo saldo. Un pago
   * que el saldo cubre entero nace con el medio «credit».
   *
   * `expectedChargeCents` es lo que la pantalla mostró que se iba a cobrar: si
   * con el saldo de este momento el importe es otro, no se crea nada (409 con
   * el importe de ahora). La comprobación va aquí, con el candado, para que
   * entre mirar el saldo y crear el pago no pueda cambiar.
   */
  protected async createPayment(orgId: string, spec: NewPayment, method: "auto" | "checkout", createdBy: string, expectedChargeCents?: number): Promise<PaymentRow> {
    const gateway = this.requireGateway().name;
    const currency = this.currency();
    return this.prisma.$transaction(async (tx) => {
      let use = { creditCents: 0, chargeCents: spec.amountCents };
      if (spec.kind === "plan") {
        await lockCredit(tx, orgId);
        use = applyCredit({ priceCents: spec.amountCents, balanceCents: await creditBalance(tx, orgId) });
      }
      if (expectedChargeCents !== undefined && expectedChargeCents !== use.chargeCents) {
        throw new ConflictException(
          use.chargeCents === 0
            ? "El importe cambió: tu saldo ya cubre este pago. Revisa la cifra y vuelve a pulsar."
            : `El importe cambió: ahora son ${formatCents(use.chargeCents, currency)}. Revisa la cifra y vuelve a pulsar.`,
        );
      }
      const payment = await tx.billingPayment.create({
        data: {
          orgId,
          gateway,
          kind: spec.kind,
          reason: spec.reason,
          plan: spec.plan ?? null,
          period: spec.period ?? null,
          pack: spec.pack ?? null,
          amountCents: use.chargeCents,
          listCents: spec.amountCents,
          creditCents: use.creditCents,
          currency,
          status: "pending",
          method: use.creditCents > 0 && use.chargeCents === 0 ? "credit" : method,
          createdBy,
        },
      });
      if (use.creditCents > 0) {
        await tx.billingCredit.create({ data: { orgId, kind: "applied", cents: -use.creditCents, paymentId: payment.id, createdBy } });
      }
      return payment;
    });
  }

  /**
   * Un pago pendiente que termina sin pagarse (rechazado, anulado por otro o
   * caducado): cambia de estado una sola vez y, en la misma operación, devuelve
   * el saldo que tenía apartado. Devuelve si lo cambió.
   */
  protected async closePending(paymentId: string, status: "failed" | "canceled" | "expired", reason: string, mediaLabel: string | null = null): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.billingPayment.updateMany({
        where: { id: paymentId, status: "pending" },
        data: { status, failureReason: reason.slice(0, 300), ...(mediaLabel ? { mediaLabel } : {}) },
      });
      if (r.count !== 1) return false;
      const p = await tx.billingPayment.findFirst({ where: { id: paymentId }, select: { orgId: true, creditCents: true } });
      if (p && p.creditCents > 0) {
        await tx.billingCredit.create({ data: { orgId: p.orgId, kind: "returned", cents: p.creditCents, paymentId, createdBy: "system" } });
      }
      return true;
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

  /** `pending` → `failed` una sola vez (y el saldo apartado vuelve). Devuelve si lo cambió. */
  protected markFailed(paymentId: string, reason: string, mediaLabel: string | null = null): Promise<boolean> {
    return this.closePending(paymentId, "failed", reason, mediaLabel);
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
      listCents: p.listCents ?? p.amountCents,
      creditCents: p.creditCents,
      currency: p.currency,
      status: p.status as BillingPaymentDto["status"],
      method: p.method as BillingPaymentDto["method"],
      mediaLabel: p.mediaLabel,
      failureReason: p.failureReason,
      createdAt: p.createdAt.toISOString(),
      paidAt: p.paidAt?.toISOString() ?? null,
    };
  }
}

const numberOrNull = (v: unknown): number | null => (typeof v === "number" ? v : null);

/** Desde dónde sigue Consola › Correos: «instante~id» del último aviso de la página anterior. */
function readEmailCursor(raw: string | undefined): { at: string; id: string } | null {
  if (!raw) return null;
  const cut = raw.indexOf("~");
  const at = raw.slice(0, cut);
  const id = raw.slice(cut + 1);
  if (cut < 0 || Number.isNaN(Date.parse(at)) || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new BadRequestException("cursor: no es de esta lista");
  return { at: new Date(at).toISOString(), id };
}
