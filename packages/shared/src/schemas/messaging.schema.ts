import { z } from "zod";
import { phoneField } from "./contact.schema.js";
import { templateFillSchema } from "./template.schema.js";
import { readAdReferral } from "../attribution.js";
import {
  AiMode,
  ConversationStatus,
  MessageAuthor,
  MessageDirection,
  MessageStatus,
  MessageType,
} from "../enums.js";

// ── Enviar mensaje saliente ─────────────────────────────────
export const sendMessageSchema = z
  .object({
    conversationId: z.string(),
    type: z
      .enum([MessageType.TEXT, MessageType.IMAGE, MessageType.DOCUMENT, MessageType.VIDEO, MessageType.AUDIO])
      .default(MessageType.TEXT),
    text: z.string().max(4096).optional(),
    mediaUrl: z.string().url().optional(),
    caption: z.string().max(1024).optional(),
    // Id de NUESTRO mensaje citado; se traduce al waMessageId para Meta.
    replyToId: z.string().optional(),
  })
  .refine(
    (v) => (v.type === MessageType.TEXT ? !!v.text : !!v.mediaUrl),
    "Texto requerido para TEXT; mediaUrl requerido para un adjunto",
  );
export type SendMessageInput = z.infer<typeof sendMessageSchema>;

// ── Mensaje con botones (interactivo, sin plantilla) ────────
// Solo dentro de la ventana de 24h, pero no necesita aprobación de Meta.
// Meta admite como máximo 3 botones de 20 caracteres.
export const interactiveButtonSchema = z.object({
  id: z.string().max(256).optional(),
  title: z.string().min(1).max(20),
});
export type InteractiveButtonInput = z.infer<typeof interactiveButtonSchema>;

/**
 * Mensaje interactivo (solo dentro de la ventana de 24 h): botones (con
 * encabezado de texto o multimedia), lista de opciones o carrusel.
 */
export const sendInteractiveSchema = z
  .object({
    conversationId: z.string(),
    body: z.string().min(1).max(4096),
    header: z.string().max(60).optional(),
    /** Encabezado de los botones: imagen, video o documento ("storage://…" o URL). */
    headerMedia: z
      .object({ kind: z.enum(["IMAGE", "VIDEO", "DOCUMENT"]), mediaUrl: z.string().min(1), fileName: z.string().optional() })
      .optional(),
    footer: z.string().max(60).optional(),
    buttons: z.array(interactiveButtonSchema).max(3).default([]),
    list: z
      .object({
        button: z.string().min(1).max(20),
        rows: z
          .array(z.object({ id: z.string().min(1).max(200), title: z.string().min(1).max(24), description: z.string().max(72).optional() }))
          .min(1)
          .max(10),
      })
      .optional(),
    carousel: z
      .object({
        cards: z
          .array(
            z.object({
              id: z.string().min(1).max(256),
              kind: z.enum(["IMAGE", "VIDEO"]),
              mediaUrl: z.string().min(1),
              body: z.string().max(160).optional(),
              button: z.object({ title: z.string().min(1).max(20), url: z.string().url().optional() }),
            }),
          )
          .min(2)
          .max(10),
      })
      .optional(),
  })
  .refine((v) => v.buttons.length > 0 || !!v.list || !!v.carousel, "Faltan los botones, la lista o el carrusel");
export type SendInteractiveInput = z.infer<typeof sendInteractiveSchema>;

// ── Enviar una plantilla a una conversación ─────────────────
export const sendTemplateMessageSchema = z.object({
  conversationId: z.string(),
  templateId: z.string(),
  fill: templateFillSchema.default({ body: [], urlButtons: [] }),
});
export type SendTemplateMessageInput = z.infer<typeof sendTemplateMessageSchema>;

// ── Simular un mensaje entrante (solo dev) ──────────────────
export const simulateInboundSchema = z
  .object({
    // Normalizado igual que la entrada real de Meta, para que simular no cree
    // contactos con un formato distinto al de producción.
    phone: phoneField,
    name: z.string().optional(),
    text: z.string().optional(),
    /** Imagen adjunta: URL http(s) o data:image/...;base64,… (como si el cliente la mandara). */
    image: z.string().max(5_000_000).optional(),
    /** Como si viniera de un anuncio Click to WhatsApp (los campos de Meta, en su forma). */
    referral: z
      .object({
        source_id: z.string().max(64),
        headline: z.string().max(300).optional(),
        body: z.string().max(1000).optional(),
        source_url: z.string().max(1000).optional(),
      })
      .optional(),
  })
  .refine((b) => (b.text ?? "").trim() || b.image, { message: "Indica text o image" });
export type SimulateInboundInput = z.infer<typeof simulateInboundSchema>;

