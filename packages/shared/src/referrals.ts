import { z } from "zod";
import { BILLING_MIN_CHARGE_CENTS, periodMonths } from "./billing.js";
import type { BillingPeriodKey } from "./plans.js";

/**
 * Referidos y saldo.
 *
 * Cada empresa tiene un enlace propio. Quien crea su cuenta con él recibe saldo
 * de bienvenida, y quien recomendó gana saldo por cada mes de plan que su
 * referido paga. El saldo no es dinero: se descuenta solo de los pagos de plan
 * de la empresa y nunca deja un importe en negativo.
 *
 * Aquí viven las reglas que no dependen de la base ni de la pasarela, y los
 * importes de fábrica: los que valen los decide el operador en la consola
 * (`ReferralSettings`). Todo importe va en centavos enteros.
 */

/** De fábrica: saldo que recibe la empresa que llega con un enlace, una sola vez. */
export const REFERRAL_WELCOME_CENTS = 500;
/** De fábrica: saldo que gana quien recomendó por cada mes de plan que su referido paga. */
export const REFERRAL_REWARD_CENTS_PER_MONTH = 500;
/** Entre qué importes puede mover el operador la bienvenida y el premio: de USD 1 a USD 50. */
export const REFERRAL_AMOUNT_MIN_CENTS = 100;
export const REFERRAL_AMOUNT_MAX_CENTS = 5000;
/** Días que la web recuerda el enlace con el que llegó alguien. */
export const REFERRAL_COOKIE_DAYS = 30;
/** El parámetro del enlace: `https://driony.com/?ref=K7M2QXA`. */
export const REFERRAL_PARAM = "ref";

/**
 * Letras y números del código que Driony da al azar, sin los que se confunden
 * al dictarlo (0 y O, 1, I y L). El que elige la empresa puede llevar cualquiera.
 */
export const REFERRAL_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const REFERRAL_CODE_LENGTH = 7;
/**
 * Un código elegido por la empresa («PIERRE», «LOLA10»): de 4 a 20 letras o
 * números. Sirve para decirlo en un video: quien lo oye lo escribe al crear su
 * cuenta. Los que da Driony (7, al azar) caben en la misma forma.
 */
export const REFERRAL_CODE_MIN = 4;
export const REFERRAL_CODE_MAX = 20;
const CODE_SHAPE = new RegExp(`^[A-Z0-9]{${REFERRAL_CODE_MIN},${REFERRAL_CODE_MAX}}$`);
/**
 * Cuántos códigos puede tener una empresa en total: el que se le dio y los que
 * eligió. Los anteriores siguen valiendo siempre (un video viejo no deja de
 * contar), así que sin tope una sola empresa podría quedarse con muchos nombres.
 */
export const REFERRAL_CODES_MAX = 5;

/**
 * Lo que alguien escribe o dicta, llevado a la forma de un código: en
 * mayúsculas y sin tildes, espacios, guiones ni puntos. «josé-10» → «JOSE10».
 */
export function cleanReferralCode(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\s\-_.·]/g, "")
    .toUpperCase();
}

/**
 * El código tal como se guarda, o null si lo que llegó no tiene forma de
 * código. Llega de una dirección o de un campo que cualquiera puede escribir:
 * nunca lanza.
 */
export function normalizeReferralCode(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 64) return null;
  const code = cleanReferralCode(raw);
  return CODE_SHAPE.test(code) ? code : null;
}

/**
 * Códigos que nadie puede elegir: parecerían oficiales de Driony o de las
 * redes, o son de relleno. Los que empiezan por DRIONY, tampoco.
 */
const RESERVED_REFERRAL_CODES = new Set([
  "ADMIN",
  "ADMINISTRADOR",
  "SOPORTE",
  "SUPPORT",
  "AYUDA",
  "HELP",
  "OFICIAL",
  "OFFICIAL",
  "META",
  "WHATSAPP",
  "FACEBOOK",
  "INSTAGRAM",
  "TIKTOK",
  "MESSENGER",
  "GRATIS",
  "FREE",
  "PRUEBA",
  "TEST",
  "NULL",
  "UNDEFINED",
  "CODIGO",
  "CODE",
]);

