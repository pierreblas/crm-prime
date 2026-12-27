import { z } from "zod";

/**
 * Planes del SaaS.
 *
 * El plan de cada empresa es una cadena en `Organization.plan`; este catálogo
 * dice qué significa. Vive en código y no en la base a propósito: hay cuatro
 * planes, cambian poco, y así la API, la web y la consola hablan de los mismos
 * límites sin sincronizar nada. El orden de PLAN_KEYS es el de precio: lo usan
 * planWithFeature y las tablas de precios.
 *
 * No hay cobro automático todavía: el plan lo cambia el operador desde la
 * consola de plataforma. Los precios son informativos y se cambian aquí.
 *
 * En una instalación propia (TENANCY_MODE=single) no hay planes: todo es
 * ilimitado, ver SELF_HOSTED_PLAN.
 *
 * Por encima de Empresa está «A medida» (CUSTOM_PLAN): no se compra solo ni
 * sale en PLAN_KEYS; lo pone el operador desde la consola tras acordarlo.
 */
export const PLAN_KEYS = ["free", "starter", "pro", "business"] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];
export const planKeySchema = z.enum(PLAN_KEYS);

export const PLAN_FEATURES = ["coexistence", "broadcasts", "api", "prioritySupport"] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

export const FEATURE_LABELS: Record<PlanFeature, string> = {
  coexistence: "Coexistencia con el celular",
  broadcasts: "Difusiones con plantillas",
  api: "API pública y webhooks",
  prioritySupport: "Soporte prioritario",
};

export const planDefSchema = z.object({
  key: z.string(),
  name: z.string(),
  tagline: z.string(),
  /** USD al mes. null = sin precio (instalación propia). */
  priceUsd: z.number().nullable(),
  /**
   * null = sin límite. Números y usuarios se comprueban al añadir. Contactos y
   * oportunidades abiertas son límites blandos: lo que llega por WhatsApp
   * entra siempre; lo que se frena al tope es crear o importar a mano.
   */
  limits: z.object({
    numbers: z.number().nullable(),
    users: z.number().nullable(),
    contacts: z.number().nullable(),
    deals: z.number().nullable(),
    /**
     * Contactos activos al mes (quien envía o recibe un mensaje en el mes,
     * difusiones aparte). Es de uso razonable: no corta nada; si se supera
     * de forma sostenida, se propone un plan mayor.
     */
    activeContacts: z.number().nullable(),
  }),
  /**
   * Tokens de IA al mes con la IA de Driony, para quien no conecta su propia
   * clave: todo lo que hace la IA (agente, seguimientos, copiloto, asistentes,
   * audios e imágenes) sale del mismo cupo. Con clave propia no hay cupo.
   * null = sin IA de Driony (instalación propia: la clave es del servidor).
   */
  aiTokens: z.number().nullable(),
  /** Días que se guardan los adjuntos de los mensajes. null = sin plazo (instalación propia). */
  mediaRetentionDays: z.number().nullable(),
  features: z.object({
    coexistence: z.boolean(),
    broadcasts: z.boolean(),
    api: z.boolean(),
    prioritySupport: z.boolean(),
  }),
});
export type PlanDef = z.infer<typeof planDefSchema>;
export type PlanLimit = keyof PlanDef["limits"];

/** "1 número de WhatsApp", "Hasta 500 contactos", "Oportunidades abiertas sin límite". */
export function formatPlanLimit(kind: PlanLimit, n: number | null): string {
  const words: Record<PlanLimit, [string, string]> = {
    numbers: ["número de WhatsApp", "números de WhatsApp"],
    users: ["persona en el equipo", "personas en el equipo"],
    contacts: ["contacto", "contactos"],
    deals: ["oportunidad abierta", "oportunidades abiertas"],
    activeContacts: ["contacto activo al mes", "contactos activos al mes"],
  };
  const [one, many] = words[kind];
  if (n === null) return `${many[0]!.toUpperCase()}${many.slice(1)} sin límite`;
  if (n === 1) return `1 ${one}`;
  return `Hasta ${n.toLocaleString("es")} ${many}`;
}

