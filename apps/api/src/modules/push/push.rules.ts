import { effectivePermissions, effectivePushPrefs, type PushNoticeKind } from "@crm/shared";
import type { PushMessage } from "./fcm.sender";

/**
 * A quién se le avisa de qué, y con qué texto. Sin base de datos: lo que entra
 * son los datos ya leídos.
 */

export interface NoticeConversation {
  id: string;
  assignedAgentId: string | null;
  /** La fuente del contacto: quien solo atiende ciertas fuentes solo recibe las suyas. */
  sourceId: string | null;
  /** La IA lo está atendiendo sola en este momento. */
  aiAlone: boolean;
}

export interface NoticeUser {
  id: string;
  role: string;
  isActive: boolean;
  permissions: unknown;
  pushPrefs: unknown;
  sourceIds: string[];
}

/** «Responde sola» y nadie la ha pausado: la IA atiende ese chat sin una persona. */
export function aiAnswersAlone(convo: { aiMode: string; aiPausedUntil: Date | null }, now = new Date()): boolean {
  return convo.aiMode === "AUTOPILOT" && (!convo.aiPausedUntil || convo.aiPausedUntil <= now);
}

/**
 * ¿Le toca este aviso a esta persona?
 *
 *  - Tiene que quererlo (sus preferencias).
 *  - Si la IA atiende sola el chat, «chat nuevo» y «un cliente responde» no
 *    suenan salvo que lo haya pedido. Cuando la IA le pasa el chat, sí.
 *  - Un chat con responsable solo avisa a su responsable.
 *  - Un chat sin responsable avisa a quien lo puede ver: todos, o quien atiende
 *    esa fuente. Quien solo ve «sus» chats no recibe los que no son de nadie.
 */
export function wantsNotice(user: NoticeUser, kind: PushNoticeKind, convo: NoticeConversation): boolean {
  if (!user.isActive) return false;
  const prefs = effectivePushPrefs(user.pushPrefs);
  if (!prefs[kind]) return false;
  if (kind !== "handoff" && convo.aiAlone && !prefs.aiChats) return false;
  if (convo.assignedAgentId) return convo.assignedAgentId === user.id;
  const scope = effectivePermissions(user.role, user.permissions).scope;
  if (scope === "all") return true;
  if (scope === "sources") return !!convo.sourceId && user.sourceIds.includes(convo.sourceId);
  return false;
}

export type NoticeLocale = "es" | "en";

/** El idioma del celular; lo que no sea inglés se escribe en español. */
export function noticeLocale(deviceLocale: string | null | undefined): NoticeLocale {
  return deviceLocale?.trim().toLowerCase().startsWith("en") ? "en" : "es";
}

const TEXT = {
  es: {
    newChat: (preview: string) => `Chat nuevo: ${preview}`,
    handoff: (reason: string) => (reason ? `La IA te pasó este chat: ${reason}` : "La IA te pasó este chat"),
    testTitle: "Driony",
    testBody: "Los avisos funcionan en este celular.",
  },
  en: {
    newChat: (preview: string) => `New chat: ${preview}`,
    handoff: (reason: string) => (reason ? `The AI handed you this chat: ${reason}` : "The AI handed you this chat"),
    testTitle: "Driony",
    testBody: "Notifications work on this phone.",
  },
} as const;

const MAX_BODY = 180;
const clip = (text: string, max = MAX_BODY): string => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
};

export interface NoticeInput {
  kind: PushNoticeKind;
  conversationId: string;
  contactName: string;
  /** Lo que escribió el cliente, o el motivo por el que la IA pasa el chat. */
  text: string;
}

/** El aviso de un chat: el nombre de quien escribe arriba y lo que dijo debajo, como en WhatsApp. */
export function chatNotice(input: NoticeInput, locale: NoticeLocale): PushMessage {
  const t = TEXT[locale];
  const text = clip(input.text);
  const body = input.kind === "handoff" ? t.handoff(text) : input.kind === "newChat" ? t.newChat(text) : text;
  return {
    title: clip(input.contactName, 80) || "Driony",
    body: clip(body),
    // La app abre esa dirección dentro de la empresa donde está la sesión.
    data: { kind: input.kind, conversationId: input.conversationId, path: `/?c=${input.conversationId}` },
    tag: `chat-${input.conversationId}`,
  };
}

export function testNotice(locale: NoticeLocale): PushMessage {
  const t = TEXT[locale];
  return { title: t.testTitle, body: t.testBody, data: { kind: "test", path: "/" }, tag: "driony-test" };
}