/**
 * Por qué no vale lo que la empresa quiere como código, en una frase para
 * enseñársela, o null si vale. Recibe lo que escribió, tal cual. Que esté
 * libre lo decide la base: esto solo mira la forma.
 *
 * `reserved: false` es para el operador de Driony, que sí puede dar uno de los
 * reservados (uno «oficial» para una campaña propia): la forma se le exige igual.
 */
export function referralCodeProblem(raw: string, opts: { reserved?: boolean } = {}): string | null {
  const code = cleanReferralCode(raw);
  if (!code) return "Escribe el código que quieres usar.";
  if (!/^[A-Z0-9]+$/.test(code)) return "Solo letras y números, sin símbolos.";
  if (code.length < REFERRAL_CODE_MIN) return `Es muy corto: usa al menos ${REFERRAL_CODE_MIN} letras o números.`;
  if (code.length > REFERRAL_CODE_MAX) return `Es muy largo: como mucho ${REFERRAL_CODE_MAX} letras o números.`;
  if (opts.reserved !== false && isReservedReferralCode(code)) return "Ese código está reservado. Elige otro.";
  return null;
}

/** ¿Es de los que una empresa no puede elegir por su cuenta? Recibe el código ya en su forma. */
export function isReservedReferralCode(code: string): boolean {
  return RESERVED_REFERRAL_CODES.has(code) || code.startsWith("DRIONY");
}

/** Lo que manda la empresa para elegir su código. La forma la decide `referralCodeProblem`. */
export const setReferralCodeSchema = z.object({ code: z.string().max(64) });
export type SetReferralCodeInput = z.infer<typeof setReferralCodeSchema>;

/** Si un código se puede elegir, y si no, por qué. */
export interface ReferralCodeCheckDto {
  /** El código ya en su forma («JOSE10»). */
  code: string;
  available: boolean;
  /** Por qué no, en una frase; null si se puede. */
  problem: string | null;
}

export function newReferralCode(random: () => number = Math.random): string {
  let code = "";
  for (let i = 0; i < REFERRAL_CODE_LENGTH; i++) {
    code += REFERRAL_CODE_ALPHABET[Math.floor(random() * REFERRAL_CODE_ALPHABET.length) % REFERRAL_CODE_ALPHABET.length];
  }
  return code;
}

const referralAmount = z
  .number()
  .int("El importe va en centavos enteros")
  .min(REFERRAL_AMOUNT_MIN_CENTS, `El importe no puede ser menor de ${REFERRAL_AMOUNT_MIN_CENTS / 100}`)
  .max(REFERRAL_AMOUNT_MAX_CENTS, `El importe no puede pasar de ${REFERRAL_AMOUNT_MAX_CENTS / 100}`);

/**
 * Los ajustes del programa, que el operador cambia en la consola: si está
 * encendido (entran referidos nuevos por enlace) y los dos importes. Apagarlo
 * no toca el saldo ya dado ni a los referidos que ya existen, que siguen dando
 * premio a quien los recomendó. Un cambio de importe vale desde ese momento.
 */
export const referralSettingsSchema = z.object({
  enabled: z.boolean(),
  /** Saldo de bienvenida de quien crea su cuenta con un enlace. */
  welcomeCents: referralAmount,
  /** Saldo que gana quien recomendó por cada mes de plan que su referido paga. */
  rewardCentsPerMonth: referralAmount,
});
export type ReferralSettings = z.infer<typeof referralSettingsSchema>;

/** Sin ajustes guardados: apagado y con los importes de fábrica. */
export const DEFAULT_REFERRAL_SETTINGS: ReferralSettings = {
  enabled: false,
  welcomeCents: REFERRAL_WELCOME_CENTS,
  rewardCentsPerMonth: REFERRAL_REWARD_CENTS_PER_MONTH,
};

