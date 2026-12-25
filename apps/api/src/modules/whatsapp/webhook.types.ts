import { explainWhatsappError, MessageStatus, MessageType, normalizePhone } from "@crm/shared";
import { readMetaMessage, type MetaContent } from "./meta-message-content";

// ── Payloads de los jobs de la cola inbound ──────────────────
export interface InboundMessageJob {
  kind: "message";
  /** Su número o, si escribe con usuario de WhatsApp sin compartirlo, su identificador. */
  from: string;
  name?: string;
  /** Identificador de usuario de WhatsApp (BSUID): llega siempre, con o sin número. */
  waUserId?: string;
  /** Su usuario de WhatsApp («tienda.ana»), si tiene. */
  username?: string;
  waMessageId: string;
  type: MessageType;
  text?: string;
  /** Lo que explica Driony si no hay texto escrito (ver meta-message-content). */
  note?: string;
  /** Respuestas de un formulario de WhatsApp tal cual (response_json), para escribirlas con sus preguntas. */
  formResponse?: string;
  mediaId?: string;
  /** Medio ya guardado en el almacén (simulador de desarrollo): no hay nada que descargar de Meta. */
  mediaUrl?: string;
  /** Identificador del botón que pulsó el contacto (plantilla o interactivo). */
  buttonPayload?: string;
  // Anuncio que originó la conversación (solo en el primer mensaje).
  referral?: MetaReferral;
  /** waMessageId citado por el cliente, si respondió a un mensaje. */
  replyToWaMessageId?: string;
  // phone_number_id del número que recibió el mensaje (multi-número).
  channelPhoneNumberId?: string;
  /** Cuándo lo envió el cliente (el `timestamp` de Meta), en ms. */
  timestampMs?: number;
}

export interface InboundStatusJob {
  kind: "status";
  waMessageId: string;
  status: MessageStatus;
  channelPhoneNumberId?: string;
  /** Motivo del fallo, ya explicado (solo en «failed»). */
  errorReason?: string;
}

// Coexistencia: mensaje que el negocio envió DESDE la app de WhatsApp del
// celular. Meta lo reporta como "echo" para que el CRM se mantenga en sync.
export interface InboundEchoJob {
  kind: "echo";
  to: string; // teléfono del cliente (destinatario), o su identificador de usuario
  toUserId?: string;
  waMessageId: string;
  type: MessageType;
  text?: string;
  note?: string;
  channelPhoneNumberId?: string;
  /** Cuándo lo envió el negocio (el `timestamp` de Meta), en ms. */
  timestampMs?: number;
}

// Coexistencia: el negocio editó o borró desde el celular un mensaje ya enviado.
// No es un mensaje nuevo: cambia el original, y ni pausa la IA ni cuenta como respuesta.
export interface InboundEchoChangeJob {
  kind: "echo_change";
  change: "edit" | "revoke";
  originalWaMessageId: string;
  /** El texto nuevo, si la edición lo trae. */
  text?: string;
  channelPhoneNumberId?: string;
}

// Reacción (emoji) de un contacto sobre un mensaje. Emoji vacío = se quitó.
export interface InboundReactionJob {
  kind: "reaction";
  targetWaMessageId: string;
  emoji: string;
  channelPhoneNumberId?: string;
}

// Coexistencia: un mensaje del historial importado al conectar el número.
export interface InboundHistoryJob {
  kind: "history";
  customerWaId: string; // hilo (teléfono del cliente)
  fromCustomer: boolean; // true = entrante; false = saliente (desde la app)
  waMessageId: string;
  type: MessageType;
  text?: string;
  note?: string;
  timestampMs: number;
  channelPhoneNumberId?: string;
}

// Coexistencia: sincronización de contactos y etiquetas de la app.
export interface StateSyncItem {
  kind: "contact" | "label" | "association";
  action: "add" | "remove";
  phone?: string;
  name?: string;
  labelId?: string;
  labelName?: string;
  labelColor?: string;
}
export interface InboundStateSyncJob {
  kind: "state_sync";
  items: StateSyncItem[];
  channelPhoneNumberId?: string;
}