export const PLANS: Record<PlanKey, PlanDef> = {
  free: {
    key: "free",
    name: "Gratis",
    tagline: "Para probar Driony con un número y el agente de IA.",
    priceUsd: 0,
    limits: { numbers: 1, users: 2, contacts: 500, deals: 200, activeContacts: 300 },
    aiTokens: 2_500_000,
    mediaRetentionDays: 90,
    features: { coexistence: false, broadcasts: false, api: false, prioritySupport: false },
  },
  // El escalón entre Gratis y Pro: el negocio pequeño que atiende desde el
  // celular (coexistencia) y quiere el agente, sin equipo ni difusiones.
  starter: {
    key: "starter",
    name: "Inicial",
    tagline: "Para el negocio que atiende desde su celular y quiere IA.",
    priceUsd: 19,
    limits: { numbers: 1, users: 3, contacts: 2000, deals: 1000, activeContacts: 1000 },
    aiTokens: 12_000_000,
    mediaRetentionDays: 180,
    features: { coexistence: true, broadcasts: false, api: false, prioritySupport: false },
  },
  pro: {
    key: "pro",
    name: "Pro",
    tagline: "Para equipos que venden por WhatsApp todos los días.",
    priceUsd: 49,
    limits: { numbers: 3, users: 10, contacts: 5000, deals: 2000, activeContacts: 3000 },
    aiTokens: 50_000_000,
    mediaRetentionDays: 365,
    features: { coexistence: true, broadcasts: true, api: true, prioritySupport: false },
  },
  business: {
    key: "business",
    name: "Empresa",
    tagline: "Varios números, equipo grande y soporte prioritario.",
    priceUsd: 149,
    // Con topes desde el 2026-12-07: «sin límite» a precio fijo lo pagaba igual
    // quien traía diez veces más. Lo que ya tiene una empresa no se toca (los
    // límites cuentan al añadir); quien necesite más pasa a «A medida».
    limits: { numbers: 10, users: 30, contacts: 25000, deals: 10000, activeContacts: 15000 },
    // Una conversación atendida gasta unos 18.000 tokens (dato de producción,
    // septiembre de 2026): 150 M son unas 8.000. Quien necesite más compra
    // tokens extra (AI_PACKS) o conecta su clave.
    aiTokens: 150_000_000,
    mediaRetentionDays: 1095,
    features: { coexistence: true, broadcasts: true, api: true, prioritySupport: true },
  },
};

/** Instalación propia: sin límites ni planes. */
export const SELF_HOSTED_PLAN: PlanDef = {
  key: "selfhosted",
  name: "Instalación propia",
  tagline: "Tu servidor, tus claves, sin límites.",
  priceUsd: null,
  limits: { numbers: null, users: null, contacts: null, deals: null, activeContacts: null },
  aiTokens: null,
  mediaRetentionDays: null,
  features: { coexistence: true, broadcasts: true, api: true, prioritySupport: false },
};

/**
 * A medida: para quien no cabe en Empresa (más números, más personas o mucho
 * más volumen). El precio y el alcance se acuerdan con cada empresa, así que
 * no tiene precio público ni se paga en línea: el operador lo asigna desde la
 * consola. Sin topes; la IA incluida es la de Empresa (nunca «sin cupo»: lo
 * que haga falta de más va con tokens extra o con la clave de la empresa).
 */
export const CUSTOM_PLAN: PlanDef = {
  key: "custom",
  name: "A medida",
  tagline: "Más números, más personas o mucho más volumen: lo armamos contigo.",
  priceUsd: null,
  limits: { numbers: null, users: null, contacts: null, deals: null, activeContacts: null },
  aiTokens: PLANS.business.aiTokens,
  mediaRetentionDays: PLANS.business.mediaRetentionDays,
  features: { ...PLANS.business.features },
};

/** Los planes que el operador puede poner a una empresa: los públicos y «A medida». */
export const ASSIGNABLE_PLAN_KEYS = [...PLAN_KEYS, "custom"] as const;
export type AssignablePlanKey = (typeof ASSIGNABLE_PLAN_KEYS)[number];
export const assignablePlanKeySchema = z.enum(ASSIGNABLE_PLAN_KEYS);

/** El plan que corresponde a una clave guardada; lo desconocido cae en Gratis. */
export function planFor(key: string | null | undefined): PlanDef {
  if (key === CUSTOM_PLAN.key) return CUSTOM_PLAN;
  return (PLAN_KEYS as readonly string[]).includes(key ?? "") ? PLANS[key as PlanKey] : PLANS.free;
}

/**
 * Prueba al crear la cuenta en la nube: TRIAL_DAYS días con el plan
 * TRIAL_PLAN completo. Al terminar, la empresa sigue en Gratis sin cortar
 * nada (como cualquier bajada de plan: los límites se miran al añadir).
 *
 * Solo cuenta mientras el plan guardado es Gratis: si el operador la pasa a
 * un plan de pago durante la prueba, manda el de pago.
 *
 * La IA incluida de la prueba es menor que la de Pro (TRIAL_AI_TOKENS): 12 M
 * de tokens son unas 600 conversaciones, sobra para probar el agente en serio
 * y cada alta no puede gastar más de unos pocos dólares de la plataforma.
 *
 * Eran 15 días hasta el 2026-12-16; desde entonces, 7. El fin se guarda al
 * darse de alta (`trialEndsAt`), así que cambiar esto no toca a quien ya se
 * registró: solo a las altas nuevas.
 */