// ── DTOs de salida ──────────────────────────────────────────
/**
 * El anuncio de Meta que trajo un mensaje o una conversación, para pintarlo
 * (sin el ctwa_clid, que solo usa el servidor para las conversiones).
 */
export const adSummarySchema = z.object({
  /** Id del anuncio (o de la publicación si sourceType es "post"). */
  sourceId: z.string().nullable(),
  sourceType: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  headline: z.string().nullable(),
  body: z.string().nullable(),
  mediaType: z.string().nullable(),
  imageUrl: z.string().nullable(),
  thumbnailUrl: z.string().nullable(),
  /** El saludo automático que el anuncio le mostró en WhatsApp antes de escribir. */
  welcomeMessage: z.string().nullable(),
});
export type AdSummary = z.infer<typeof adSummarySchema>;

/** Del referral guardado a lo que se pinta; null si no vino de un anuncio. */
export function adSummaryOf(raw: unknown): AdSummary | null {
  const r = readAdReferral(raw);
  if (!r) return null;
  return {
    sourceId: r.sourceId,
    sourceType: r.sourceType,
    sourceUrl: r.sourceUrl,
    headline: r.headline,
    body: r.body,
    mediaType: r.mediaType,
    imageUrl: r.imageUrl,
    thumbnailUrl: r.thumbnailUrl,
    welcomeMessage: r.welcomeMessage,
  };
}

export const messageDtoSchema = z.object({
  id: z.string(),
  direction: z.nativeEnum(MessageDirection),
  type: z.nativeEnum(MessageType),
  author: z.nativeEnum(MessageAuthor),
  content: z.string().nullable(),
  mediaUrl: z.string().nullable(),
  /** Qué es el archivo de una plantilla (su tipo es TEMPLATE, no IMAGE). */
  mediaKind: z.enum(["IMAGE", "VIDEO", "DOCUMENT"]).nullable().optional(),
  /** Cuándo se borró el adjunto por la retención del plan (el texto se conserva). */
  mediaPurgedAt: z.string().nullable().optional(),
  /** Transcripción del audio o descripción de la imagen/sticker, si la IA ya lo leyó. */
  transcript: z.string().nullable().optional(),
  /** Lo que explica Driony de un mensaje sin texto escrito; no lo escribió el contacto. */
  note: z.string().nullable().optional(),
  reaction: z.string().nullable(),
  status: z.nativeEnum(MessageStatus),
  /** Por qué no se pudo enviar o entregar (solo si falló). */
  failedReason: z.string().nullable().optional(),
  createdAt: z.string(),
  /** Botones enviados con el mensaje (interactivo), para pintarlos en el hilo. */
  buttons: z.array(z.object({ id: z.string(), title: z.string() })).nullable(),
  /** Anuncio Click-to-WhatsApp que trajo este mensaje (el primero tras el clic). */
  ad: adSummarySchema.nullable().optional(),
  /** La respuesta de la IA que lo escribió: para «¿Por qué respondió esto?». */
  aiRunId: z.string().nullable().optional(),
  // Mensaje citado, aplanado a lo justo para pintar la cita sin otra consulta.
  replyTo: z
    .object({
      id: z.string(),
      content: z.string().nullable(),
      note: z.string().nullable().optional(),
      type: z.nativeEnum(MessageType),
      direction: z.nativeEnum(MessageDirection),
    })
    .nullable(),
});
export type MessageDto = z.infer<typeof messageDtoSchema>;

/**
 * Una conversación anterior del mismo cliente. Cerrar un chat no borra nada:
 * si el cliente vuelve a escribir se abre otra conversación, y esta es la que
 * quedó atrás. Se enseña encima del chat actual, solo para leer.
 */
export const earlierConversationSchema = z.object({
  id: z.string(),
  status: z.nativeEnum(ConversationStatus),
  startedAt: z.string(),
  lastMessageAt: z.string().nullable(),
  /** Quién la atendía (null = nadie asignado). */
  agentName: z.string().nullable(),
  messageCount: z.number(),
  /** Vacío en el resumen; al pedirla completa, sus últimos mensajes en orden. */
  messages: z.array(messageDtoSchema),
});
export type EarlierConversation = z.infer<typeof earlierConversationSchema>;

// Reaccionar a un mensaje (emoji vacío = quitar la reacción).
export const reactMessageSchema = z.object({
  messageId: z.string(),
  emoji: z.string().max(8),
});
export type ReactMessageInput = z.infer<typeof reactMessageSchema>;

/**
 * Por dónde va una conversación: un número de WhatsApp, o la página de Facebook
 * conectada (Messenger) o su cuenta de Instagram.
 */
