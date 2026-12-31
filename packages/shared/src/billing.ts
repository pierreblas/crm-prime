import { z } from "zod";
import { AI_PACKS, type AiPackKey } from "./ai-usage.js";
import { BILLING_PERIODS, PLANS, periodPrice, type BillingPeriodKey, type PlanKey, type TrialEmailKind } from "./plans.js";

/**
 * Cobro de los planes y de los tokens extra.
 *
 * Driony lleva la suscripción (qué plan, hasta cuándo, cuándo toca cobrar) y la
 * pasarela de pagos (hoy Flow) solo guarda la tarjeta y mueve el dinero. Aquí
 * están las reglas que no dependen de ninguna pasarela: meses de calendario,
 * precios en centavos, la diferencia al subir de plan y los plazos de la
 * gracia. Los precios no se copian: salen de PLANS, BILLING_PERIODS y AI_PACKS.
 *
 * Todo importe va en centavos (enteros): nada de decimales flotantes con dinero.
 */

/** Días que una empresa conserva su plan tras vencer sin pagar; después pasa a Gratis. */
export const BILLING_GRACE_DAYS = 7;
/** Días de la gracia en que se vuelve a intentar el cobro de la tarjeta guardada. */
export const BILLING_RETRY_DAYS = [3, 6] as const;
/** Sin tarjeta: avisos de que toca pagar, en días antes del vencimiento (0 = el mismo día). */
export const BILLING_LINK_REMINDER_DAYS = [7, 3, 0] as const;
/** Con tarjeta y periodo largo (6 meses o un año): aviso del cobro que viene, días antes. */
export const BILLING_CARD_NOTICE_DAYS = 7;
/** Sin tarjeta: días antes del vencimiento en que el aviso sale en todas las pantallas del administrador. */
export const BILLING_DUE_BANNER_DAYS = 3;
/** Una subida de plan por menos de esto no se cobra: se aplica sin más. */
export const BILLING_MIN_CHARGE_CENTS = 100;

/**
 * Sin tarjeta, cómo está la renovación de un plan activo: «open» en la última
 * semana (desde el primer aviso por correo ya se puede pagar), «soon» en los
 * últimos BILLING_DUE_BANNER_DAYS días o ya vencido sin barrer (aviso en todas
 * las pantallas) y «none» si no toca (con tarjeta se cobra sola, cancelada no
 * se renueva, y un plan pendiente de pago tiene su propio aviso).
 */
export function renewalWindow(a: {
  status: BillingSubscriptionStatus;
  periodEnd: Date;
  cancelAtPeriodEnd: boolean;
  hasCard: boolean;
  now: Date;
}): "none" | "open" | "soon" {
  if (a.status !== "active" || a.cancelAtPeriodEnd || a.hasCard) return "none";
  const left = a.periodEnd.getTime() - a.now.getTime();
  if (left <= BILLING_DUE_BANNER_DAYS * 86_400_000) return "soon";
  if (left <= Math.max(...BILLING_LINK_REMINDER_DAYS) * 86_400_000) return "open";
  return "none";
}

export const PAID_PLAN_KEYS = ["starter", "pro", "business"] as const;
export type PaidPlanKey = (typeof PAID_PLAN_KEYS)[number];
export const BILLING_PERIOD_KEYS = BILLING_PERIODS.map((p) => p.key) as [BillingPeriodKey, ...BillingPeriodKey[]];
export const AI_PACK_KEYS = AI_PACKS.map((p) => p.key) as [AiPackKey, ...AiPackKey[]];

/**
 * Suma meses de calendario en UTC, conservando la hora. Si el día no existe en
 * el mes de llegada se queda en el último (31 ene + 1 mes = 28 o 29 feb), y el
 * siguiente periodo cuenta desde esa fecha.
 */
export function addCalendarMonths(d: Date, months: number): Date {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const out = new Date(d.getTime());
  out.setUTCFullYear(y, m, Math.min(d.getUTCDate(), lastDay));
  return out;
}