/** Los ajustes guardados o, si no hay o ya no validan, los de fábrica. Nunca lanza. */
export function parseReferralSettings(raw: unknown): ReferralSettings {
  const r = referralSettingsSchema.safeParse(raw);
  return r.success ? r.data : DEFAULT_REFERRAL_SETTINGS;
}

/**
 * El premio por un pago de plan confirmado: el importe por mes de los ajustes
 * por cada mes que cubre, sin mirar su descuento por periodo.
 */
export function referralRewardCents(period: BillingPeriodKey, perMonthCents: number): number {
  return perMonthCents * periodMonths(period);
}

/**
 * Cuánto saldo se usa en un pago y cuánto queda por cobrar. Se usa todo el
 * saldo que quepa; si lo que queda es menos de un dólar no se cobra (la misma
 * regla que la subida de plan). Sin saldo, el pago es el de siempre.
 */
export function applyCredit(a: { priceCents: number; balanceCents: number }): { creditCents: number; chargeCents: number } {
  const creditCents = Math.max(0, Math.min(a.balanceCents, a.priceCents));
  if (!creditCents) return { creditCents: 0, chargeCents: a.priceCents };
  const rest = a.priceCents - creditCents;
  return { creditCents, chargeCents: rest < BILLING_MIN_CHARGE_CENTS ? 0 : rest };
}

/**
 * Los movimientos del saldo: bienvenida (llegó recomendada), premio (un
 * referido pagó), usado en un pago, devuelto porque ese pago no se completó y
 * ajuste del operador.
 */
export const BILLING_CREDIT_KINDS = ["welcome", "reward", "applied", "returned", "adjust"] as const;
export type BillingCreditKind = (typeof BILLING_CREDIT_KINDS)[number];

export const REFERRAL_STATUSES = ["trial", "paying", "stopped", "free"] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];

/**
 * Cómo va una empresa referida: «paying» mientras tiene una suscripción en
 * marcha (también en la gracia), «trial» en la prueba del alta, «stopped» si
 * pagó alguna vez y ya no, y «free» si nunca pagó en línea.
 */
export function referralStatus(a: { subStatus: string | null; inTrial: boolean; firstPaidAt: Date | null }): ReferralStatus {
  if (a.subStatus === "active" || a.subStatus === "past_due") return "paying";
  if (a.inTrial) return "trial";
  return a.firstPaidAt ? "stopped" : "free";
}

// ── Invitar por correo ──────────────────────────────────────

/**
 * «Invitar»: la empresa escribe los correos de sus conocidos y Driony les manda
 * su enlace. El correo sale del servidor de Driony, así que va con topes: da
 * para invitar a conocidos, no para una campaña. A una misma dirección una
 * empresa la invita una sola vez.
 */
export const REFERRAL_INVITE_MAX_PER_SEND = 10;
/** Invitaciones por empresa cada 24 horas. */
export const REFERRAL_INVITE_MAX_PER_DAY = 20;

/** Un correo, con la misma vara en la ventana y en la API: lo que una da por bueno, la otra no lo rechaza. */
const inviteEmail = z.string().max(254).email("No es un correo válido");

/**
 * Lo que se escribe o se pega en «Invitar», repartido en correos válidos (en
 * minúsculas y sin repetir) y trozos que no lo son, tal como se escribieron.
 * Separan la coma, el punto y coma, el tabulador, el salto de línea y el
 * espacio. De una lista pegada de la libreta («Ana Ruiz <ana@clinica.com>»)
 * quedan las direcciones: con alguna entre ángulos, lo de fuera son nombres y
 * solo se mira lo que lleve arroba.
 */
export function parseInviteEmails(raw: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  const take = (piece: string) => {
    const email = piece.toLowerCase();
    if (inviteEmail.safeParse(email).success) {
      if (!valid.includes(email)) valid.push(email);
    } else if (!invalid.includes(piece)) invalid.push(piece);
  };
  const withNames = /<[^<>]*>/.test(raw);
  for (const m of raw.matchAll(/<([^<>]*)>|[^\s,;<>]+/g)) {
    if (m[1] !== undefined) {
      if (m[1].trim()) take(m[1].trim());
    } else if (!withNames || m[0].includes("@")) take(m[0]);
  }
  return { valid, invalid };
}

