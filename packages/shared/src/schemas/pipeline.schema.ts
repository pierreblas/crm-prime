import { z } from "zod";
import { stageConversionEventSchema, stageConversionEventsSchema } from "./conversions.schema.js";
import { flowRuleSchema, ruleMatchModes } from "./condition.schema.js";
import { leadOriginSchema } from "../lead-fields.js";

// ── Automatizaciones de etapa ───────────────────────────────
/**
 * «Cuando pase X en esta etapa, ejecuta el flujo Y». Una lista libre por etapa.
 *  - enters_stage: la oportunidad llega a la etapa (a mano, IA, flujo, o al crearse ahí).
 *  - inbound_message: el cliente escribe estando en la etapa.
 *  - webhook: un sistema externo llama a la URL de la automatización.
 *  - no_reply: pasan delayMinutes sin que el cliente conteste nuestro último mensaje.
 */
export const stageAutomationTriggers = ["enters_stage", "inbound_message", "webhook", "no_reply"] as const;
export type StageAutomationTrigger = (typeof stageAutomationTriggers)[number];

/**
 * Filtros de una automatización: solo actúa con quien los cumple (mismas
 * reglas que el bloque «Condición» de los flujos). Sin reglas = con todos.
 */
export const stageAutomationConditionsSchema = z.object({
  match: z.enum(ruleMatchModes).default("all"),
  rules: z.array(flowRuleSchema).max(10).default([]),
});
export type StageAutomationConditions = z.infer<typeof stageAutomationConditionsSchema>;
export const NO_CONDITIONS: StageAutomationConditions = { match: "all", rules: [] };

/** Quiénes están ya en la etapa y cuántos cumplen los filtros (antes de aplicarles la automatización). */
export const stageAutomationExistingSchema = z.object({
  /** Oportunidades abiertas en la etapa. */
  total: z.number(),
  /** Las que cumplen los filtros. */
  matching: z.number(),
  /** De esas, las que ya pasaron por esta automatización en su estancia actual (no se repiten). */
  alreadyRan: z.number(),
  /** Las que recibirían el flujo ahora. */
  toRun: z.number(),
  /** Segundos entre una y otra al aplicar. */
  gapSeconds: z.number(),
  /** Máximo por aplicación. */
  limit: z.number(),
});
export type StageAutomationExisting = z.infer<typeof stageAutomationExistingSchema>;

export const stageAutomationApplyResultSchema = z.object({ queued: z.number(), skipped: z.number() });
export type StageAutomationApplyResult = z.infer<typeof stageAutomationApplyResultSchema>;

export const stageAutomationDtoSchema = z.object({
  id: z.string(),
  stageId: z.string(),
  trigger: z.enum(stageAutomationTriggers),
  flowId: z.string(),
  flowName: z.string(),
  flowActive: z.boolean(),
  /** no_reply: minutos de silencio. enters_stage: espera antes de actuar (null = al instante). */
  delayMinutes: z.number().nullable(),
  conditions: stageAutomationConditionsSchema,
  /** Solo webhook: URL pública con su token. */
  webhookUrl: z.string().nullable(),
  enabled: z.boolean(),
  order: z.number(),
});
export type StageAutomationDto = z.infer<typeof stageAutomationDtoSchema>;

export const createStageAutomationSchema = z.object({
  trigger: z.enum(stageAutomationTriggers),
  flowId: z.string().min(1),
  delayMinutes: z.number().int().min(1).max(43200).nullable().optional(), // hasta 30 días
  enabled: z.boolean().default(true),
  conditions: stageAutomationConditionsSchema.optional(),
});
export type CreateStageAutomationInput = z.infer<typeof createStageAutomationSchema>;

export const updateStageAutomationSchema = z.object({
  trigger: z.enum(stageAutomationTriggers).optional(),
  flowId: z.string().min(1).optional(),
  delayMinutes: z.number().int().min(1).max(43200).nullable().optional(),
  enabled: z.boolean().optional(),
  conditions: stageAutomationConditionsSchema.optional(),
});
export type UpdateStageAutomationInput = z.infer<typeof updateStageAutomationSchema>;