// Meta aprobó, rechazó o pausó una plantilla (field
// message_template_status_update).
// El cliente cambió de número y, sin poder compartirlo, Meta le dio otro
// identificador de usuario: el contacto pasa al nuevo.
export interface InboundUserIdChangeJob {
  kind: "user_id_change";
  previousUserId: string;
  userId: string;
  channelPhoneNumberId?: string;
}

// Una cuenta aceptó las condiciones de la API de mensajes de marketing
// (field account_update, evento MM_LITE_TERMS_SIGNED).
export interface InboundMarketingTermsJob {
  kind: "marketing_terms";
  channelPhoneNumberId?: string;
  wabaId: string;
}

export interface InboundTemplateStatusJob {
  kind: "template_status";
  // Sin esto el worker no sabe de qué empresa es lo que procesa. Este evento
  // llega a nivel de WABA y NO trae phone_number_id, así que la empresa se
  // resuelve por `wabaId`, que Meta pone en `entry.id`.
  channelPhoneNumberId?: string;
  wabaId?: string;
  waTemplateId?: string;
  name?: string;
  language?: string;
  status: string;
  reason?: string | null;
  category?: string;
}

/**
 * Por dónde entró el evento. Si llegó por la ruta de una empresa
 * (`acme.driony.com/api/v1/webhooks/whatsapp`, su propia app de Meta) lleva
 * su `orgId`, y el worker exige que el número sea de esa empresa: una app
 * ajena, aunque firme bien lo suyo, no puede meter mensajes en otra. Por el
 * webhook de la plataforma no hay `orgId`: la empresa sale del número.
 */
export interface InboundOrigin {
  orgId?: string;
}

export type InboundJob = (
  | InboundMessageJob
  | InboundStatusJob
  | InboundEchoJob
  | InboundEchoChangeJob
  | InboundReactionJob
  | InboundHistoryJob
  | InboundStateSyncJob
  | InboundUserIdChangeJob
  | InboundTemplateStatusJob
  | InboundMarketingTermsJob
) &
  InboundOrigin;

// ── Forma (parcial) del webhook de Meta ──────────────────────
// Usuarios de WhatsApp: si el cliente usa nombre de usuario y Meta no puede
// compartir su número, no vienen `wa_id` ni `from` (ni `to` en los ecos): solo
// su identificador en `user_id` / `from_user_id` / `to_user_id`.
// https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids/
interface MetaContact {
  profile?: { name?: string; username?: string };
  wa_id?: string;
  user_id?: string;
}
// Anuncio Click-to-WhatsApp que originó el mensaje. Meta lo adjunta al mensaje
// que el cliente envía tras tocar el anuncio (texto, medios, ubicación…; no a
// las respuestas de botones), también si el chat ya estaba abierto.
// https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/text
export interface MetaReferral {
  source_url?: string; // enlace corto del anuncio
  source_id?: string; // id del anuncio
  source_type?: string; // ad | post
  headline?: string;
  body?: string;
  media_type?: string; // image | video
  image_url?: string;
  video_url?: string;
  thumbnail_url?: string;
  ctwa_clid?: string; // click id para devolver conversiones (no llega en anuncios de Estados)
  welcome_message?: { text?: string };
  ref?: string; // campo nuevo de Meta, sin documentar
}