export const TRIAL_DAYS = 7;
/** Días antes de que termine la prueba en que sale el primer correo a los administradores. */
export const TRIAL_NOTICE_DAYS = 3;
/**
 * Los correos de la prueba, en orden: TRIAL_NOTICE_DAYS días antes de que
 * termine, el último día y TRIAL_ENDED_NOTICE_DAYS días después. Cada uno, una
 * vez por prueba y solo a quien sigue en Gratis.
 */
export const TRIAL_EMAIL_KINDS = ["trial_ending", "trial_last_day", "trial_ended"] as const;
export type TrialEmailKind = (typeof TRIAL_EMAIL_KINDS)[number];
/** Días después de terminar la prueba en que sale el último correo. */
export const TRIAL_ENDED_NOTICE_DAYS = 3;
/**
 * Margen del correo de después: si ese día no pudo salir (el servidor estaba
 * parado), aún sale dentro de este plazo; más tarde ya no. Así un despliegue
 * no le escribe de golpe a quien terminó su prueba hace meses.
 */
export const TRIAL_ENDED_WINDOW_DAYS = 2;
export const TRIAL_PLAN: PlanKey = "pro";
export const TRIAL_AI_TOKENS = 12_000_000;

type When = Date | string | null | undefined;
const toMs = (d: When): number | null => (d ? new Date(d).getTime() : null);

/** ¿La prueba está corriendo ahora? */
export function inTrial(key: string | null | undefined, trialEndsAt: When, now: Date = new Date()): boolean {
  const ends = toMs(trialEndsAt);
  return planFor(key).key === "free" && ends !== null && ends > now.getTime();
}

/** El plan que manda: el de prueba mientras dure (con la IA de la prueba), si no el guardado. */
export function effectivePlan(key: string | null | undefined, trialEndsAt: When, now: Date = new Date()): PlanDef {
  if (!inTrial(key, trialEndsAt, now)) return planFor(key);
  return { ...PLANS[TRIAL_PLAN], aiTokens: TRIAL_AI_TOKENS };
}

/** Días que le quedan a la prueba, redondeando hacia arriba (el último día cuenta como 1). */
export function trialDaysLeft(trialEndsAt: When, now: Date = new Date()): number {
  const ends = toMs(trialEndsAt);
  if (ends === null) return 0;
  return Math.max(0, Math.ceil((ends - now.getTime()) / 86_400_000));
}

/** Cuándo termina una prueba que empieza ahora. */
export function trialEndsFrom(start: Date = new Date()): Date {
  return new Date(start.getTime() + TRIAL_DAYS * 86_400_000);
}

/** Desde cuándo toca cada correo de una prueba que termina en `trialEndsAt`. */
export function trialEmailDueAt(kind: TrialEmailKind, trialEndsAt: Date | string): Date {
  const days = kind === "trial_ending" ? -TRIAL_NOTICE_DAYS : kind === "trial_last_day" ? -1 : TRIAL_ENDED_NOTICE_DAYS;
  return new Date(new Date(trialEndsAt).getTime() + days * 86_400_000);
}

/**
 * El correo de la prueba que toca ahora, o null. Uno a la vez: si el de «3 días
 * antes» no salió a tiempo y ya es el último día, sale solo el del último día.
 */
export function trialEmailDue(trialEndsAt: When, now: Date = new Date()): TrialEmailKind | null {
  const ends = toMs(trialEndsAt);
  if (ends === null) return null;
  const day = 86_400_000;
  const left = ends - now.getTime();
  if (left > TRIAL_NOTICE_DAYS * day) return null;
  if (left > day) return "trial_ending";
  if (left > 0) return "trial_last_day";
  const ago = -left;
  return ago >= TRIAL_ENDED_NOTICE_DAYS * day && ago <= (TRIAL_ENDED_NOTICE_DAYS + TRIAL_ENDED_WINDOW_DAYS) * day ? "trial_ended" : null;
}

/** Lo que usa una empresa, para ver en qué plan cabe. */
export interface PlanNeed {
  numbers: number;
  users: number;
  contacts: number;
  /** Oportunidades abiertas. */
  deals: number;
  activeContacts: number;
  /** Tokens de la IA de Driony al mes; null = no gasta cupo (usa su propia clave). */
  aiTokens: number | null;
  /** Las características que ya usa. */
  features: PlanFeature[];
}

/** El plan de pago más barato en el que cabe ese uso, o null si no cabe en ninguno público. */
export function cheapestPlanFor(need: PlanNeed): PlanDef | null {
  const limits = ["numbers", "users", "contacts", "deals", "activeContacts"] as const;
  return (
    PLAN_KEYS.map((k) => PLANS[k]).find(
      (p) =>
        (p.priceUsd ?? 0) > 0 &&
        limits.every((k) => p.limits[k] === null || need[k] <= (p.limits[k] as number)) &&
        (need.aiTokens === null || p.aiTokens === null || need.aiTokens <= p.aiTokens) &&
        need.features.every((f) => p.features[f]),
    ) ?? null
  );
}