/** Días que tienen que pasar para que a un mismo buzón le llegue otra invitación a Driony, la mande la empresa que la mande. */
export const REFERRAL_INVITE_MAILBOX_DAYS = 7;

/**
 * El buzón al que llega una dirección: sin la etiqueta tras el «+» y, en
 * Gmail, sin los puntos (`ana.ruiz+promo@gmail.com` llega a `anaruiz@gmail.com`).
 * Por esta clave se cuenta «ya la invitaste»: con variantes no se le escribe
 * veinte veces a la misma persona.
 */
export function inviteMailboxKey(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at <= 0) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus > 0) local = local.slice(0, plus);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

export const referralInviteSchema = z.object({
  emails: z
    .array(z.string().trim().toLowerCase().pipe(inviteEmail))
    .min(1, "Escribe al menos un correo")
    .max(REFERRAL_INVITE_MAX_PER_SEND, `Como mucho ${REFERRAL_INVITE_MAX_PER_SEND} correos por envío`),
  /** El idioma del correo: el del panel de quien invita. */
  locale: z.enum(["es", "en"]).optional(),
});
export type ReferralInviteInput = z.infer<typeof referralInviteSchema>;

/**
 * Por qué no salió una invitación: ya la invitó esta empresa, es alguien de su
 * propio equipo, a ese buzón ya le llegó hace poco una invitación a Driony (de
 * quien sea), se acabó el cupo del día o el correo no se pudo mandar.
 */
export const REFERRAL_INVITE_SKIPS = ["already", "team", "recent", "limit", "failed"] as const;
export type ReferralInviteSkip = (typeof REFERRAL_INVITE_SKIPS)[number];

export interface ReferralInviteResultDto {
  sent: string[];
  skipped: { email: string; reason: ReferralInviteSkip }[];
  /** Invitaciones que le quedan a la empresa en las próximas 24 horas. */
  leftToday: number;
}

// ── Lo que ve el cliente ────────────────────────────────────

/** El bloque «Recomienda Driony» de Ajustes › Plan. */
export interface ReferralStateDto {
  /** El programa está encendido (nube con cobro en línea y el interruptor de la consola). Apagado no hay enlace. */
  enabled: boolean;
  code: string | null;
  url: string | null;
  /** El código de ahora lo eligió la empresa (false: es el que le dio Driony). */
  codeIsCustom: boolean;
  /** Sus códigos anteriores: siguen valiendo, y puede volver a cualquiera de ellos. */
  oldCodes: string[];
  /** Los que Driony le retiró: ya no valen y no puede volver a elegirlos. */
  retiredCodes: string[];
  /** Cuántos códigos nuevos puede elegir todavía (ver REFERRAL_CODES_MAX). */
  codesLeft: number;
  currency: string;
  /** Lo que se ofrece hoy: la bienvenida de quien llegue con el enlace y lo que se gana por cada mes que pague. */
  welcomeOfferCents: number;
  rewardCentsPerMonth: number;
  balanceCents: number;
  /** Lo ganado por sus referidos desde siempre. */
  earnedCents: number;
  /** Saldo de bienvenida que recibió al llegar recomendada (0 si no). */
  welcomeCents: number;
  /** De cada referido, solo esto: nunca su plan ni lo que paga. */
  referrals: { name: string; since: string; status: ReferralStatus }[];
  /** Este servidor puede mandar las invitaciones por correo (tiene correo del sistema) y el programa está encendido. */
  emailInvites: boolean;
  /** Invitaciones por correo que le quedan hoy y las que lleva mandadas desde siempre. */
  invitesLeftToday: number;
  invitesSent: number;
}

/** Lo que se va a cobrar por un pedido, antes de cobrarlo. */
export interface BillingQuoteDto {
  /** «pay»: hay un pago (quizá de cero). «scheduled»: el cambio espera a la renovación. «applied»: se aplica sin cobro. */
  action: "pay" | "scheduled" | "applied";
  description: string;
  priceCents: number;
  creditCents: number;
  chargeCents: number;
  currency: string;
  message: string | null;
}