/** «support»: el chat de soporte de la app, en la Bandeja de la cuenta que lo atiende (2026-12-16). */
export const channelKinds = ["whatsapp", "messenger", "instagram", "tiktok", "support"] as const;
export type ChannelKind = (typeof channelKinds)[number];
export const CHANNEL_KIND_LABEL: Record<ChannelKind, string> = {
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  instagram: "Instagram",
  tiktok: "TikTok",
  support: "Soporte",
};
/** Messenger e Instagram dejan a una persona responder hasta 7 días; TikTok y WhatsApp no. */
export function supportsHumanAgent(kind: ChannelKind | string | null | undefined): boolean {
  return kind === "messenger" || kind === "instagram";
}
/**
 * Messenger e Instagram: pasadas las 24 h no hay plantillas, pero una persona
 * puede seguir contestando (etiqueta de agente humano) hasta 7 días después del
 * último mensaje del cliente.
 */
export const HUMAN_AGENT_DAYS = 7;

/** Si aún se puede responder como agente humano, dada la ventana de 24 h (que cuenta desde el último mensaje del cliente). */
export function humanAgentOpen(windowExpiresAt: string | Date | null | undefined, now = Date.now()): boolean {
  if (!windowExpiresAt) return false;
  const closes = new Date(windowExpiresAt).getTime() + (HUMAN_AGENT_DAYS - 1) * 86_400_000;
  return closes > now;
}

export const assignedAgentSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
});

export const conversationDtoSchema = z.object({
  id: z.string(),
  status: z.nativeEnum(ConversationStatus),
  contact: z.object({
    id: z.string(),
    // El número o, si escribe con usuario de WhatsApp sin compartirlo, su identificador (ver phoneLabel).
    phone: z.string(),
    name: z.string().nullable(),
    /** Su usuario de WhatsApp («tienda.ana»), si tiene. */
    waUsername: z.string().nullable().default(null),
    tags: z
      .array(z.object({ name: z.string(), color: z.string().nullable() }))
      .default([]),
    source: z
      .object({
        id: z.string(),
        name: z.string(),
        color: z.string().nullable(),
        /** Automática de una vía de entrada (whatsapp, ad, form…); null = la creó la empresa. */
        kind: z.string().nullable().default(null),
      })
      .nullable()
      .default(null),
    /** El formulario de Meta que llenó (su nombre); null = no llegó por un formulario. */
    form: z.string().nullable().default(null),
  }),
  assignedAgent: assignedAgentSchema.nullable(),
  // Canal por el que entró la conversación: el número de WhatsApp (multi-número),
  // o la página de Facebook (Messenger) o su Instagram.
  channel: z
    .object({
      id: z.string(),
      kind: z.enum(channelKinds).default("whatsapp"),
      label: z.string().nullable(),
      displayPhoneNumber: z.string().nullable(),
    })
    .nullable(),
  aiMode: z.nativeEnum(AiMode),
  aiPaused: z.boolean(),
  // El contacto escribió y aún no le respondemos (pendiente de responder).
  awaitingReply: z.boolean(),
  // Seguimiento automático del agente: qué toque toca (0 = el primero; -1 =
  // cancelado hasta que el cliente escriba) y cuándo se envía (null = ninguno).
  followUpStep: z.number().default(0),
  followUpDueAt: z.string().nullable().default(null),
  // Alguien del equipo activó el seguimiento en este chat: corre aunque lo
  // lleve una persona, hasta que se cancele.
  followUpManual: z.boolean().default(false),
  // El último anuncio por el que llegó a esta conversación (null = no vino de uno).
  ad: adSummarySchema.nullable().default(null),
  // La IA pasó el chat a una persona (null = nadie lo pasó o ya se atendió).
  handoffAt: z.string().nullable().default(null),
  handoffReason: z.string().nullable().default(null),
  windowExpiresAt: z.string().nullable(),
  windowOpen: z.boolean(),
  // Lo último que se envió, sea de quien sea, y lo último que escribió el cliente.
  lastMessageAt: z.string().nullable(),
  lastInboundAt: z.string().nullable().optional(),
  // Mensajes del contacto desde la última vez que alguien abrió el chat.
  unreadCount: z.number().default(0),
  // El último mensaje, para la vista previa de la fila (solo en el listado).
  lastMessage: z
    .object({
      direction: z.nativeEnum(MessageDirection),
      type: z.nativeEnum(MessageType),
      author: z.nativeEnum(MessageAuthor),
      text: z.string().nullable(),
      at: z.string(),
    })
    .nullable()
    .default(null),
  // Un asistente de IA dejó un borrador de respuesta en este chat (solo en el listado).
  hasDraft: z.boolean().default(false),
});
export type ConversationDto = z.infer<typeof conversationDtoSchema>;

/**
 * El borrador de respuesta que dejó un asistente de IA (por el servidor MCP)
 * para que una persona lo revise y lo envíe. No es un mensaje: el cliente no lo ve.
 */
