import { z } from "zod";
import { assignablePlanKeySchema, planDefSchema } from "../plans.js";
import { aiPackSchema } from "../ai-usage.js";
import { billingStateSchema } from "../billing.js";
import { onboardingStepSchema } from "./onboarding.schema.js";

// ── Lo que ve cada empresa de su plan (Ajustes › Plan) ────────

export const myPlanSchema = z.object({
  /** false = instalación propia: no hay planes ni límites. */
  saas: z.boolean(),
  plan: planDefSchema,
  usage: z.object({
    numbers: z.number(),
    users: z.number(),
    contacts: z.number(),
    deals: z.number(),
    activeContacts: z.number(),
    /** Tokens del mes con la IA de Driony (los del cupo del plan). */
    aiTokens: z.number(),
    /** Tokens del mes con la clave propia de la empresa (o la del servidor en una instalación propia): sin cupo. */
    aiOwnTokens: z.number(),
  }),
  /** El catálogo completo, para comparar. Vacío en instalación propia. */
  plans: z.array(planDefSchema),
  /** A quién escribir para cambiar de plan (no hay cobro automático). */
  contactEmail: z.string().nullable(),
  /**
   * La prueba de Pro del alta. null = no tuvo prueba o ya está en un plan de
   * pago. `active: false` = ya terminó y sigue en Gratis.
   */
  trial: z
    .object({
      active: z.boolean(),
      endsAt: z.string(),
      daysLeft: z.number(),
      /** Nombre del plan que se prueba ("Pro"). */
      planName: z.string(),
    })
    .nullable(),
  /** Paquetes de tokens extra que aún valen (con o sin saldo), el que vence antes primero. */
  aiPacks: z.array(aiPackSchema),
  /** El cobro en línea (suscripción, tarjeta, pagos): solo para administradores y con pasarela. */
  billing: billingStateSchema.nullable().default(null),
});
export type MyPlanDto = z.infer<typeof myPlanSchema>;

// ── Consola de plataforma (solo el operador del SaaS) ─────────

const dayCount = z.object({ day: z.string(), count: z.number() });
const dayTraffic = z.object({ day: z.string(), inbound: z.number(), outbound: z.number() });

export const platformOverviewSchema = z.object({
  orgs: z.number(),
  activeOrgs: z.number(),
  new7d: z.number(),
  new30d: z.number(),
  /** Empresas con mensajes en los últimos 7 días. */
  orgsActive7d: z.number(),
  users: z.number(),
  numbers: z.number(),
  coexistenceNumbers: z.number(),
  messages7d: z.number(),
  /** Gasto estimado de IA del mes, todo junto (con su clave y con la de Driony). */
  aiCostMonthUsd: z.number(),
  /**
   * IA incluida de Driony este mes. `enabled` es el interruptor del servidor
   * (AI_INCLUDED); el coste es a precio de lista, la factura real suele ser
   * menor por la caché de OpenAI.
   */
  aiIncluded: z.object({
    enabled: z.boolean(),
    model: z.string(),
    platformCostUsd: z.number(),
    ownCostUsd: z.number(),
    /** Tokens del mes con la IA de Driony, en todas las empresas. */
    tokens: z.number(),
    /** Conversaciones del mes que atendió el agente con la IA de Driony. */
    conversations: z.number(),
    orgsUsing: z.number(),
    /** Empresas al cupo de tokens de su plan (sin tokens extra). */
    orgsFull: z.number(),
    /** Empresas que tocaron el tope en dólares (freno de seguridad). */
    orgsCapped: z.number(),
  }),
  /** Empresas activas en un plan de pago, y lo que suman a precio de lista al mes. */
  payingOrgs: z.number(),
  mrrUsd: z.number(),
  /** Planes que vencen en 7 días o ya vencieron (empresas activas). */
  expiring7d: z.number(),
  /** Empresas activas con la prueba de Pro corriendo. */
  trialing: z.number(),
  numbersWithError: z.number(),
  signupsByDay: z.array(dayCount),
  messagesByDay: z.array(dayTraffic),
  byPlan: z.array(z.object({ plan: z.string(), count: z.number() })),
});
export type PlatformOverview = z.infer<typeof platformOverviewSchema>;

/**
 * Lo que contó la empresa en el asistente de bienvenida, para conocer el
 * mercado: rubro, qué vende, dónde está y para qué quiere el agente. Se lee de
 * onboarding_states.business sin exigir el esquema del asistente entero, así
 * que lo guardado con versiones anteriores también se ve.
 */