export function periodMonths(period: BillingPeriodKey): number {
  return BILLING_PERIODS.find((p) => p.key === period)!.months;
}

/** Lo que se cobra por un plan en un periodo, en centavos (0 si el plan no se paga). */
export function planPriceCents(plan: PlanKey, period: BillingPeriodKey): number {
  const price = periodPrice(PLANS[plan], period);
  return price ? price.total * 100 : 0;
}

export function packPriceCents(pack: AiPackKey): number {
  return AI_PACKS.find((p) => p.key === pack)!.priceUsd * 100;
}

export function packTokens(pack: AiPackKey): number {
  return AI_PACKS.find((p) => p.key === pack)!.tokens;
}

/**
 * Subir de plan a mitad de periodo: la diferencia entre los dos precios del
 * mismo periodo, por la parte del periodo que queda. La fecha de renovación no
 * cambia. Bajar, repetir, venir de Gratis (eso es un primer pago) o un importe
 * de menos de un dólar dan 0.
 */
export function upgradeCents(a: {
  from: PlanKey;
  to: PlanKey;
  period: BillingPeriodKey;
  periodStart: Date;
  periodEnd: Date;
  now: Date;
}): number {
  const from = planPriceCents(a.from, a.period);
  const to = planPriceCents(a.to, a.period);
  if (!from || to <= from) return 0;
  const total = a.periodEnd.getTime() - a.periodStart.getTime();
  const left = a.periodEnd.getTime() - a.now.getTime();
  if (total <= 0 || left <= 0) return 0;
  const cents = Math.round(((to - from) * Math.min(left, total)) / total);
  return cents < BILLING_MIN_CHARGE_CENTS ? 0 : cents;
}

/** Un motivo (de la pasarela o nuestro) como frase: mayúscula al empezar y punto al final. */
export function asSentence(s: string): string {
  const t = s.trim();
  if (!t) return "";
  const first = `${t[0]!.toUpperCase()}${t.slice(1)}`;
  return /[.!?…]$/.test(first) ? first : `${first}.`;
}