interface MetaMessage extends MetaContent {
  from?: string;
  from_user_id?: string;
  id: string;
  /** Segundos desde 1970, como texto. */
  timestamp?: string;
  /** Solo en mensajes que mandó el negocio (historial, ecos). */
  to?: string;
  to_user_id?: string;
  /** Avisos de WhatsApp (cambió de número, de identificador…), no son mensajes del cliente. */
  system?: { type?: string; body?: string; user_id?: string; previous_user_id?: string };
  /** Solo en mensajes del historial importado al conectar (coexistencia). */
  history_context?: { status?: string };
  reaction?: { message_id: string; emoji?: string };
  referral?: MetaReferral;
  // El cliente respondió citando un mensaje nuestro.
  context?: { id?: string; from?: string };
}
interface MetaStatus {
  id: string;
  status: string;
  /** Solo en «failed»: por qué no se entregó. */
  errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[];
}
// Echo de coexistencia: el negocio envió desde la app del celular.
interface MetaMessageEcho extends MetaContent {
  to?: string;
  to_user_id?: string;
  from?: string;
  id: string;
  timestamp?: string;
  reaction?: { message_id: string; emoji?: string };
  /** Borró desde el celular un mensaje ya enviado. */
  revoke?: { original_message_id?: string };
  /** Editó desde el celular un mensaje ya enviado: `message` es el contenido nuevo. */
  edit?: { original_message_id?: string; message?: MetaContent };
}
// Historial importado (coexistencia).
interface MetaHistoryMessage extends MetaContent {
  id: string;
  from?: string;
  from_user_id?: string;
  to?: string;
  timestamp?: string;
}
interface MetaHistory {
  // Sin número que compartir no viene `id`: el cliente va en `context.user_id`.
  threads?: { id?: string; context?: { wa_id?: string; user_id?: string }; messages?: MetaHistoryMessage[] }[];
}
// Sincronización de estado de la app (coexistencia).
interface MetaStateSync {
  type: string; // contact | label | contact_label_association
  action?: string; // add | remove
  contact?: { full_name?: string; phone_number?: string };
  label?: { id?: string; name?: string; color?: string };
  contact_label_association?: { phone_number?: string; label_id?: string };
}
// Cambio de estado de una plantilla (aprobada, rechazada, pausada…).
interface MetaTemplateStatusValue {
  event?: string;
  message_template_id?: string | number;
  message_template_name?: string;
  message_template_language?: string;
  reason?: string | null;
  new_category?: string;
  /** account_update: la cuenta de la que habla el aviso. */
  waba_info?: { waba_id?: string; owner_business_id?: string };
}
interface MetaValue extends MetaTemplateStatusValue {
  metadata?: { display_phone_number?: string; phone_number_id?: string };
  contacts?: MetaContact[];
  messages?: MetaMessage[];
  statuses?: MetaStatus[];
  message_echoes?: MetaMessageEcho[];
  history?: MetaHistory[];
  state_sync?: MetaStateSync[];
}
export interface MetaWebhookBody {
  entry?: { id?: string; changes?: { field?: string; value?: MetaValue }[] }[];
}

const TYPE_MAP: Record<string, MessageType> = {
  text: MessageType.TEXT,
  image: MessageType.IMAGE,
  document: MessageType.DOCUMENT,
  audio: MessageType.AUDIO,
  video: MessageType.VIDEO,
  sticker: MessageType.STICKER,
  location: MessageType.LOCATION,
};

const STATUS_MAP: Record<string, MessageStatus> = {
  sent: MessageStatus.SENT,
  delivered: MessageStatus.DELIVERED,
  read: MessageStatus.READ,
  failed: MessageStatus.FAILED,
};

/**
 * Convierte un webhook de Meta en una lista plana de jobs para la cola.
 * Los teléfonos se normalizan aquí (Meta manda el `wa_id` sin "+"), para que
 * aguas abajo todo el mundo vea el mismo formato E.164 y no se dupliquen
 * contactos con y sin "+".
 */