export const platformBusinessSchema = z.object({
  /** Clave de BUSINESS_TYPES («otro» si lo guardado ya no existe). */
  type: z.string(),
  /** Clave de AGENT_GOAL_INFO, o null si no la hay. */
  goal: z.string().nullable(),
  city: z.string(),
  description: z.string(),
});
export type PlatformBusiness = z.infer<typeof platformBusinessSchema>;

/** Todo lo del asistente, para la ficha de la empresa. */
export const platformBusinessDetailSchema = platformBusinessSchema.extend({
  /** Clave de AGENT_TONE_INFO, o null si no la hay. */
  tone: z.string().nullable(),
  website: z.string(),
  agentName: z.string(),
  autopilot: z.boolean().nullable(),
  /** Horario en palabras («de lunes a viernes de 09:00 a 18:00», o «a toda hora» si lo eligió); null = no lo dijo. */
  hours: z.string().nullable(),
  timezone: z.string().nullable(),
  /** Sus respuestas a las preguntas del rubro, con la pregunta en palabras. */
  answers: z.array(z.object({ question: z.string(), answer: z.string() })),
  extra: z.string(),
  /** Cuándo se armó la IA con esto; null = guardó el perfil pero no terminó el asistente. */
  builtAt: z.string().nullable(),
});
export type PlatformBusinessDetail = z.infer<typeof platformBusinessDetailSchema>;

export const platformOrgSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  url: z.string(),
  plan: z.string(),
  isActive: z.boolean(),
  createdAt: z.string(),
  adminEmail: z.string().nullable(),
  /** El WhatsApp que dejó en el alta quien administra la empresa (null: se dio de alta antes de pedirlo). */
  adminPhone: z.string().nullable().default(null),
  users: z.number(),
  numbers: z.number(),
  coexistenceNumbers: z.number(),
  numbersWithError: z.number(),
  contacts: z.number(),
  /** Contactos que enviaron o recibieron un mensaje este mes (sin difusiones). */
  activeContactsMonth: z.number(),
  messages30d: z.number(),
  failedMessages24h: z.number(),
  wonDeals30d: z.number(),
  lastMessageAt: z.string().nullable(),
  aiCostMonthUsd: z.number(),
  /** Parte del gasto del mes que corrió con la IA de Driony (la paga la plataforma). */
  aiPlatformCostMonthUsd: z.number(),
  /** Tokens del mes con la IA de Driony, frente al cupo de su plan (null = sin cupo). */
  aiIncludedTokens: z.number(),
  aiIncludedLimit: z.number().nullable(),
  /** Tokens extra que le quedan en paquetes vigentes. */
  aiExtraRemaining: z.number(),
  /** Tokens extra gastados este mes (suben su tope en dólares). */
  aiExtraUsedMonth: z.number(),
  /** Tiene una clave de IA propia guardada (entonces no usa la de Driony). */
  aiOwnKey: z.boolean(),
  onboardingCompletedAt: z.string().nullable(),
  /** Su negocio según el asistente de bienvenida (null: no llegó a guardarlo). */
  business: platformBusinessSchema.nullable(),
  /** Hasta cuándo está pagado el plan (lo lleva el operador a mano). */
  planExpiresAt: z.string().nullable(),
  /** Fin de la prueba de Pro del alta (null = sin prueba). */
  trialEndsAt: z.string().nullable(),
  /** La prueba está corriendo ahora (plan Gratis y sin vencer). */
  inTrial: z.boolean(),
  /** Notas internas del operador: quién es, qué pagó, qué pidió. */
  platformNotes: z.string().nullable(),
});
export type PlatformOrg = z.infer<typeof platformOrgSchema>;

export const updatePlatformOrgSchema = z.object({
  /** Los planes públicos o «A medida», que solo se pone desde aquí. */
  plan: assignablePlanKeySchema.optional(),
  isActive: z.boolean().optional(),
  planExpiresAt: z.string().datetime().nullable().optional(),
  /** Alargar, acortar o quitar la prueba. */
  trialEndsAt: z.string().datetime().nullable().optional(),
  platformNotes: z.string().max(4000).nullable().optional(),
});
export type UpdatePlatformOrgInput = z.infer<typeof updatePlatformOrgSchema>;

/** Una línea del diario del operador. */
export const platformAuditEntrySchema = z.object({
  id: z.string(),
  actorEmail: z.string(),
  /** plan_changed | suspended | reactivated | expiry_changed | trial_changed | notes_changed | login_as | ai_pack_added | ai_pack_removed */
  action: z.string(),
  orgId: z.string().nullable(),
  orgName: z.string().nullable(),
  orgSlug: z.string().nullable(),
  details: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string(),
});
export type PlatformAuditEntry = z.infer<typeof platformAuditEntrySchema>;