// ── Lo que ve el operador ───────────────────────────────────

export interface CreditMovementDto {
  id: string;
  kind: BillingCreditKind;
  cents: number;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  /** La otra empresa del movimiento: el referido que pagó (premio) o quien la recomendó (bienvenida). */
  otherOrgName: string | null;
  paymentId: string | null;
}

/** Un código de referido de una empresa, tal como lo ve el operador. */
export interface PlatformReferralCodeDto {
  code: string;
  /** Es el de ahora: el que va en su enlace. */
  current: boolean;
  /** Lo eligió alguien (la empresa o el operador); false: se lo dio Driony al azar. */
  custom: boolean;
  createdAt: string;
  /** Empresas que se registraron con él. */
  signups: number;
  /** Retirado por el operador: ya no lleva a nadie ni se puede elegir. */
  retiredAt: string | null;
  retiredBy: string | null;
}

/** Lo que manda el operador para poner el código de una empresa. La forma la decide `referralCodeProblem`. */
export const platformSetReferralCodeSchema = z.object({ code: z.string().max(64) });
export type PlatformSetReferralCodeInput = z.infer<typeof platformSetReferralCodeSchema>;

/** Retirar (true) o devolver (false) un código de una empresa. */
export const platformRetireReferralCodeSchema = z.object({ retired: z.boolean() });
export type PlatformRetireReferralCodeInput = z.infer<typeof platformRetireReferralCodeSchema>;

/** El bloque «Referidos» de la ficha de una empresa. */
export interface PlatformReferralDto {
  code: string | null;
  url: string | null;
  /** Todos los códigos que ha tenido, del más nuevo al más viejo: el de ahora, los anteriores y los retirados. */
  codes: PlatformReferralCodeDto[];
  referredBy: { id: string; name: string; byOperator: boolean } | null;
  referredCount: number;
  /** Invitaciones por correo que ha mandado desde su panel. */
  invitesSent: number;
  balanceCents: number;
  currency: string;
  movements: CreditMovementDto[];
}

/** Los ajustes del programa tal como los ve el operador. */
export interface ReferralProgramDto {
  /** El servidor puede ofrecerlo: la nube con el cobro en línea activo. Sin eso, encenderlo no hace nada. */
  available: boolean;
  settings: ReferralSettings;
  updatedBy: string | null;
  updatedAt: string | null;
}

/** La pestaña «Referidos» de la consola. */
export interface ReferralReportDto {
  currency: string;
  program: ReferralProgramDto;
  totals: {
    referrals: number;
    paying: number;
    /** Saldo dado por premios y bienvenidas este mes. */
    rewardedMonthCents: number;
    /** Saldo descontado en cobros confirmados este mes. */
    appliedMonthCents: number;
    /** Saldo sin usar, sumando todas las empresas. */
    unusedCents: number;
  };
  rows: {
    id: string;
    createdAt: string;
    referrer: { id: string; name: string };
    referred: { id: string; name: string };
    status: ReferralStatus;
    plan: string;
    /** Saldo que este referido le ha dado a quien lo recomendó. */
    generatedCents: number;
    byOperator: boolean;
  }[];
}

/** «Ajustar saldo»: centavos con signo y una nota que queda en el diario. */
export const adjustCreditSchema = z.object({
  cents: z
    .number()
    .int("El importe va en centavos enteros")
    .refine((n) => n !== 0, "El ajuste no puede ser cero"),
  note: z.string().trim().min(3, "Escribe el motivo").max(300),
});
export type AdjustCreditInput = z.infer<typeof adjustCreditSchema>;

/** Poner (o con null, quitar) a quien recomendó una empresa. */
export const setReferrerSchema = z.object({ referrerOrgId: z.string().min(1).nullable() });
export type SetReferrerInput = z.infer<typeof setReferrerSchema>;
