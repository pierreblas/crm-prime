import { z } from "zod";
import { aiIncludedSchema } from "../ai-usage.js";
import { REPLY_DRAFT_MAX } from "./messaging.schema.js";

/**
 * Copiloto de Driony: la IA que ayuda al equipo (no la que responde sola).
 *
 * Funciona con la clave de IA de la empresa (Ajustes › Inteligencia
 * Artificial) o, sin clave, con la IA de Driony dentro del cupo del plan.
 */

// ── Estado de la IA para esta empresa ─────────────────────────
export const aiStatusSchema = z.object({
  /** Hay un modelo real disponible (no el simulado). */
  ready: z.boolean(),
  provider: z.string(),
  model: z.string(),
  /**
   * De quién es la clave: la empresa, la plataforma (si el operador la presta
   * sin cupo), la IA de Driony con cupo del plan, o nadie.
   */
  source: z.enum(["own", "platform", "included", "none"]),
  saas: z.boolean(),
  /** Uso de la IA de Driony este mes; null si la empresa no puede usarla (o es instalación propia). */
  included: aiIncludedSchema.nullable(),
  /** Tokens del mes con la clave propia de la empresa (o la del servidor): Driony no les pone límite, pero se enseñan. */
  ownTokens: z.number().default(0),
  /**
   * Lo que costarían esos tokens a precio de lista, en USD. Null si ningún
   * modelo usado tiene precio conocido (entonces no se inventa una cifra).
   */
  ownCostUsd: z.number().nullable().default(null),
  /**
   * Con qué proveedores hay clave que no es la IA de Driony (la de la empresa,
   * o la del servidor donde se presta). Un agente con un modelo de un proveedor
   * sin clave responde con la otra; el editor del agente lo avisa. Null si la
   * API es anterior y no lo dice.
   */
  keys: z.object({ openai: z.boolean(), anthropic: z.boolean() }).nullable().default(null),
});
export type AiStatus = z.infer<typeof aiStatusSchema>;

// ── Reescribir el borrador ────────────────────────────────────
export const REWRITE_MODES = ["improve", "friendly", "formal", "shorter", "grammar", "translate"] as const;
export type RewriteMode = (typeof REWRITE_MODES)[number];

export const copilotRewriteSchema = z.object({
  text: z.string().trim().min(1, "Escribe algo primero").max(4000),
  mode: z.enum(REWRITE_MODES),
  /**
   * Solo para `translate`. Nombre del idioma ("inglés", "portugués"…) o
   * "customer" para el idioma en que escribe el cliente.
   */
  language: z.string().max(40).optional(),
});
export type CopilotRewriteInput = z.infer<typeof copilotRewriteSchema>;
export interface CopilotRewriteResult {
  text: string;
}

// ── Resumen de la conversación ────────────────────────────────
export const copilotSummarySchema = z.object({
  summary: z.string(),
  points: z.array(z.string()),
  nextStep: z.string().nullable(),
  mood: z.enum(["positive", "neutral", "negative"]).nullable(),
});
export type CopilotSummary = z.infer<typeof copilotSummarySchema>;

// ── Preguntar a la IA sobre el cliente ────────────────────────
export const copilotAskSchema = z.object({
  question: z.string().trim().min(2).max(600),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4000) }))
    .max(12)
    .default([]),
});
export type CopilotAskInput = z.infer<typeof copilotAskSchema>;
export interface CopilotAskResult {
  answer: string;
}

// ── Copiloto (el botón de la cabecera) ────────────────────────
// El chat de toda la app, para administradores y vendedores: ayuda a vender
// (a quién atender, qué responder, cómo va el embudo) y a usar Driony (con la
// documentación y, para el administrador, la configuración de la cuenta).
// Consulta, redacta y PROPONE cambios (ver más abajo); nada cambia hasta que
// la persona lo confirma, y nunca envía mensajes a clientes.
// Gasta la IA de la empresa (sus tokens del plan o su clave), como el resto.
// Los nombres siguen diciendo «admin» porque nació solo para administradores.
export const adminCopilotTurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1).max(8000),
});
export type AdminCopilotTurn = z.infer<typeof adminCopilotTurnSchema>;

