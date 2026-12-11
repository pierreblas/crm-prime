import {
  BILLING_RETRY_DAYS,
  addCalendarMonths,
  packTokens,
  periodMonths,
  planPriceCents,
  upgradeCents,
  type AiPackKey,
  type BillingPeriodKey,
  type BillingSubscriptionStatus,
  type PlanKey,
} from "@crm/shared";

/**
 * Las decisiones del cobro, sin base de datos ni pasarela: qué cambia un pago
 * confirmado, qué toca hacer con una suscripción en cada barrido y cómo se
 * trata un cambio de plan. BillingService solo las guarda.
 */

/** Lo que la lógica necesita de una suscripción (los campos de BillingSubscription). */
export interface SubState {
  plan: string;
  period: string;
  status: BillingSubscriptionStatus | string;
  periodStart: Date;
  periodEnd: Date;
  cancelAtPeriodEnd: boolean;
  pendingPlan: string | null;
  pendingPeriod: string | null;
  graceEndsAt: Date | null;
  nextAttemptAt: Date | null;
  attempts: number;
  lastFailure: string | null;
}

export interface PaymentSpec {
  kind: "plan" | "pack" | string;
  reason: "first" | "renewal" | "upgrade" | "pack" | string;
  plan?: string | null;
  period?: string | null;
  pack?: string | null;
}

export interface PaymentEffect {
  /** Lo que cambia en la suscripción (null: no la toca). */
  sub: (Partial<SubState> & { status: "active" }) | null;
  /** El plan que pasa a tener la empresa y hasta cuándo está pagado (null: no cambia). */
  orgPlan: PlanKey | null;
  orgPaidUntil: Date | null;
  /** Tokens extra que se le suman (null: ninguno). */
  pack: { tokens: number } | null;
}

/** Al confirmarse un pago, la deuda queda saldada: fuera gracia, reintentos y motivo. */
const SETTLED = { status: "active" as const, graceEndsAt: null, nextAttemptAt: null, attempts: 0, lastFailure: null };

/**
 * Qué hace un pago confirmado:
 * - primer pago (o volver tras terminar): el periodo empieza el día del pago;
 *   si la empresa está en la prueba del alta (`trialEndsAt`), empieza al
 *   terminar la prueba: el plan pagado entra ya y los días de prueba no se pierden.
 * - renovación: el periodo nuevo empieza donde terminó el anterior, también si
 *   se paga en la gracia, con el plan y el periodo que lleva el pago (los
 *   pedidos para la renovación, si los había).
 * - subida de plan: cambia el plan al momento; la fecha de renovación no se toca.
 * - paquete: solo los tokens.
 */
export function paymentEffect(a: { sub: SubState | null; payment: PaymentSpec; paidAt: Date; trialEndsAt?: Date | null }): PaymentEffect {
  const { sub, payment, paidAt } = a;
  if (payment.kind === "pack") {
    return { sub: null, orgPlan: null, orgPaidUntil: null, pack: { tokens: packTokens(payment.pack as AiPackKey) } };
  }
  const plan = payment.plan as PlanKey;
  const period = payment.period as BillingPeriodKey;
  const live = sub && sub.status !== "ended";

  if (payment.reason === "upgrade" && live) {
    return { sub: { ...SETTLED, plan }, orgPlan: plan, orgPaidUntil: sub.periodEnd, pack: null };
  }

  const trialLeft = a.trialEndsAt && a.trialEndsAt > paidAt ? a.trialEndsAt : null;
  const start = payment.reason === "renewal" && live ? sub.periodEnd : (trialLeft ?? paidAt);
  const end = addCalendarMonths(start, periodMonths(period));
  return {
    sub: { ...SETTLED, plan, period, periodStart: start, periodEnd: end, pendingPlan: null, pendingPeriod: null, cancelAtPeriodEnd: false },
    orgPlan: plan,
    orgPaidUntil: end,
    pack: null,
  };
}

// ── Renovaciones ────────────────────────────────────────────

const DAY_MS = 86_400_000;
const addDays = (d: Date, days: number) => new Date(d.getTime() + days * DAY_MS);

