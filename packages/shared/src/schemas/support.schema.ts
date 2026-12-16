import { z } from "zod";

/**
 * Chat de soporte dentro de la app (2026-12-16): cada persona de una empresa
 * escribe al equipo de Driony y le responden en el mismo chat. Lo atiende la
 * cuenta de empresa que la consola elige (la de Driony), en su Bandeja, como un
 * canal más («support»). Ver docs/superpowers/specs/2026-12-16-soporte-en-la-app-design.md.
 */

/** Largo máximo de un mensaje del chat de soporte. */
export const SUPPORT_TEXT_MAX = 4000;
/** Cuántos mensajes puede mandar una persona: por minuto y por día. */
export const SUPPORT_LIMITS = { perMinute: 8, perDay: 150 } as const;
/** Cuántos mensajes trae cada página del chat. */
export const SUPPORT_PAGE = 40;
/** El canal de la Bandeja por el que entra el soporte. */
export const SUPPORT_CHANNEL = "support" as const;

export const sendSupportMessageSchema = z.object({
  text: z.string().trim().min(1, "Escribe tu mensaje").max(SUPPORT_TEXT_MAX, `Máximo ${SUPPORT_TEXT_MAX} caracteres`),
});
export type SendSupportMessageInput = z.infer<typeof sendSupportMessageSchema>;

/** in = lo escribió el cliente; out = respondió el equipo. */
export type SupportDirection = "in" | "out";
/** in: pending (aún no llegó al equipo) | delivered | read (el equipo lo vio). out: delivered. */
export type SupportMessageStatus = "pending" | "delivered" | "read";

export interface SupportMessageDto {
  id: string;
  direction: SupportDirection;
  text: string;
  status: SupportMessageStatus;
  createdAt: string;
}

export interface SupportThreadDto {
  /** false si Driony aún no eligió quién atiende: el mensaje se guarda y se entrega después. */
  available: boolean;
  /** Esta empresa es la que atiende el soporte: el chat no se ofrece (se hablaría consigo misma). */
  desk: boolean;
  /** Del más antiguo al más nuevo. */
  messages: SupportMessageDto[];
  /** Hay mensajes anteriores (pedir con `before`). */
  hasMore: boolean;
  /** Respuestas del equipo que la persona aún no vio. */
  unread: number;
}

export interface SupportUnreadDto {
  unread: number;
}

// ── Consola ────────────────────────────────────────────────

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, "Escribe el subdominio de la cuenta, por ejemplo drionycrm");

export const supportSettingsSchema = z.object({
  /** Subdominio de la cuenta que atiende el soporte; null = sin configurar. */
  orgSlug: slug.nullable(),
});
export type SupportSettings = z.infer<typeof supportSettingsSchema>;

export interface PlatformSupportThread {
  threadId: string;
  orgId: string;
  orgName: string;
  orgSlug: string;
  userName: string | null;
  userEmail: string;
  lastText: string;
  lastDirection: SupportDirection;
  lastAt: string;
  /** El último mensaje es del cliente: espera respuesta. */
  awaiting: boolean;
  /** Mensajes del cliente que aún no llegaron a la Bandeja. */
  pending: number;
  /** Quién lo atiende en la Bandeja de la cuenta de soporte. */
  assignee: string | null;
  /** Enlace al chat en la Bandeja de la cuenta de soporte, si ya llegó. */
  inboxUrl: string | null;
}

export interface PlatformSupportOverview {
  settings: {
    orgSlug: string | null;
    /** Nombre de esa cuenta, o null si el subdominio no existe. */
    orgName: string | null;
    /** Dirección de su Bandeja (https://<slug>.<dominio>/). */
    inboxBase: string | null;
  };
  kpis: {
    /** Personas con un chat abierto en la Bandeja de soporte. */
    open: number;
    /** Hilos cuyo último mensaje es del cliente. */
    awaiting: number;
    /** Chats abiertos sin asesor asignado. */
    unassigned: number;
    /** Mensajes de clientes que aún no llegaron a la Bandeja. */
    pending: number;
    /** Mediana de la primera respuesta en los últimos 30 días, en segundos (null sin datos). */
    firstReplySec: number | null;
    /** Mensajes de clientes en los últimos 7 días. */
    inbound7d: number;
  };
  topOrgs: { orgId: string; orgName: string; orgSlug: string; messages: number }[];
  threads: PlatformSupportThread[];
}

export const replyFeedbackSchema = z.object({
  text: z.string().trim().min(1, "Escribe la respuesta").max(SUPPORT_TEXT_MAX),
});
export type ReplyFeedbackInput = z.infer<typeof replyFeedbackSchema>;

/** Resumen de las opiniones con estrellas: este periodo y el anterior. */
export interface PlatformOpinionSummary {
  days: number;
  count: number;
  avg: number | null;
  /** Cuántas de 1, 2, 3, 4 y 5 estrellas (índice 0 = 1 estrella). */
  stars: [number, number, number, number, number];
  prevCount: number;
  prevAvg: number | null;
}

/** El motivo para frenar un mensaje por volumen, o null si puede salir. */
export function supportRateProblem(sent: { lastMinute: number; lastDay: number }): string | null {
  if (sent.lastMinute >= SUPPORT_LIMITS.perMinute) return "Vas muy rápido: espera un minuto y vuelve a escribir.";
  if (sent.lastDay >= SUPPORT_LIMITS.perDay) return "Llegaste al máximo de mensajes de hoy. Te respondemos lo que ya enviaste.";
  return null;
}

/** Mediana en segundos (null si no hay datos). */
export function medianSeconds(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return Math.round(v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2);
}

/**
 * Tiempos de primera respuesta de una conversación: por cada tanda de
 * mensajes del cliente sin responder, lo que tardó la primera respuesta.
 * Los mensajes van en orden de fecha.
 */
export function firstReplyGaps(messages: { direction: SupportDirection; at: Date }[]): number[] {
  const out: number[] = [];
  let waitingSince: Date | null = null;
  for (const m of messages) {
    if (m.direction === "in") waitingSince ??= m.at;
    else if (waitingSince) {
      out.push(Math.max(0, (m.at.getTime() - waitingSince.getTime()) / 1000));
      waitingSince = null;
    }
  }
  return out;
}