/** Cuerpo del webhook público de una automatización: cómo identificar al contacto. */
export const stageWebhookBodySchema = z
  .object({
    phone: z.string().trim().min(5).max(32).optional(),
    contactId: z.string().min(1).optional(),
    /** Variables para el flujo ({{nombre}}). */
    vars: z.record(z.string().max(60), z.string().max(2000)).optional(),
  })
  .refine((b) => b.phone || b.contactId, { message: "Indica phone o contactId" });
export type StageWebhookBody = z.infer<typeof stageWebhookBodySchema>;

// ── DTOs de salida ──────────────────────────────────────────
export const stageDtoSchema = z.object({
  id: z.string(),
  pipelineId: z.string(),
  name: z.string(),
  order: z.number(),
  isWon: z.boolean(),
  isLost: z.boolean(),
  // «Potencial»: a donde el agente manda a quien muestra interés real.
  isQualified: z.boolean().default(false),
  automations: z.array(stageAutomationDtoSchema).default([]),
  // Conversiones de Meta que se envían al llegar aquí (varias por etapa).
  conversionEvents: z.array(stageConversionEventSchema).default([]),
});
export type StageDto = z.infer<typeof stageDtoSchema>;

// Etapa con el nombre de su embudo: para selectores que cruzan embudos
// (flujos, agente).
export const stageRefSchema = stageDtoSchema.extend({ pipelineName: z.string() });
export type StageRef = z.infer<typeof stageRefSchema>;

// Un embudo. Puede haber varios por empresa; uno es el predeterminado.
export const pipelineSummaryDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  order: z.number(),
  isDefault: z.boolean(),
  // Entrada automática de WhatsApp: crear una oportunidad al primer mensaje
  // de un contacto sin ninguna en curso, en `inboundStageId` (o la primera).
  inboundEnabled: z.boolean(),
  inboundStageId: z.string().nullable(),
  inboundDiscardDays: z.number(), // 0 = no descartar sola
  // Números de WhatsApp cuyas conversaciones entran a este embudo. Los que
  // no están en ningún embudo entran al predeterminado.
  channelIds: z.array(z.string()),
  // Agente de IA del embudo (las etapas pueden cambiarlo). Null = el del número / predeterminado.
  botId: z.string().nullable().default(null),
  botName: z.string().nullable().default(null),
  stageCount: z.number(),
  openDeals: z.number(),
});
export type PipelineSummaryDto = z.infer<typeof pipelineSummaryDtoSchema>;

export const dealDtoSchema = z.object({
  id: z.string(),
  title: z.string(),
  value: z.number().nullable(),
  currency: z.string(),
  stageId: z.string(),
  pipelineId: z.string(),
  contact: z.object({
    id: z.string(),
    name: z.string().nullable(),
    phone: z.string(),
    fields: z.record(z.string()).default({}), // campos personalizados del lead
  }),
  // Fuente del contacto (WhatsApp, Anuncio de Meta, Referido…), para verla en la tarjeta.
  source: z
    .object({ id: z.string(), name: z.string(), color: z.string().nullable() })
    .nullable(),
  owner: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  // Etiquetas del contacto: se ven en la tarjeta y se editan desde ella.
  tags: z.array(z.object({ name: z.string(), color: z.string().nullable() })).default([]),
  // Su conversación más reciente: para abrir el chat de un toque y ver si el
  // cliente está esperando respuesta.
  conversation: z
    .object({
      id: z.string(),
      awaitingReply: z.boolean(),
      lastMessageAt: z.string().nullable(),
      lastInboundAt: z.string().nullable().optional(),
      unreadCount: z.number(),
    })
    .nullable()
    .default(null),
  // Descartada: no era venta, o nadie la atendió a tiempo ("auto").
  discardedAt: z.string().nullable(),
  discardReason: z.string().nullable(),
  /** Desde cuándo está en su etapa actual (lo mantiene la base de datos). */
  stageEnteredAt: z.string(),
  /** Por qué se perdió (solo en una etapa de perdido). */
  lostReason: z.string().nullable().default(null),
  /** Datos de este lead, por clave: respuestas del formulario y campos del lead. */
  fields: z.record(z.string()).default({}),
  /** Cómo llegó este lead (formulario, campaña, anuncio, UTM). Null = no se sabe. */
  origin: leadOriginSchema.nullable().default(null),
  createdAt: z.string(),
});
export type DealDto = z.infer<typeof dealDtoSchema>;