export const replyDraftSchema = z.object({
  text: z.string(),
  /** Quién lo dejó: el nombre de la clave del asistente. */
  by: z.string(),
  createdAt: z.string(),
});
export type ReplyDraftDto = z.infer<typeof replyDraftSchema>;

/** Lo más largo que puede ser un borrador: lo que cabe en un mensaje de WhatsApp. */
export const REPLY_DRAFT_MAX = 4000;

export const setAiModeSchema = z.object({
  mode: z.nativeEnum(AiMode),
});
export type SetAiModeInput = z.infer<typeof setAiModeSchema>;

// ── Filtros de la bandeja ───────────────────────────────────
// «handoff» = la IA lo pasó a una persona y nadie lo atendió todavía.
export const conversationFilter = ["all", "unassigned", "mine", "handoff"] as const;
export type ConversationFilter = (typeof conversationFilter)[number];

// Filtro por estado de respuesta: pendientes vs ya respondidas.
export const replyFilter = ["all", "pending", "replied"] as const;
export type ReplyFilter = (typeof replyFilter)[number];

/** Valor especial de los filtros: "sin etiqueta", "sin fuente", "sin asignar". */
export const FILTER_NONE = "__none__";

/** Chats por tanda en la bandeja: al llegar al final de la lista se piden los siguientes. */
export const CONVERSATION_PAGE = 100;

/**
 * Dónde sigue la lista de la bandeja: la fecha del último mensaje y el id del
 * último chat de la tanda anterior (la bandeja va del más reciente al más
 * antiguo, y los chats sin mensajes al final). Se sigue por fecha y no por
 * posición: si entra un mensaje mientras alguien baja, la lista se mueve, y por
 * posición saldrían chats repetidos o se saltaría alguno.
 */
export function conversationCursor(c: { lastMessageAt: string | null; id: string }): string {
  return `${c.lastMessageAt ?? ""}_${c.id}`;
}

export function parseConversationCursor(raw: string): { at: Date | null; id: string } | null {
  const i = raw.indexOf("_");
  if (i < 0) return null;
  const id = raw.slice(i + 1);
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return null;
  const iso = raw.slice(0, i);
  if (!iso) return { at: null, id };
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : { at, id };
}

export const conversationsQuerySchema = z.object({
  filter: z.enum(conversationFilter).default("all"),
  reply: z.enum(replyFilter).default("all"),
  status: z.nativeEnum(ConversationStatus).optional(),
  // Filtros avanzados. Se aplican en el servidor: la lista llega por tandas de
  // 100 y filtrar después de cortar perdería conversaciones.
  tags: z.array(z.string().min(1)).max(20).optional(), // todas deben estar; FILTER_NONE = ninguna
  sourceId: z.string().optional(), // FILTER_NONE = sin fuente
  agentId: z.string().optional(), // FILTER_NONE = sin asignar
  channelId: z.string().optional(),
  from: z.string().datetime().optional(), // último mensaje desde
  to: z.string().datetime().optional(), // último mensaje hasta
  q: z.string().max(80).optional(), // nombre o teléfono del contacto
  // Etapa del embudo de una oportunidad en curso del contacto; FILTER_NONE = sin ninguna en curso.
  stageId: z.string().optional(),
  // La tanda siguiente: los chats que van después de este (ver conversationCursor).
  before: z
    .string()
    .max(120)
    .refine((s) => parseConversationCursor(s) !== null)
    .optional(),
});
export type ConversationsQuery = z.infer<typeof conversationsQuerySchema>;

// ── Acciones sobre la conversación ──────────────────────────
export const assignConversationSchema = z.object({
  agentId: z.string().nullable(), // null = liberar
});
export type AssignConversationInput = z.infer<typeof assignConversationSchema>;

export const setStatusSchema = z.object({
  status: z.nativeEnum(ConversationStatus),
});
export type SetStatusInput = z.infer<typeof setStatusSchema>;

// ── Notas internas ──────────────────────────────────────────
export const createNoteSchema = z.object({
  body: z.string().min(1).max(2000),
});
export type CreateNoteInput = z.infer<typeof createNoteSchema>;

export const noteDtoSchema = z.object({
  id: z.string(),
  body: z.string(),
  author: z.object({ id: z.string(), name: z.string().nullable() }),
  createdAt: z.string(),
});
export type NoteDto = z.infer<typeof noteDtoSchema>;

// ── Agentes (para asignación) ───────────────────────────────
export const agentDtoSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  email: z.string(),
});
export type AgentDto = z.infer<typeof agentDtoSchema>;

/** Mensajes sin leer en toda la bandeja. */
export interface UnreadCount {
  unread: number;
  conversations: number;
}