/** «USD 49», «USD 15,50», «USD 1.430»: como se escriben los precios en la web. */
export function formatCents(cents: number, currency: string): string {
  const whole = Math.trunc(cents / 100);
  const rest = Math.abs(cents % 100);
  const int = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${currency} ${int}${rest ? `,${String(rest).padStart(2, "0")}` : ""}`;
}

// ── Lo que pide la pantalla ─────────────────────────────────

/** «card»: guarda la tarjeta y se renueva sola. «link»: paga en la página de la pasarela cada vez. */
export const billingMethodSchema = z.enum(["card", "link"]);
export type BillingMethod = z.infer<typeof billingMethodSchema>;

/**
 * Lo que la pantalla mostró que se iba a cobrar, en centavos (0: lo cubre el
 * saldo). Si al pedir el pago el importe ya es otro, no se cobra nada y se
 * avisa: nadie paga una cifra distinta de la que vio.
 */
const expectedChargeCents = z.number().int().min(0).optional();

export const startCheckoutSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("plan"), plan: z.enum(PAID_PLAN_KEYS), period: z.enum(BILLING_PERIOD_KEYS), method: billingMethodSchema, expectedChargeCents }),
  z.object({ kind: z.literal("pack"), pack: z.enum(AI_PACK_KEYS), method: billingMethodSchema, expectedChargeCents }),
]);
export type StartCheckoutInput = z.infer<typeof startCheckoutSchema>;

export const BILLING_PAYMENT_STATUSES = ["pending", "paid", "failed", "canceled", "expired"] as const;
export type BillingPaymentStatus = (typeof BILLING_PAYMENT_STATUSES)[number];
export const BILLING_PAYMENT_REASONS = ["first", "renewal", "upgrade", "pack"] as const;
export type BillingPaymentReason = (typeof BILLING_PAYMENT_REASONS)[number];
export const BILLING_SUBSCRIPTION_STATUSES = ["active", "past_due", "ended"] as const;
export type BillingSubscriptionStatus = (typeof BILLING_SUBSCRIPTION_STATUSES)[number];

export const billingPaymentSchema = z.object({
  id: z.string(),
  kind: z.enum(["plan", "pack"]),
  reason: z.enum(BILLING_PAYMENT_REASONS),
  /** «Plan Pro, 1 mes», «Tokens extra, 20 M». */
  description: z.string(),
  /** Lo que se cobra en la pasarela, ya restado el saldo. */
  amountCents: z.number(),
  /** El precio antes del saldo. */
  listCents: z.number(),
  /** Saldo de referidos usado en este pago. */
  creditCents: z.number(),
  currency: z.string(),
  status: z.enum(BILLING_PAYMENT_STATUSES),
  /** «auto»: cobro a la tarjeta guardada. «checkout»: pagado en la página de la pasarela. «credit»: cubierto entero con saldo. */
  method: z.enum(["auto", "checkout", "credit"]),
  /** Con qué se pagó, como lo dice la pasarela («Visa», «Yape»). */
  mediaLabel: z.string().nullable(),
  failureReason: z.string().nullable(),
  createdAt: z.string(),
  paidAt: z.string().nullable(),
});
export type BillingPaymentDto = z.infer<typeof billingPaymentSchema>;

export const billingStateSchema = z.object({
  /** Hay pasarela configurada en el servidor y la empresa puede pagar desde Ajustes. */
  enabled: z.boolean(),
  currency: z.string(),
  /** Saldo de referidos de la empresa. */
  creditCents: z.number(),
  subscription: z
    .object({
      plan: z.string(),
      period: z.enum(BILLING_PERIOD_KEYS),
      status: z.enum(BILLING_SUBSCRIPTION_STATUSES),
      periodEnd: z.string(),
      cancelAtPeriodEnd: z.boolean(),
      pendingPlan: z.string().nullable(),
      pendingPeriod: z.enum(BILLING_PERIOD_KEYS).nullable(),
      /** Hasta cuándo conserva el plan sin pagar (solo en «past_due»). */
      graceEndsAt: z.string().nullable(),
      /** Cuándo se vuelve a intentar el cobro de la tarjeta (solo en «past_due», y si quedan intentos). */
      nextAttemptAt: z.string().nullable(),
      /** El motivo del último cobro fallido, como lo dio la pasarela. */
      lastFailure: z.string().nullable(),
      /** Lo que se cobrará en la próxima renovación con el saldo de ahora (0: la cubre el saldo). */
      nextChargeCents: z.number(),
    })
    .nullable(),
  card: z.object({ brand: z.string(), last4: z.string() }).nullable(),
  payments: z.array(billingPaymentSchema),
});
export type BillingStateDto = z.infer<typeof billingStateSchema>;

/** Un pago en la lista general de la consola: el de la empresa, con ella. */
export interface PlatformPaymentDto extends BillingPaymentDto {
  org: { id: string; name: string };
}

/** Cuántos pagos devuelve como mucho la lista general de la consola. */
export const PLATFORM_PAYMENTS_LIMIT = 1000;

/**
 * Consola › Pagos: los pagos de todas las empresas en un periodo. Un pago cuenta
 * en el día en que se confirmó; si no se confirmó, en el que se pidió.
 */
export interface PlatformPaymentsDto {
  /** Hay pasarela configurada en el servidor. */
  available: boolean;
  currency: string;
  from: string;
  to: string;
  /** De todo el periodo, aunque la lista se corte en el tope. */
  totals: {
    /** Lo que entró por la pasarela: los pagos confirmados, ya restado el saldo. */
    paidCents: number;
    paidCount: number;
    /** Saldo de referidos usado en los pagos confirmados. */
    creditCents: number;
    failedCount: number;
    pendingCount: number;
  };
  /** Del más reciente al más antiguo. */
  rows: PlatformPaymentDto[];
  /** El periodo tiene más pagos de los que se devuelven. */
  truncated: boolean;
}

/** Qué versión del correo de la prueba salió, según lo que la empresa llegó a usar. */
export const TRIAL_EMAIL_STAGES = ["used", "no_chats", "no_channel"] as const;
export type TrialEmailStage = (typeof TRIAL_EMAIL_STAGES)[number];

/** Un correo de la prueba, tal como quedó en la bitácora del cobro. */
export interface PlatformTrialEmail {
  kind: TrialEmailKind;
  /** Cuándo se registró y se intentó mandar. */
  at: string;
  /** A cuántos administradores iba; null = aviso anterior a que se apuntara la entrega. */
  to: number | null;
  sent: number | null;
  failed: number | null;
  /** Por qué no salió: sin correo del sistema, sin administradores o el error del servidor de correo. */
  error: string | null;
  stage: TrialEmailStage | null;
}

/** Una prueba en Consola › Pruebas: cómo le fue y qué correos salieron. */
export interface PlatformTrialRow {
  org: { id: string; name: string; slug: string };
  startedAt: string;
  endsAt: string;
  /** trial: corriendo · paid: ya tiene un plan de pago · free: terminó y sigue en Gratis · off: suspendida. */
  state: "trial" | "paid" | "free" | "off";
  /** El plan guardado: «Gratis», «Inicial»… */
  planName: string;
  /** Canales conectados (números de WhatsApp, páginas de Meta y cuentas de TikTok). */
  channels: number;
  /** Chats que entraron desde el alta y cuántos atendió el agente de IA. */
  chats: number;
  aiChats: number;
  emails: PlatformTrialEmail[];
  /** El siguiente correo que le toca y desde cuándo; null si ya no le toca ninguno. */
  next: { kind: TrialEmailKind; at: string } | null;
}

/** Cuántas pruebas devuelve como mucho Consola › Pruebas. */
export const PLATFORM_TRIALS_LIMIT = 300;
/** Hasta cuántos días atrás se enseñan las pruebas terminadas. */
export const PLATFORM_TRIALS_DAYS = 30;

/** Consola › Pruebas: las pruebas en curso y las que terminaron hace poco, con sus correos. */
export interface PlatformTrialsDto {
  /** Hay correo del sistema en el servidor: sin él, los avisos solo quedan apuntados. */
  mailer: boolean;
  /** El barrido que los manda está encendido (BILLING_SWEEP). */
  sweep: boolean;
  days: number;
  totals: {
    running: number;
    /** Terminaron en el periodo, y cuántas de ellas tienen hoy un plan de pago. */
    ended: number;
    paid: number;
    emailsSent: number;
    emailsFailed: number;
  };
  /** De la que termina más tarde a la que terminó antes. */
  rows: PlatformTrialRow[];
  truncated: boolean;
}

// ── Consola › Correos ───────────────────────────────────────

/**
 * Los avisos por correo que el cobro manda a los administradores de cada
 * empresa, por familia: así se filtra Consola › Correos. Un aviso nuevo tiene
 * que entrar en una (lo comprueba una prueba de la API).
 */
export const PLATFORM_EMAIL_GROUPS = {
  trial: ["trial_ending", "trial_last_day", "trial_ended"],
  billing: ["paid", "renews_soon", "pay_due", "charge_failed", "grace_last_day", "downgraded", "canceled"],
  referral: ["referral_first_paid"],
} as const;
export type PlatformEmailGroup = keyof typeof PLATFORM_EMAIL_GROUPS;
export const PLATFORM_EMAIL_GROUP_KEYS = Object.keys(PLATFORM_EMAIL_GROUPS) as PlatformEmailGroup[];

/** A qué familia pertenece un aviso, o null si no se conoce. */
export function platformEmailGroupOf(kind: string): PlatformEmailGroup | null {
  return PLATFORM_EMAIL_GROUP_KEYS.find((g) => (PLATFORM_EMAIL_GROUPS[g] as readonly string[]).includes(kind)) ?? null;
}

/** Un aviso por correo, tal como quedó en la bitácora del cobro. */
export interface PlatformEmailRow {
  id: string;
  /** Cuándo se registró y se intentó mandar. */
  at: string;
  org: { id: string; name: string; slug: string };
  /** Qué aviso era: «trial_ending», «paid»… */
  kind: string;
  /** A cuántos administradores iba; null = aviso anterior a que se apuntara la entrega. */
  to: number | null;
  sent: number | null;
  failed: number | null;
  /** Por qué no salió: sin correo del sistema, sin administradores o el error del servidor de correo. */
  error: string | null;
  /** La versión del correo, si es uno de la prueba. */
  stage: TrialEmailStage | null;
}

/** sent: salió a todos · partial: salió a algunos · failed: no salió · unknown: anterior a que se apuntara la entrega. */
export type PlatformEmailStatus = "sent" | "partial" | "failed" | "unknown";
export function platformEmailStatus(e: Pick<PlatformEmailRow, "sent" | "failed">): PlatformEmailStatus {
  if (e.sent === null) return "unknown";
  if (e.sent === 0) return "failed";
  return (e.failed ?? 0) > 0 ? "partial" : "sent";
}

/** Los periodos que ofrece Consola › Correos, en días hacia atrás. */
export const PLATFORM_EMAILS_DAYS = [7, 30, 90] as const;
/** Cuántos avisos trae cada página. */
export const PLATFORM_EMAILS_PAGE = 50;
/** «failed» incluye los que salieron a medias: todo lo que pide mirarlo. */
export const PLATFORM_EMAIL_STATUS_FILTERS = ["all", "sent", "failed"] as const;
export type PlatformEmailStatusFilter = (typeof PLATFORM_EMAIL_STATUS_FILTERS)[number];

export const platformEmailsQuerySchema = z.object({
  days: z.coerce
    .number()
    .refine((d) => (PLATFORM_EMAILS_DAYS as readonly number[]).includes(d), { message: "El periodo no es uno de los que hay" })
    .default(30),
  status: z.enum(PLATFORM_EMAIL_STATUS_FILTERS).default("all"),
  group: z.enum(["all", "trial", "billing", "referral"]).default("all"),
  /** Nombre o subdominio de la empresa. */
  q: z.string().trim().max(80).optional(),
  /** Desde dónde sigue la lista: el `nextCursor` de la página anterior. */
  cursor: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(PLATFORM_EMAILS_PAGE),
});
export type PlatformEmailsQuery = z.infer<typeof platformEmailsQuerySchema>;

/** Consola › Correos: los avisos por correo del periodo, del más nuevo al más viejo. */
export interface PlatformEmailsDto {
  /** Hay correo del sistema en el servidor: sin él, los avisos solo quedan apuntados. */
  mailer: boolean;
  /** El barrido que manda los de la prueba y los del cobro está encendido (BILLING_SWEEP). */
  sweep: boolean;
  days: number;
  /** Del periodo y de la búsqueda, sin los filtros de estado y de familia. */
  totals: {
    all: number;
    /** Salieron a todos sus destinatarios. */
    sent: number;
    /** No salieron, o salieron solo a algunos. */
    failed: number;
    /** Anteriores a que se apuntara la entrega: consta que se registraron, no a cuántos llegaron. */
    unknown: number;
    byGroup: Record<PlatformEmailGroup, number>;
  };
  rows: PlatformEmailRow[];
  /** Para pedir la página siguiente; null si no hay más. */
  nextCursor: string | null;
}

/** El periodo de Consola › Pagos: las dos fechas o ninguna (el mes en curso). */
export const platformPaymentsQuerySchema = z
  .object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() })
  .refine((q) => (q.from === undefined) === (q.to === undefined), { message: "El periodo necesita las dos fechas" })
  .refine((q) => !q.from || !q.to || q.from < q.to, { message: "El periodo termina antes de empezar" });
export type PlatformPaymentsQuery = z.infer<typeof platformPaymentsQuerySchema>;

export type CheckoutResultDto =
  | { status: "redirect"; url: string; paymentId: string }
  | { status: "paid" | "failed" | "pending" | "scheduled"; paymentId: string | null; message?: string };