export const adminCopilotRequestSchema = z.object({
  /** El hilo entero; el último turno es la pregunta. */
  messages: z
    .array(adminCopilotTurnSchema)
    .min(1)
    .max(40)
    .refine((m) => m[m.length - 1]?.role === "user", "El último mensaje debe ser una pregunta"),
  /** Pantalla desde la que pregunta (ruta y query), para entender «aquí». */
  path: z.string().max(300).optional(),
  /** El chat que tiene abierto en la bandeja, para entender «este cliente». Se comprueba su alcance al leerlo. */
  conversationId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
  /** Zona horaria del navegador: las horas se le dicen en la suya. */
  timeZone: z.string().max(64).optional(),
  /** La pregunta se hizo hablando: la respuesta trae además lo que hay que decir en voz alta (`speech`). */
  spoken: z.boolean().optional(),
});
export type AdminCopilotRequest = z.infer<typeof adminCopilotRequestSchema>;

export interface AdminCopilotReply {
  reply: string;
  /** Lo que consultó para responder (documentos y datos de la cuenta), para mostrarlo. */
  consulted: string[];
  provider: string;
  model: string;
  /** Lo que propone hacer: la app lo enseña en una tarjeta y la persona lo confirma. */
  actions?: CopilotProposal[];
  /** Cuando duda entre varios (dos clientes con el mismo nombre): las opciones, para elegir con un toque. */
  choices?: CopilotChoice[];
  /** Solo si la pregunta fue hablada: la respuesta en corto y sin formato, para decirla en voz alta. */
  speech?: string;
}

// ── Copiloto: hablarle y que responda con voz ────────────────
// Hablarle es dictar: el audio se pasa a texto y se pregunta como siempre. La
// respuesta hablada es un resumen corto de lo que ya está en pantalla; lo que
// propone hacer se sigue confirmando con el botón, nunca con la voz.
/** Cuánto puede durar un pedido hablado. */
export const COPILOT_VOICE_MAX_SECONDS = 60;
export const COPILOT_VOICE_MAX_BYTES = 6 * 1024 * 1024;
/** Lo más largo que dice en voz alta: una o dos frases (unos 15 segundos). El resto se lee. */
export const COPILOT_SPEECH_MAX_CHARS = 240;

export interface CopilotTranscript {
  text: string;
}

export const copilotSpeakSchema = z.object({ text: z.string().trim().min(1).max(COPILOT_SPEECH_MAX_CHARS + 60) });
export type CopilotSpeakInput = z.infer<typeof copilotSpeakSchema>;

/** El audio de una respuesta, listo para sonar. */
export interface CopilotSpeech {
  /** WAV en base64. */
  audio: string;
  mime: "audio/wav";
}

// ── Copiloto: lo que propone hacer ────────────────────────────
// El modelo nunca cambia nada: prepara la acción (ya resuelta a ids y
// comprobada con los permisos de quien pregunta) y la app la enseña con un
// botón. Al confirmar, el navegador devuelve la acción tal cual y el servidor
// la vuelve a comprobar antes de hacerla: lo que viaja no es de fiar.
const refId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const tagName = z.string().trim().min(1).max(60);

export const COPILOT_ACTION_TYPES = [
  "move_deal",
  "create_deal",
  "assign_chat",
  "tag_contact",
  "add_note",
  "save_draft",
  "book",
] as const;
export type CopilotActionType = (typeof COPILOT_ACTION_TYPES)[number];

/** Cuántas acciones caben en una propuesta (una pregunta). */
export const COPILOT_MAX_ACTIONS = 20;

export const copilotActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("move_deal"),
    dealId: refId,
    stageId: refId,
    /** Solo al mover a una etapa de perdido. */
    lostReason: z.string().trim().max(120).nullable().optional(),
  }),
  z.object({
    type: z.literal("create_deal"),
    contactId: refId,
    title: z.string().trim().min(1).max(160),
    value: z.number().nonnegative().max(1e12).optional(),
    /** Sin etapa: la primera del embudo predeterminado. */
    stageId: refId.optional(),
  }),
  z.object({
    type: z.literal("assign_chat"),
    conversationId: refId,
    /** null = dejarlo sin asignar. */
    userId: refId.nullable(),
  }),
  z.object({
    type: z.literal("tag_contact"),
    contactId: refId,
    add: z.array(tagName).max(10).default([]),
    remove: z.array(tagName).max(10).default([]),
  }),
  z.object({
    type: z.literal("add_note"),
    conversationId: refId,
    body: z.string().trim().min(1).max(2000),
  }),
  z.object({
    type: z.literal("save_draft"),
    conversationId: refId,
    text: z.string().trim().min(1).max(REPLY_DRAFT_MAX),
  }),
  z.object({
    type: z.literal("book"),
    contactId: refId,
    serviceId: refId,
    /** Sin persona: la primera libre a esa hora. */
    userId: refId.nullable().optional(),
    startAt: z.string().datetime({ offset: true }),
    conversationId: refId.nullable().optional(),
  }),
]);
export type CopilotAction = z.infer<typeof copilotActionSchema>;