// ── Historial de una oportunidad ────────────────────────────
// «quote»: lo que pasa con una cotización del cotizador de implementaciones enlazada a la oportunidad (solo en la empresa propia de Driony).
export const dealEventKinds = ["created", "stage", "owner", "discarded", "restored", "lost_reason", "value", "booking", "quote", "form"] as const;
export type DealEventKind = (typeof dealEventKinds)[number];
export const dealActorKinds = ["user", "ai", "flow", "system", "api", "unknown"] as const;
export type DealActorKind = (typeof dealActorKinds)[number];

export const dealEventDtoSchema = z.object({
  id: z.string(),
  kind: z.enum(dealEventKinds),
  fromStage: z.string().nullable(),
  toStage: z.string().nullable(),
  /** Un texto ya resuelto: «Ana», «Agente de IA», «Flujo Bienvenida», «Descarte automático». */
  actor: z.object({ kind: z.enum(dealActorKinds), label: z.string() }),
  /** Detalle según el tipo: motivo, vendedor anterior y nuevo, valor anterior y nuevo. */
  detail: z.string().nullable(),
  createdAt: z.string(),
});
export type DealEventDto = z.infer<typeof dealEventDtoSchema>;

// ── Motivos de pérdida ──────────────────────────────────────
export const lossReasonDtoSchema = z.object({ id: z.string(), name: z.string() });
export type LossReasonDto = z.infer<typeof lossReasonDtoSchema>;
export const DEFAULT_LOSS_REASONS = ["Precio", "Eligió a la competencia", "Dejó de responder", "No era el momento", "No le sirve el producto"];
export const saveLossReasonsSchema = z.object({
  names: z.array(z.string().trim().min(1).max(80)).min(1, "deja al menos un motivo").max(30),
});
export type SaveLossReasonsInput = z.infer<typeof saveLossReasonsSchema>;

// ── Acciones en bloque ──────────────────────────────────────
export const BULK_MAX = 500;
/** «delete» borra de verdad (con permiso); «discard» solo las aparta. */
export const bulkDealActions = ["move", "owner", "tag", "discard", "delete"] as const;
export type BulkDealAction = (typeof bulkDealActions)[number];
export const bulkDealsSchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1).max(BULK_MAX),
    action: z.enum(bulkDealActions),
    stageId: z.string().optional(),
    /** owner: null = sin vendedor. */
    ownerId: z.string().nullable().optional(),
    tag: z.string().trim().min(1).max(60).optional(),
    lostReason: z.string().trim().max(120).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.action === "move" && !v.stageId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["stageId"], message: "elige la etapa" });
    if (v.action === "owner" && v.ownerId === undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["ownerId"], message: "elige el vendedor" });
    if (v.action === "tag" && !v.tag) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["tag"], message: "escribe la etiqueta" });
  });
export type BulkDealsInput = z.infer<typeof bulkDealsSchema>;
export const bulkDealsResultSchema = z.object({ updated: z.number(), skipped: z.number() });
export type BulkDealsResult = z.infer<typeof bulkDealsResultSchema>;

export const bulkFlowSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(BULK_MAX),
  flowId: z.string().min(1),
});
export type BulkFlowInput = z.infer<typeof bulkFlowSchema>;
export const bulkFlowResultSchema = z.object({ queued: z.number(), gapSeconds: z.number() });
export type BulkFlowResult = z.infer<typeof bulkFlowResultSchema>;

export const pipelineViews = ["open", "discarded"] as const;
export type PipelineView = (typeof pipelineViews)[number];

// El tablero de un embudo: sus etapas y oportunidades, más la lista de
// embudos (para cambiar de uno a otro) y todas las etapas (para selectores).
export const pipelineDtoSchema = z.object({
  pipelineId: z.string(),
  pipelines: z.array(pipelineSummaryDtoSchema),
  stages: z.array(stageDtoSchema),
  stagesAll: z.array(stageRefSchema),
  deals: z.array(dealDtoSchema),
  view: z.enum(pipelineViews),
  discardedCount: z.number(),
});
export type PipelineDto = z.infer<typeof pipelineDtoSchema>;