export type RenewalAction =
  | { kind: "none" }
  | { kind: "charge"; attempt: number }
  | { kind: "credit" }
  | { kind: "await_link" }
  | { kind: "end"; reason: "canceled" | "unpaid" };

/**
 * Qué toca hacer con una suscripción en un barrido:
 * - vencida y activa: si se canceló la renovación, terminar (sin gracia y sin
 *   gastar saldo); si el saldo de referidos cubre la renovación entera
 *   (`covered`), renovar con saldo, con o sin tarjeta; si no, cobrar la tarjeta
 *   (intento 1) o, sin tarjeta, quedar a la espera del pago.
 * - pendiente de pago: en cuanto el saldo cubre lo que debe, renovar con saldo
 *   (también si la gracia acaba de terminar); si no, reintentar con tarjeta
 *   cuando toca y, al acabar la gracia, terminar (pasa a Gratis).
 */
export function renewalAction(a: { sub: SubState; hasCard: boolean; now: Date; graceDays: number; covered: boolean }): RenewalAction {
  const { sub, hasCard, now } = a;
  if (sub.status === "active") {
    if (sub.periodEnd > now) return { kind: "none" };
    if (sub.cancelAtPeriodEnd) return { kind: "end", reason: "canceled" };
    if (a.covered) return { kind: "credit" };
    return hasCard ? { kind: "charge", attempt: 1 } : { kind: "await_link" };
  }
  if (sub.status === "past_due") {
    if (a.covered) return { kind: "credit" };
    if (sub.graceEndsAt && sub.graceEndsAt <= now) return { kind: "end", reason: "unpaid" };
    if (hasCard && sub.nextAttemptAt && sub.nextAttemptAt <= now) return { kind: "charge", attempt: sub.attempts + 1 };
  }
  return { kind: "none" };
}

/**
 * Cómo queda una suscripción vencida sin cobrar: conserva el plan hasta el fin
 * de la gracia y, si se cobra a tarjeta, el próximo intento es el siguiente día
 * de BILLING_RETRY_DAYS (3 y 6); pasados esos, no hay más.
 */
export function pastDueFields(a: { periodEnd: Date; attempt: number; graceDays: number; auto: boolean; reason: string | null }) {
  const retries = BILLING_RETRY_DAYS.filter((day) => day < a.graceDays);
  const next = a.auto ? retries[a.attempt - 1] : undefined;
  return {
    status: "past_due" as const,
    graceEndsAt: addDays(a.periodEnd, a.graceDays),
    nextAttemptAt: next === undefined ? null : addDays(a.periodEnd, next),
    attempts: a.attempt,
    lastFailure: a.reason,
  };
}

// ── Cambios de plan ─────────────────────────────────────────

export type PlanChange =
  | { kind: "upgrade"; cents: number }
  | { kind: "upgrade_free" }
  | { kind: "at_renewal" }
  | { kind: "blocked_past_due" }
  | { kind: "same" };

/**
 * Pedir otro plan con una suscripción en marcha:
 * - con un pago pendiente, nada: primero se paga.
 * - subir de plan en el mismo periodo: se cobra la diferencia por lo que queda
 *   (o nada si no llega a un dólar) y cambia al momento.
 * - bajar de plan o cambiar de periodo: en la próxima renovación.
 */
export function planChange(a: { sub: SubState; to: PlanKey; period: BillingPeriodKey; now: Date }): PlanChange {
  const { sub, to, period, now } = a;
  if (sub.status === "past_due") return { kind: "blocked_past_due" };
  if (sub.plan === to && sub.period === period) return { kind: "same" };
  const samePeriod = sub.period === period;
  if (samePeriod && planPriceCents(to, period) > planPriceCents(sub.plan as PlanKey, period)) {
    const cents = upgradeCents({ from: sub.plan as PlanKey, to, period, periodStart: sub.periodStart, periodEnd: sub.periodEnd, now });
    return cents ? { kind: "upgrade", cents } : { kind: "upgrade_free" };
  }
  return { kind: "at_renewal" };
}
