import {
  addCalendarMonths,
  packTokens,
  periodMonths,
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
 * - primer pago (o volver tras terminar): el periodo empieza el día del pago.
 * - renovación: el periodo nuevo empieza donde terminó el anterior, también si
 *   se paga en la gracia, con el plan y el periodo que lleva el pago (los
 *   pedidos para la renovación, si los había).
 * - subida de plan: cambia el plan al momento; la fecha de renovación no se toca.
 * - paquete: solo los tokens.
 */
export function paymentEffect(a: { sub: SubState | null; payment: PaymentSpec; paidAt: Date }): PaymentEffect {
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

  const start = payment.reason === "renewal" && live ? sub.periodEnd : paidAt;
  const end = addCalendarMonths(start, periodMonths(period));
  return {
    sub: { ...SETTLED, plan, period, periodStart: start, periodEnd: end, pendingPlan: null, pendingPeriod: null, cancelAtPeriodEnd: false },
    orgPlan: plan,
    orgPaidUntil: end,
    pack: null,
  };
}