export function normalizeWebhook(body: MetaWebhookBody): InboundJob[] {
  const jobs: InboundJob[] = [];
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (!value) continue;

      // Estado de una plantilla: no es un mensaje, llega en su propio field.
      if (change.field === "message_template_status_update" && value.event) {
        jobs.push({
          kind: "template_status",
          wabaId: entry.id,
          waTemplateId: value.message_template_id
            ? String(value.message_template_id)
            : undefined,
          name: value.message_template_name,
          language: value.message_template_language,
          status: value.event,
          reason: value.reason ?? null,
          category: value.new_category,
        });
        continue;
      }

      // Una cuenta aceptó las condiciones de la API de mensajes de marketing.
      // Aquí `entry.id` es el negocio de la plataforma, no la cuenta: va dentro.
      if (change.field === "account_update") {
        const wabaId = value.event === "MM_LITE_TERMS_SIGNED" ? value.waba_info?.waba_id : undefined;
        if (wabaId) jobs.push({ kind: "marketing_terms", wabaId: String(wabaId) });
        continue;
      }

      const channelPhoneNumberId = value.metadata?.phone_number_id;

      // Por número y por identificador de usuario: puede faltar el número.
      const contactBy = new Map<string, MetaContact>();
      for (const c of value.contacts ?? []) {
        if (c.wa_id) contactBy.set(c.wa_id, c);
        if (c.user_id) contactBy.set(c.user_id, c);
      }

      // Solo los del field «messages» son mensajes nuevos. Al conectar un número
      // con coexistencia, Meta manda el historial de 180 días, y los medios de
      // los últimos 14 llegan en un aviso «history» que TAMBIÉN trae una lista
      // `messages`. Tomarlos por nuevos abría un chat por cliente antiguo y el
      // agente les escribía a todos: son pasado y se guardan como historial.
      const live = !change.field || change.field === "messages";
      const businessNumber = (value.metadata?.display_phone_number ?? "").replace(/\D/g, "");
      for (const m of value.messages ?? []) {
        if (!live || m.history_context) {
          // El número del negocio siempre viene; el del cliente, no siempre.
          const fromCustomer = m.from !== businessNumber;
          const customer = fromCustomer ? (m.from ?? m.from_user_id) : (m.to ?? m.to_user_id);
          if (customer && m.type !== "reaction") {
            jobs.push({
              kind: "history",
              customerWaId: normalizePhone(customer),
              fromCustomer,
              waMessageId: m.id,
              type: TYPE_MAP[m.type] ?? MessageType.TEXT,
              ...readMetaMessage(m, fromCustomer ? "customer" : "business"),
              timestampMs: m.timestamp ? Number(m.timestamp) * 1000 : Date.now(),
              channelPhoneNumberId,
            });
          }
          continue;
        }
        // Aviso de WhatsApp (cambió de número, de identificador…): no es algo
        // que escribió el cliente y no debe abrir chat ni despertar al bot.
        if (m.type === "system") {
          const s = m.system;
          const userId = s?.user_id ?? m.from_user_id;
          if (s?.type === "user_changed_user_id" && s.previous_user_id && userId) {
            jobs.push({ kind: "user_id_change", previousUserId: s.previous_user_id, userId, channelPhoneNumberId });
          }
          continue;
        }
        // Reacción: no es un mensaje nuevo, sino un emoji sobre otro mensaje.
        if (m.type === "reaction" && m.reaction) {
          jobs.push({
            kind: "reaction",
          channelPhoneNumberId,
            targetWaMessageId: m.reaction.message_id,
            emoji: m.reaction.emoji ?? "",
          });
          continue;
        }
        // El contacto pulsó un botón: de plantilla (button) o de un mensaje
        // interactivo (interactive). Se guarda como texto + identificador.
        const quick = m.interactive?.quick_reply;
        const reply = m.interactive?.button_reply ?? m.interactive?.list_reply ?? (quick ? { id: quick.id ?? quick.payload } : undefined);
        const buttonPayload = m.button?.payload ?? reply?.id;

        // Su número o, si escribe con usuario de WhatsApp sin compartirlo, su
        // identificador. Sin ninguno de los dos no hay a quién atribuirlo.
        const sender = m.from ?? m.from_user_id;
        if (!sender) continue;
        const contact = contactBy.get(sender) ?? (m.from_user_id ? contactBy.get(m.from_user_id) : undefined);
        const waUserId = m.from_user_id ?? contact?.user_id;
        const username = contact?.profile?.username;

        const type = TYPE_MAP[m.type] ?? MessageType.TEXT;
        jobs.push({
          kind: "message",
          from: normalizePhone(sender),
          name: contact?.profile?.name,
          ...(waUserId ? { waUserId } : {}),
          ...(username ? { username } : {}),
          waMessageId: m.id,
          type,
          ...readMetaMessage(m),
          mediaId: m.image?.id ?? m.document?.id ?? m.audio?.id ?? m.video?.id ?? m.sticker?.id,
          ...(buttonPayload ? { buttonPayload } : {}),
          channelPhoneNumberId,
          ...(m.referral ? { referral: m.referral } : {}),
          ...(m.context?.id ? { replyToWaMessageId: m.context.id } : {}),
          ...(m.timestamp ? { timestampMs: Number(m.timestamp) * 1000 } : {}),
        });
      }

      for (const s of value.statuses ?? []) {
        const status = STATUS_MAP[s.status];
        const err = s.errors?.[0];
        if (status)
          jobs.push({
            kind: "status",
            waMessageId: s.id,
            status,
            channelPhoneNumberId,
            ...(err
              ? { errorReason: explainWhatsappError({ code: err.code, message: err.title ?? err.message, details: err.error_data?.details }) }
              : {}),
          });
      }

      // Coexistencia: mensajes enviados desde la app del celular.
      for (const e of value.message_echoes ?? []) {
        // Editar o borrar cambia un mensaje que ya está; no abre uno nuevo.
        if (e.type === "revoke" || e.type === "edit") {
          const original = e.type === "revoke" ? e.revoke?.original_message_id : e.edit?.original_message_id;
          if (original) {
            const edited = e.edit?.message ? readMetaMessage(e.edit.message, "business").text : undefined;
            jobs.push({
              kind: "echo_change",
              change: e.type,
              originalWaMessageId: original,
              ...(edited ? { text: edited } : {}),
              channelPhoneNumberId,
            });
          }
          continue;
        }
        if (e.type === "reaction" && e.reaction?.message_id) {
          jobs.push({
            kind: "reaction",
            channelPhoneNumberId,
            targetWaMessageId: e.reaction.message_id,
            emoji: e.reaction.emoji ?? "",
          });
          continue;
        }
        const to = e.to ?? e.to_user_id;
        if (!to) continue;
        jobs.push({
          kind: "echo",
          to: normalizePhone(to),
          ...(e.to_user_id ? { toUserId: e.to_user_id } : {}),
          waMessageId: e.id,
          type: TYPE_MAP[e.type] ?? MessageType.TEXT,
          ...readMetaMessage(e, "business"),
          ...(e.timestamp ? { timestampMs: Number(e.timestamp) * 1000 } : {}),
          channelPhoneNumberId,
        });
      }

      // Coexistencia: historial de chats importado al conectar.
      for (const h of value.history ?? []) {
        for (const thread of h.threads ?? []) {
          const customer = thread.id ?? thread.context?.wa_id ?? thread.context?.user_id;
          if (!customer) continue;
          for (const m of thread.messages ?? []) {
            if (m.type === "reaction") continue;
            // Sin `from` es el cliente: el número del negocio siempre viene.
            const fromCustomer = m.from ? m.from === customer : true;
            jobs.push({
              kind: "history",
              customerWaId: normalizePhone(customer),
              fromCustomer,
              waMessageId: m.id,
              type: TYPE_MAP[m.type] ?? MessageType.TEXT,
              ...readMetaMessage(m, fromCustomer ? "customer" : "business"),
              timestampMs: m.timestamp ? Number(m.timestamp) * 1000 : Date.now(),
              channelPhoneNumberId,
            });
          }
        }
      }

      // Coexistencia: sincronización de contactos y etiquetas.
      const syncItems = (value.state_sync ?? [])
        .map((s): StateSyncItem | null => {
          const action = s.action === "remove" ? "remove" : "add";
          if (s.type === "contact" && s.contact?.phone_number) {
            return {
              kind: "contact",
              action,
              phone: normalizePhone(s.contact.phone_number),
              name: s.contact.full_name,
            };
          }
          if (s.type === "label" && s.label?.id) {
            return {
              kind: "label",
              action,
              labelId: s.label.id,
              labelName: s.label.name,
              labelColor: s.label.color,
            };
          }
          if (
            s.type === "contact_label_association" &&
            s.contact_label_association?.phone_number &&
            s.contact_label_association?.label_id
          ) {
            return {
              kind: "association",
              action,
              phone: s.contact_label_association.phone_number,
              labelId: s.contact_label_association.label_id,
            };
          }
          return null;
        })
        .filter((x): x is StateSyncItem => x !== null);
      if (syncItems.length)
        jobs.push({
          kind: "state_sync",
          items: syncItems,
          channelPhoneNumberId,
        });
    }
  }
  return jobs;
}