/** Una acción tal como se le enseña a la persona antes de confirmarla. */
export interface CopilotProposal {
  /** Lo que se ejecuta si confirma. */
  action: CopilotAction;
  /** De quién o de qué se trata: «Carlos Ruiz · Curso Excel». */
  subject: string;
  /** El cambio a la vista, antes → después. `null` es «nada» (sin asignar). */
  from?: string | null;
  to?: string | null;
  /** El texto que quedará guardado (una nota, un borrador). */
  text?: string;
  /** Un dato que conviene ver antes de confirmar («reemplaza el borrador que había»). */
  detail?: string;
  /** Algo que pasa al hacerlo y no se deshace: una automatización, un aviso al cliente. */
  warning?: string;
  /** Dónde verlo después: la ruta del chat. */
  link?: string;
}

/** Una opción cuando el copiloto duda: lo que se ve y lo que se le responde al tocarla. */
export interface CopilotChoice {
  label: string;
  hint?: string;
  send: string;
}

export const copilotRunActionSchema = z.object({ action: copilotActionSchema });
export type CopilotRunActionInput = z.infer<typeof copilotRunActionSchema>;

/** Cuánto dura el «Deshacer» de una acción confirmada. */
export const COPILOT_UNDO_SECONDS = 120;

export interface CopilotActionResult {
  ok: true;
  /** Con qué deshacerla; null si no tiene vuelta atrás (ya avisó al cliente o arrancó una automatización). */
  undo: string | null;
  /** Hasta cuándo vale `undo`. */
  undoUntil: string | null;
}

export const copilotUndoSchema = z.object({ token: z.string().min(16).max(16_000) });
export type CopilotUndoInput = z.infer<typeof copilotUndoSchema>;

// ── Memoria del cliente ───────────────────────────────────────
export const contactMemorySchema = z.object({
  summary: z.string().nullable(),
  facts: z.array(z.string()),
  updatedAt: z.string().nullable(),
});
export type ContactMemory = z.infer<typeof contactMemorySchema>;

// ── Preguntas sin respuesta (huecos del conocimiento) ─────────
export const knowledgeSuggestionStatuses = ["pending", "accepted", "dismissed"] as const;
export const knowledgeSuggestionSchema = z.object({
  id: z.string(),
  question: z.string(),
  answer: z.string(),
  occurrences: z.number(),
  conversationIds: z.array(z.string()),
  status: z.enum(knowledgeSuggestionStatuses),
  createdAt: z.string(),
});
export type KnowledgeSuggestionDto = z.infer<typeof knowledgeSuggestionSchema>;

export const acceptKnowledgeSuggestionSchema = z.object({
  question: z.string().trim().min(3).max(300),
  answer: z.string().trim().min(3).max(4000),
});
export type AcceptKnowledgeSuggestionInput = z.infer<typeof acceptKnowledgeSuggestionSchema>;

export interface AnalyzeKnowledgeResult {
  analyzed: number;
  created: number;
}

// ── Importar una web al conocimiento ──────────────────────────
export const importUrlSchema = z.object({
  url: z.string().trim().url("Escribe una dirección completa (https://…)").max(2000),
  /** Seguir los enlaces del mismo sitio (hasta 15 páginas). */
  crawl: z.boolean().default(false),
});
export type ImportUrlInput = z.infer<typeof importUrlSchema>;
export interface ImportUrlResult {
  imported: { title: string; url: string; chunks: number }[];
  skipped: { url: string; reason: string }[];
}

// ── Estado del índice del conocimiento ────────────────────────
export interface KnowledgeIndexStatus {
  /** Con qué se calculan los embeddings ahora: voyage | openai | fake. */
  embedder: string;
  docs: number;
  /** Documentos indexados con otro embedder: hay que reindexarlos. */
  stale: number;
}