/** El plan más barato que incluye una característica, o null si ninguno. */
export function planWithFeature(feature: PlanFeature): PlanDef | null {
  return PLAN_KEYS.map((k) => PLANS[k]).find((p) => p.features[feature]) ?? null;
}

/** "USD 49/mes", "Sin costo" o "" (sin precio). */
export function formatPlanPrice(plan: PlanDef): string {
  if (plan.key === CUSTOM_PLAN.key) return "Precio acordado";
  if (plan.priceUsd === null) return "";
  if (plan.priceUsd === 0) return "Sin costo";
  return `USD ${plan.priceUsd}/mes`;
}

/**
 * Cada cuánto se paga un plan. Pagar por adelantado más tiempo sale más barato;
 * el total va en dólares enteros y es lo que se cobra. Se cambia solo aquí.
 */
export const BILLING_PERIODS = [
  { key: "month", months: 1, discountPct: 0, label: "Cada mes" },
  { key: "half", months: 6, discountPct: 10, label: "Cada 6 meses" },
  { key: "year", months: 12, discountPct: 20, label: "Cada año" },
] as const;
export type BillingPeriodKey = (typeof BILLING_PERIODS)[number]["key"];

/** Lo que cuesta pagar ese periodo de una vez; null si el plan no se paga. */
export function periodPrice(plan: PlanDef, period: BillingPeriodKey): { total: number; full: number; saved: number; perMonth: number } | null {
  if (!plan.priceUsd) return null;
  const p = BILLING_PERIODS.find((x) => x.key === period)!;
  const full = plan.priceUsd * p.months;
  const total = Math.round((full * (100 - p.discountPct)) / 100);
  return { total, full, saved: full - total, perMonth: Math.round(total / p.months) };
}

/** "USD 1.430": con punto de miles también en las de cuatro cifras, que `es` deja juntas. */
export function formatUsd(n: number): string {
  return `USD ${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

/** "USD 49/mes", "USD 265 cada 6 meses", "USD 470 al año" o "Sin costo". */
export function formatPeriodPrice(plan: PlanDef, period: BillingPeriodKey): string {
  const price = periodPrice(plan, period);
  if (!price || period === "month") return formatPlanPrice(plan);
  return `${formatUsd(price.total)} ${period === "half" ? "cada 6 meses" : "al año"}`;
}

/** "USD 265 por 6 meses (−10 %) o USD 470 por un año (−20 %)"; "" si el plan no se paga. */
export function formatPeriodOffer(plan: PlanDef): string {
  return BILLING_PERIODS.filter((p) => p.discountPct > 0)
    .map((p) => {
      const price = periodPrice(plan, p.key);
      return price ? `${formatUsd(price.total)} por ${p.months === 12 ? "un año" : `${p.months} meses`} (−${p.discountPct} %)` : "";
    })
    .filter(Boolean)
    .join(" o ");
}

/** "90 días", "6 meses", "1 año", "3 años" o "sin plazo". */
export function retentionLabel(days: number | null): string {
  if (days === null) return "sin plazo";
  if (days % 365 === 0) {
    const y = days / 365;
    return `${y} ${y === 1 ? "año" : "años"}`;
  }
  // Medio año se lee mejor en meses; plazos cortos, en días.
  if (days >= 180 && days % 30 === 0) return `${days / 30} meses`;
  return `${days} días`;
}

/** "Adjuntos guardados 90 días", "… 6 meses", "… 1 año" o "… sin plazo". */
export function formatRetention(days: number | null): string {
  return `Adjuntos guardados ${retentionLabel(days)}`;
}

/** "2,5 M de tokens de IA al mes", o "" si el plan no la trae. */
export function formatAiIncluded(n: number | null): string {
  if (n === null) return "";
  return `${formatTokens(n)} de tokens de IA al mes`;
}

/**
 * Tokens en corto, como se leen en el medidor: «2,5 M», «49,7 M», «850 mil»,
 * «420». Siempre en español: es la unidad que vende Driony y así sale igual
 * en la landing, en Ajustes y en la consola.
 *
 * Los millones llevan siempre un decimal (los redondos salen sin él: «50 M»).
 * Antes, desde 10 M iban sin decimal y un cupo de 50 M seguía diciendo «50 M»
 * hasta gastar medio millón de tokens: parecía que el contador no bajaba.
 */
export function formatTokens(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m.toLocaleString("es", { maximumFractionDigits: 1 })} M`;
  }
  if (abs >= 1_000) {
    const k = n / 1_000;
    return `${k.toLocaleString("es", { maximumFractionDigits: abs >= 10_000 ? 0 : 1 })} mil`;
  }
  return n.toLocaleString("es");
}