// ── Entradas: oportunidades ─────────────────────────────────
export const createDealSchema = z.object({
  contactId: z.string(),
  title: z.string().min(1).max(160),
  value: z.number().nonnegative().optional(),
  // Sin moneda: la del contacto (su país o la fijada en su ficha), o USD.
  currency: z.string().length(3).transform((v) => v.toUpperCase()).optional(),
  stageId: z.string().optional(), // por defecto, la primera etapa del embudo
  pipelineId: z.string().optional(), // por defecto, el embudo predeterminado
});
export type CreateDealInput = z.infer<typeof createDealSchema>;

export const updateDealSchema = z.object({
  title: z.string().min(1).max(160).optional(),
  value: z.number().nonnegative().nullable().optional(),
  currency: z.string().length(3).transform((v) => v.toUpperCase()).optional(),
  ownerId: z.string().nullable().optional(),
  /** Campos del lead: cada clave que venga se guarda; vacía, se borra ese dato. */
  fields: z.record(z.string().max(60), z.string().max(2000)).optional(),
});
export type UpdateDealInput = z.infer<typeof updateDealSchema>;

export const moveDealSchema = z.object({
  stageId: z.string(),
  /** Al mover a una etapa de perdido: por qué (opcional). */
  lostReason: z.string().trim().max(120).nullable().optional(),
});
export type MoveDealInput = z.infer<typeof moveDealSchema>;

export const discardDealSchema = z.object({
  reason: z.string().max(200).optional(),
});
export type DiscardDealInput = z.infer<typeof discardDealSchema>;

// ── Entradas: embudos ───────────────────────────────────────
export const createPipelineSchema = z.object({
  name: z.string().min(1).max(60),
  makeDefault: z.boolean().optional(),
  /**
   * Es un embudo de ventas: sus etapas de rol nacen avisando a Meta (lead
   * interesado en «Potencial», compra en «Ganada»). `false` para soporte,
   * posventa y otros procesos: nace sin eventos. Sin indicar, como siempre: con ellos.
   */
  conversions: z.boolean().optional(),
});
export type CreatePipelineInput = z.infer<typeof createPipelineSchema>;

export const updatePipelineSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  // Solo se puede poner a true: el predeterminado se cambia eligiendo otro.
  isDefault: z.boolean().optional(),
  inboundEnabled: z.boolean().optional(),
  inboundStageId: z.string().nullable().optional(),
  inboundDiscardDays: z.number().int().min(0).max(365).optional(),
  channelIds: z.array(z.string()).optional(),
  botId: z.string().nullable().optional(),
});
export type UpdatePipelineInput = z.infer<typeof updatePipelineSchema>;

export const reorderPipelinesSchema = z.object({
  ids: z.array(z.string()).min(1),
});
export type ReorderPipelinesInput = z.infer<typeof reorderPipelinesSchema>;

// ── Etapas (columnas configurables) ─────────────────────────
export const createStageSchema = z.object({
  name: z.string().min(1).max(60),
  isWon: z.boolean().default(false),
  isLost: z.boolean().default(false),
  isQualified: z.boolean().optional(),
  conversionEvents: stageConversionEventsSchema.optional(),
  pipelineId: z.string().optional(), // por defecto, el embudo predeterminado
});
export type CreateStageInput = z.infer<typeof createStageSchema>;

export const updateStageSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  isWon: z.boolean().optional(),
  isLost: z.boolean().optional(),
  isQualified: z.boolean().optional(),
  conversionEvents: stageConversionEventsSchema.optional(),
});
export type UpdateStageInput = z.infer<typeof updateStageSchema>;

export const reorderStagesSchema = z.object({
  ids: z.array(z.string()).min(1),
});
export type ReorderStagesInput = z.infer<typeof reorderStagesSchema>;

// ── Contacto (para el selector al crear un deal) ────────────
export const contactDtoSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  phone: z.string(),
});
export type ContactDto = z.infer<typeof contactDtoSchema>;