/** La ficha de una empresa. */
export const platformOrgDetailSchema = z.object({
  org: platformOrgSchema,
  /** Todo lo que contó en el asistente de bienvenida (null: no llegó a guardarlo). */
  business: platformBusinessDetailSchema.nullable().default(null),
  /** Sus primeros pasos, uno por uno: en cuál se quedó. */
  onboarding: z
    .object({ steps: z.array(onboardingStepSchema), done: z.number(), total: z.number() })
    .nullable()
    .default(null),
  users: z.array(
    z.object({
      id: z.string(),
      email: z.string(),
      name: z.string().nullable(),
      /** Su WhatsApp, si lo dejó en el alta. */
      phone: z.string().nullable().default(null),
      role: z.string(),
      isActive: z.boolean(),
      createdAt: z.string(),
      lastSeenAt: z.string().nullable(),
    }),
  ),
  numbers: z.array(
    z.object({
      id: z.string(),
      label: z.string().nullable(),
      displayPhoneNumber: z.string().nullable(),
      mode: z.string(),
      status: z.string(),
      statusReason: z.string().nullable(),
      isActive: z.boolean(),
      connectedAt: z.string(),
      capiEnabled: z.boolean(),
    }),
  ),
  /**
   * Consumo de IA del mes por función, modelo y de quién era la clave. «courtesy»:
   * las preguntas gratis que tuvo el copiloto hasta noviembre de 2026 (las pagó
   * Driony, fuera del cupo); ya no se generan, solo quedan en meses anteriores.
   */
  ai: z.array(
    z.object({
      source: z.enum(["own", "platform", "courtesy"]),
      feature: z.string(),
      model: z.string(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      calls: z.number(),
      usd: z.number(),
    }),
  ),
  /** Mensajes por día, últimos 14 días. */
  activity: z.array(dayTraffic),
  counts: z.object({
    agents: z.number(),
    flows: z.number(),
    campaigns: z.number(),
    apiKeys: z.number(),
    webhooks: z.number(),
    deals: z.number(),
    openConversations: z.number(),
  }),
  won30d: z.array(z.object({ currency: z.string(), total: z.number(), count: z.number() })),
  /** Paquetes de tokens extra, también los vencidos o quitados (los últimos 20). */
  aiPacks: z.array(
    aiPackSchema.extend({
      priceUsd: z.number().nullable(),
      note: z.string().nullable(),
      createdBy: z.string().nullable(),
      /** Vigente: no venció ni se quitó. */
      active: z.boolean(),
    }),
  ),
  audit: z.array(platformAuditEntrySchema),
  /** El cobro en línea de la empresa (null sin pasarela). */
  billing: billingStateSchema.nullable().default(null),
});
export type PlatformOrgDetail = z.infer<typeof platformOrgDetailSchema>;

/** Salud de la plataforma: colas, números rotos, envíos fallidos, webhooks que fallan. */
export const platformHealthSchema = z.object({
  queues: z.array(
    z.object({
      name: z.string(),
      waiting: z.number(),
      active: z.number(),
      delayed: z.number(),
      failed: z.number(),
      /** false = no se pudo leer la cola (Redis caído). */
      ok: z.boolean(),
    }),
  ),
  numbersWithError: z.array(
    z.object({
      orgId: z.string(),
      orgName: z.string(),
      orgSlug: z.string(),
      id: z.string(),
      label: z.string().nullable(),
      number: z.string().nullable(),
      reason: z.string().nullable(),
      since: z.string(),
    }),
  ),
  outbound24h: z.object({ failed: z.number(), sent: z.number() }),
  /** Dónde se guardan los archivos (disco del servidor o R2/S3) y si responde. */
  storage: z
    .object({
      kind: z.enum(["local", "s3"]),
      target: z.string(),
      ok: z.boolean(),
      detail: z.string().nullable(),
      /** Archivos en el disco del servidor; con un almacén externo, los que faltan por trasladar. */
      onDisk: z.number().nullable(),
    })
    .optional(),
  failedByOrg: z.array(
    z.object({ orgId: z.string(), orgName: z.string(), orgSlug: z.string(), count: z.number(), lastError: z.string().nullable() }),
  ),
  webhooksFailing: z.array(
    z.object({
      orgId: z.string(),
      orgName: z.string(),
      url: z.string(),
      failedCount: z.number(),
      lastError: z.string().nullable(),
      lastStatus: z.number().nullable(),
      lastDeliveryAt: z.string().nullable(),
    }),
  ),
});
export type PlatformHealth = z.infer<typeof platformHealthSchema>;

export const platformLoginAsResultSchema = z.object({ url: z.string(), email: z.string() });
export type PlatformLoginAsResult = z.infer<typeof platformLoginAsResultSchema>;
