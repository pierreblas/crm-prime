import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import type { ConversationsQuery, EarlierConversation, UnreadCount } from "@crm/shared";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Queue } from "bullmq";
import {
  CONVERSATION_PAGE,
  MessageAuthor,
  MessageDirection,
  MessageStatus,
  MessageType,
  SUPPORT_CHANNEL,
  adReferralLabel,
  adSummaryOf,
  addUtmTouch,
  isMediaHeader,
  mediaName,
  stripMediaName,
  parseUtms,
  phoneVariants,
  isWaUserId,
  isSocialId,
  socialUserId,
  humanAgentOpen,
  parseConversationCursor,
  utmsFromUrl,
  type ChannelKind,
  type AdReferral,
  type Utms,
  type AiMode,
  type ConversationDto,
  type ConversationStatus,
  type MessageDto,
  type NoteDto,
  type ReplyDraftDto,
  type SendInteractiveInput,
  type SendMessageInput,
  type SendTemplateMessageInput,
  type TemplateHeader,
  FILTER_NONE,
} from "@crm/shared";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { findOrOpenConversation } from "../../infra/prisma/contact-lock";
import { FOLLOW_UP_CANCELLED, followUpStepOnInbound } from "../ai/follow-up.rules";
import { downloadFileLink } from "../products/file-link";
import { TenantService } from "../../infra/tenant/tenant.service";
import { currentOrgId } from "../../infra/tenant/tenant.context";
import { QUEUE_OUTBOUND } from "../../infra/queue/queue.constants";
import {
  WHATSAPP_PROVIDER,
  type WhatsAppProvider,
} from "../whatsapp/whatsapp-provider.interface";
import { WhatsappConnectionService } from "../whatsapp/whatsapp-connection.service";
import { WebhookOutService } from "../webhooks-out/webhook-out.service";
import {
  STORAGE_PROVIDER,
  parseStorageRef,
  type StorageProvider,
} from "../../infra/storage/storage.provider";
import type { MetaReferral } from "../whatsapp/webhook.types";
import { fillableOf, headerMediaFor, TemplateFillService } from "../campaigns/template-fill.service";
import { PipelineService } from "../pipeline/pipeline.service";
import { PermissionsService } from "../permissions/permissions.service";
import { fuenteAutomatica } from "../sources/fuente-automatica";
import { MetaMessagingClient, type GenericElement, type PageCreds, type SocialMediaKind } from "./meta-messaging.client";
import { TikTokClient } from "./tiktok.client";
import { SupportBridge } from "../support/support-bridge";
import { i18n } from "../../i18n/i18n";

// Aplana el payload de Meta a nuestra forma, en camelCase y con nulls
// explícitos, para guardarlo en Conversation.referral.
/**
 * Los chats que van después de `c` en el orden de la bandeja: último mensaje
 * del más reciente al más antiguo, los que no tienen mensajes al final, y a
 * igual fecha, por id. Es la tanda siguiente de la lista.
 */
export function afterConversation(c: { at: Date | null; id: string }): Prisma.ConversationWhereInput {
  if (!c.at) return { lastMessageAt: null, id: { lt: c.id } };
  return {
    OR: [{ lastMessageAt: { lt: c.at } }, { lastMessageAt: c.at, id: { lt: c.id } }, { lastMessageAt: null }],
  };
}

function toAdReferral(r: MetaReferral): AdReferral {
  return {
    sourceUrl: r.source_url ?? null,
    sourceId: r.source_id ?? null,
    sourceType: r.source_type ?? null,
    headline: r.headline ?? null,
    body: r.body ?? null,
    mediaType: r.media_type ?? null,
    imageUrl: r.image_url ?? null,
    videoUrl: r.video_url ?? null,
    thumbnailUrl: r.thumbnail_url ?? null,
    ctwaClid: r.ctwa_clid ?? null,
    welcomeMessage: r.welcome_message?.text ?? null,
    ref: r.ref ?? null,
  };
}

/** El formulario de Meta que llenó el contacto: el lead lo deja en sus campos («formulario»). */
function formName(metadata: unknown): string | null {
  const v = metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>).formulario : null;
  return typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : null;
}

const WINDOW_MS = 24 * 60 * 60 * 1000;
/** Cuántas conversaciones anteriores del cliente se enseñan, y cuántos mensajes de cada una. */
const EARLIER_CONVERSATIONS = 5;
export const EARLIER_MESSAGES = 60;
/** Cuántos mensajes trae la ventana del chat al abrirlo. */
export const CHAT_MESSAGES = 200;
/**
 * Baja de los mensajes que enviamos por iniciativa propia (difusiones,
 * seguimientos, flujos programados). Escrita o con el botón de una plantilla
 * («BAJA», «STOP»). «CANCELAR» no: es lo que escribe quien cancela una cita o
 * un pedido (y el botón del recordatorio de cita), y daba de baja al cliente
 * para siempre.
 */
const OPT_OUT_KEYWORDS = ["BAJA", "STOP"];

export interface InboundMessage {
  from: string; // teléfono E.164, o su identificador si escribe con usuario de WhatsApp sin compartir el número
  name?: string;
  /** Identificador de usuario de WhatsApp (BSUID): llega con o sin número. */
  waUserId?: string;
  /** Su usuario de WhatsApp («tienda.ana»), si tiene. */
  username?: string;
  waMessageId: string;
  type: MessageType;
  text?: string;
  mediaUrl?: string;
  channelPhoneNumberId?: string; // número que recibió el mensaje (multi-número)
  // Anuncio Click-to-WhatsApp que abrió la conversación (primer mensaje).
  referral?: MetaReferral;
  /** waMessageId que el cliente citó al responder. */
  replyToWaMessageId?: string;
  /** Lo que explica Driony si no hay texto escrito: va a `note`, no a `content`. */
  note?: string;
  /** Identificador del botón pulsado (plantilla o mensaje interactivo). */
  buttonPayload?: string;
  /** Cuándo lo envió el cliente, según Meta (ms). */
  timestampMs?: number;
  /**
   * Messenger o Instagram: la conversación cuelga de la página de Facebook, no
   * de un número, y `from` es «FB.<id>» o «IG.<id>» (ver isSocialId).
   */
  social?: SocialChannelRef;
}

/**
 * El canal social por el que entra un mensaje: la página de Facebook (Messenger
 * o Instagram) o la cuenta de TikTok. Lo rellena el worker de cada webhook.
 */
export interface SocialChannelRef {
  kind: "messenger" | "instagram" | "tiktok";
  /** Página de Facebook (Messenger / Instagram). */
  metaPageId?: string;
  /** Cuenta de TikTok, y el id de la conversación en TikTok (hace falta para responder). */
  tiktokAccountId?: string;
  externalId?: string;
  /** Desde cuándo el canal recibe mensajes: lo anterior es pasado (ver STALE_MS). */
  since: Date | null;
  /** Cómo se llama el canal en la ficha del contacto: la página, o «@usuario». */
  label: string;
  /** Embudo elegido para ese canal (null = el predeterminado). */
  pipelineId: string | null;
  /** Fuente elegida para ese canal (null = la automática de su vía). */
  sourceId: string | null;
  /** Ventana para responder libre; sin indicar, las 24 h de Meta. TikTok da 48 h. */
  windowMs?: number;
}

/**
 * Un mensaje así de viejo se guarda pero no despierta a la IA, los flujos ni
 * la bienvenida: contestar horas tarde (o a algo de antes de conectar el
 * número) es escribir de la nada a un cliente.
 */
const STALE_MS = 2 * 60 * 60 * 1000;

/** Cómo se anuncia un mensaje sin texto en un aviso. */
const PREVIEW_LABEL: Record<string, string> = {
  TEXT: "Mensaje",
  IMAGE: "📷 Imagen",
  AUDIO: "🎤 Audio",
  VIDEO: "🎥 Video",
  STICKER: "Sticker",
  DOCUMENT: "📄 Documento",
  LOCATION: "📍 Ubicación",
};


/** Lo que guarda Message.interactive (los antiguos solo traen buttons/header/footer). */
export interface StoredInteractive {
  kind?: "buttons" | "list" | "carousel";
  buttons?: { id: string; title: string }[];
  header?: string;
  headerMedia?: { kind: "IMAGE" | "VIDEO" | "DOCUMENT"; mediaUrl: string; fileName?: string };
  footer?: string;
  list?: { button: string; rows: { id: string; title: string; description?: string }[] };
  carousel?: { cards: { id: string; kind: "IMAGE" | "VIDEO"; mediaUrl: string; body?: string; button: { title: string; url?: string } }[] };
}

/**
 * El objeto `interactive` de la Cloud API a partir de lo guardado: botones
 * (con encabezado de texto o multimedia), lista de opciones o carrusel.
 */
export async function buildInteractivePayload(
  i: StoredInteractive,
  body: string,
  mediaRef: (mediaUrl: string) => Promise<{ id: string } | { link: string }>,
): Promise<Record<string, unknown>> {
  const footer = i.footer ? { footer: { text: i.footer } } : {};
  if (i.carousel) {
    const cards = await Promise.all(
      i.carousel.cards.map(async (c, index) => {
        const key = c.kind === "VIDEO" ? "video" : "image";
        return {
          card_index: index,
          type: "cta_url",
          header: { type: key, [key]: await mediaRef(c.mediaUrl) },
          ...(c.body ? { body: { text: c.body } } : {}),
          action: c.button.url
            ? { name: "cta_url", parameters: { display_text: c.button.title, url: c.button.url } }
            : { buttons: [{ type: "quick_reply", quick_reply: { id: c.id, title: c.button.title } }] },
        };
      }),
    );
    return { type: "carousel", body: { text: body }, action: { cards } };
  }
  if (i.list) {
    return {
      type: "list",
      ...(i.header ? { header: { type: "text", text: i.header } } : {}),
      body: { text: body },
      ...footer,
      action: {
        button: i.list.button,
        sections: [
          {
            title: "Opciones",
            rows: i.list.rows.map((r) => ({ id: r.id, title: r.title, ...(r.description ? { description: r.description } : {}) })),
          },
        ],
      },
    };
  }
  let header: Record<string, unknown> | undefined;
  if (i.headerMedia) {
    const key = i.headerMedia.kind.toLowerCase();
    const ref = await mediaRef(i.headerMedia.mediaUrl);
    header = { type: key, [key]: { ...ref, ...(key === "document" && i.headerMedia.fileName ? { filename: i.headerMedia.fileName } : {}) } };
  } else if (i.header) {
    header = { type: "text", text: i.header };
  }
  return {
    type: "button",
    ...(header ? { header } : {}),
    body: { text: body },
    ...footer,
    action: { buttons: (i.buttons ?? []).map((b) => ({ type: "reply", reply: { id: b.id, title: b.title } })) },
  };
}
@Injectable()
export class MessagingService {
  private readonly logger = new Logger("Messaging");

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    @InjectQueue(QUEUE_OUTBOUND) private readonly outbound: Queue,
    @Inject(WHATSAPP_PROVIDER) private readonly wa: WhatsAppProvider,
    private readonly connection: WhatsappConnectionService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    private readonly events: EventEmitter2,
    private readonly webhooks: WebhookOutService,
    private readonly fills: TemplateFillService,
    private readonly pipeline: PipelineService,
    private readonly perms: PermissionsService,
    // Messenger e Instagram. Opcional para que las pruebas construyan el servicio sin él.
    @Optional() private readonly meta?: MetaMessagingClient,
    @Optional() private readonly tiktok?: TikTokClient,
    // El chat de soporte de la app (canal «support»). Opcional por lo mismo.
    @Optional() private readonly support?: SupportBridge,
  ) {}

  /** Un mensaje nuestro salió: los flujos «el cliente no responde» cuentan desde aquí. */
  private outboundSent(orgId: string, conversationId: string, messageId: string, author: string): void {
    this.events.emit("message.outbound", { orgId, conversationId, messageId, author });
  }

  private notify(conversationId: string, extra: Record<string, unknown> = {}): void {
    this.events.emit("inbox.changed", {
      conversationId,
      orgId: currentOrgId() ?? undefined,
      ...extra,
    });
  }

  // Pausa la IA tras intervención humana (ventana configurable).
  private readonly humanPauseMs = 15 * 60 * 1000;

  // Los utm_* de la primera vez se conservan (los reportes); los de una vuelta
  // por otra campaña se guardan como los últimos (lo que usan el agente y los flujos).
  private async mergeUtms(contactId: string, utms: Utms): Promise<void> {
    const current = await this.prisma.contact.findUnique({
      where: { id: contactId },
      select: { metadata: true },
    });
    const metadata = addUtmTouch(current?.metadata, utms);
    if (!metadata) return;
    await this.prisma.contact.update({
      where: { id: contactId },
      data: { metadata: metadata as Prisma.InputJsonObject },
    });
  }

  // ── Entrante: persistir (idempotente) + ventana 24h + opt-out ──
  async handleInbound(msg: InboundMessage): Promise<void> {
    // Idempotencia: si ya procesamos este wa_message_id, ignorar.
    const existing = await this.prisma.message.findUnique({
      where: { waMessageId: msg.waMessageId },
      select: { id: true },
    });
    if (existing) {
      this.logger.debug(`Duplicado ignorado: ${msg.waMessageId}`);
      return;
    }

    // Primero el canal: el `phone_number_id` que trae Meta es lo único que
    // dice de qué organización es este mensaje. De él cuelga todo lo demás.
    // Messenger / Instagram: la página ya viene resuelta (el worker abrió su empresa).
    const social = msg.social ?? null;
    const channel =
      !social && msg.channelPhoneNumberId ? await this.connection.resolveChannel(msg.channelPhoneNumberId) : null;
    const channelId = channel?.id ?? null;
    const orgId = channel?.orgId ?? this.tenant.orgId();

    const now = new Date();
    // Cuándo lo escribió el cliente. Un mensaje anterior a la conexión del
    // número o de hace más de 2 horas es pasado: se guarda, pero nada le
    // contesta solo (ver STALE_MS).
    const sentAt = msg.timestampMs && msg.timestampMs < now.getTime() ? new Date(msg.timestampMs) : now;
    const stale =
      now.getTime() - sentAt.getTime() > STALE_MS ||
      (!!channel?.connectedAt && sentAt < channel.connectedAt) ||
      (!!social?.since && sentAt < social.since);

    // ── Atribución de marketing ────────────────────────────────
    // Los utm_* pueden venir por dos vías: los "parámetros de URL" del
    // anuncio (acaban en referral.source_url) y el texto prellenado de un
    // enlace wa.me. Los del anuncio mandan sobre los del texto.
    const referral = msg.referral ? toAdReferral(msg.referral) : null;
    const fromText = parseUtms(msg.text);
    const utms = { ...fromText.utms, ...utmsFromUrl(referral?.sourceUrl) };
    const hasUtms = Object.keys(utms).length > 0;
    // El texto se guarda limpio: el agente no debería ver los parámetros.
    const text = fromText.cleanText || msg.text;

    const optOut =
      !!text && OPT_OUT_KEYWORDS.includes(text.trim().toUpperCase());

    // Fuente automática: "WhatsApp", o "Anuncio de Meta" si trae referral.
    // Las fuentes son de la empresa (Ajustes › Fuentes), pero un contacto que
    // entra por WhatsApp tiene que decir de dónde vino sin que nadie lo
    // etiquete a mano.
    // La fuente que la empresa eligió para el canal; si no eligió, la automática de su vía.
    const sourceId = social
      ? (social.sourceId ?? (await fuenteAutomatica(this.prisma, orgId, social.kind)))
      : referral
        ? await fuenteAutomatica(this.prisma, orgId, "ad")
        : (channel?.sourceId ?? (await fuenteAutomatica(this.prisma, orgId, "whatsapp")));

    // Quién es: por su número o, si escribe con usuario de WhatsApp sin
    // compartirlo, por su identificador (el mismo contacto de siempre si ya
    // lo conocíamos por cualquiera de los dos).
    const phone = social ? msg.from : await this.contactPhone(orgId, msg.from, msg.waUserId);

    // El mismo móvil puede estar guardado en otra forma (un lead del
    // formulario con «+52…» y su WhatsApp con «+521…»): es la misma persona.
    // Se queda la forma de WhatsApp, que es a la que se le puede escribir.
    if (!social) await this.adoptPhoneVariant(orgId, phone);

    const contact = await this.prisma.contact.upsert({
      where: { orgId_phone: { orgId, phone } },
      create: {
        orgId,
        phone,
        name: msg.name,
        waUserId: msg.waUserId ?? null,
        waUsername: msg.username ?? null,
        fbPsid: social?.kind === "messenger" ? socialUserId(msg.from) : null,
        igsid: social?.kind === "instagram" ? socialUserId(msg.from) : null,
        ttUserId: social?.kind === "tiktok" ? socialUserId(msg.from) : null,
        lastMessageAt: now,
        optIn: !optOut,
        // El origen solo se fija al crear: si el contacto ya existía,
        // conserva la vía por la que entró originalmente.
        origin: social ? social.kind : referral ? "ad" : "whatsapp",
        originDetail: social ? social.label : referral ? adReferralLabel(referral) : (msg.channelPhoneNumberId ?? null),
        sourceId,
        ...(hasUtms ? { metadata: utms as Prisma.InputJsonObject } : {}),
      },
      update: {
        lastMessageAt: now,
        ...(msg.name ? { name: msg.name } : {}),
        ...(msg.waUserId ? { waUserId: msg.waUserId } : {}),
        ...(msg.username ? { waUsername: msg.username } : {}),
        ...(optOut ? { optIn: false } : {}),
      },
    });

    // Contacto anterior a la fuente automática: se le pone ahora, solo si no
    // tiene ninguna y entró por WhatsApp. Una fuente puesta a mano se respeta.
    if (
      !contact.sourceId &&
      (contact.origin === "whatsapp" || contact.origin === "ad" || contact.origin === "messenger" || contact.origin === "instagram")
    ) {
      await this.prisma.contact.update({
        where: { id: contact.id },
        data: { sourceId },
      });
    }

    // Contacto ya existente: la primera campaña se conserva y esta queda como la última.
    if (hasUtms) await this.mergeUtms(contact.id, utms);

    // Reusar conversación abierta o crear una nueva. La ventana de 24h se
    // renueva con cada mensaje entrante del contacto.
    const open = await this.prisma.conversation.findFirst({
      where: { contactId: contact.id, status: { not: "CLOSED" } },
      orderBy: { createdAt: "desc" },
    });
    // La ventana de 24 h cuenta desde que escribió el cliente, no desde que llegó.
    const windowExpiresAt = new Date(sentAt.getTime() + (social?.windowMs ?? WINDOW_MS));
    // Tras cerrar, el siguiente mensaje abre otra conversación: hereda el modo
    // de la IA de la anterior. Si el agente responde solo, AutomationService la
    // pasa a Autopilot salvo que la IA estuviera apagada (OFF) para el cliente.
    const previous = open
      ? null
      : await this.prisma.conversation.findFirst({
          where: { contactId: contact.id },
          orderBy: { createdAt: "desc" },
          select: { aiMode: true },
        });
    // Si otro proceso (el formulario, un flujo) lo abrió mientras tanto, se usa ese.
    const opened = open
      ? { conversation: open, created: false }
      : await findOrOpenConversation(this.prisma, contact.id, {
          orgId,
          channelId,
          channelKind: social?.kind ?? "whatsapp",
          metaPageId: social?.metaPageId ?? null,
          tiktokAccountId: social?.tiktokAccountId ?? null,
          externalId: social?.externalId ?? null,
          status: "OPEN",
          windowExpiresAt,
          lastMessageAt: now,
          awaitingReply: true,
          unreadCount: 1,
          ...(previous ? { aiMode: previous.aiMode } : {}),
          // Qué anuncio abrió esta conversación (null si no vino de uno).
          ...(referral ? { referral: referral as unknown as Prisma.InputJsonObject } : {}),
        });
    const isNewConversation = opened.created;
    const current = opened.conversation;
    const conversation = isNewConversation
      ? current
      : await this.prisma.conversation.update({
          where: { id: current.id },
          data: {
            windowExpiresAt,
            lastMessageAt: now,
            status: "OPEN",
            awaitingReply: true, // el contacto escribió: queda pendiente de responder
            // Contestó: el seguimiento pendiente se cancela y la secuencia vuelve al principio,
            // salvo que el agente la hubiera parado porque dijo que no (su «gracias» no la reinicia).
            followUpStep: followUpStepOnInbound(current.followUpStep),
            followUpDueAt: null,
            unreadCount: { increment: 1 },
            // Fija el canal si aún no lo tenía (conversaciones previas).
            ...(channelId && !current.channelId ? { channelId } : {}),
            ...(social && !current.metaPageId && !current.tiktokAccountId
              ? { metaPageId: social.metaPageId ?? null, tiktokAccountId: social.tiktokAccountId ?? null, externalId: social.externalId ?? null, channelKind: social.kind }
              : {}),
            // Volvió por un anuncio con el chat abierto: Meta manda el referral
            // en este mensaje y es el clic que cuenta para las conversiones.
            ...(referral ? { referral: referral as unknown as Prisma.InputJsonObject } : {}),
          },
        });

    // Entrada al embudo: si la empresa activó la regla y el contacto no tiene
    // una oportunidad en curso, aparece en "Entrantes" sin que nadie la cree,
    // y la conversación queda asignada al mismo vendedor.
    if (!stale) {
      await this.pipeline
        .intakeFromWhatsapp(contact.id, channelId, conversation.id, social?.pipelineId ?? null)
        .catch((e: Error) => this.logger.warn(`Entrada al embudo falló: ${e.message}`));
    }

    // La cita llega como waMessageId de Meta: se traduce al id nuestro.
    const quoted = msg.replyToWaMessageId
      ? await this.prisma.message.findUnique({
          where: { waMessageId: msg.replyToWaMessageId },
          select: { id: true },
        })
      : null;

    const saved = await this.prisma.message.create({
      data: {
        orgId,
        conversationId: conversation.id,
        waMessageId: msg.waMessageId,
        replyToId: quoted?.id ?? null,
        direction: MessageDirection.INBOUND,
        type: msg.type,
        author: MessageAuthor.CONTACT,
        content: text,
        note: msg.note ?? null,
        mediaUrl: msg.mediaUrl,
        buttonPayload: msg.buttonPayload ?? null,
        ...(referral ? { referral: referral as unknown as Prisma.InputJsonObject } : {}),
        status: MessageStatus.DELIVERED,
        ...(stale ? { createdAt: sentAt } : {}),
      },
    });

    this.logger.log(
      `← ${msg.from}: "${text ?? msg.type}"${optOut ? " [OPT-OUT]" : ""}`,
    );

    // Aviso a sistemas externos. Sin await: un webhook lento no puede
    // retrasar el procesado del mensaje.
    void this.webhooks.emit("message.received", {
      contact: { id: contact.id, phone: contact.phone, name: contact.name },
      conversationId: conversation.id,
      message: { type: msg.type, text: text ?? null },
      isNewConversation,
      channel: social?.kind ?? "whatsapp",
    });
    // Con quién y qué dijo: la app avisa esté donde esté la persona.
    this.notify(conversation.id, {
      inbound: {
        contactName: contact.name ?? contact.phone,
        preview: (text ?? msg.note ?? PREVIEW_LABEL[msg.type] ?? msg.type.toLowerCase()).slice(0, 120),
        // Para los avisos al celular: «chat nuevo» no es lo mismo que «responde».
        isNew: isNewConversation,
        ...(stale ? { stale: true } : {}),
      },
    });
    if (stale) {
      this.logger.warn(
        `Mensaje antiguo de ${msg.from} (${sentAt.toISOString()}): se guarda sin IA ni automatizaciones`,
      );
      return;
    }
    // El «BAJA» en sí no se contesta solo (`optOut` en el aviso: la
    // automatización lo deja pasar). Lo que escriba después sí: la baja frena
    // lo que enviamos por iniciativa propia, no las respuestas a quien nos
    // escribe. El aviso sale igual: las difusiones cuentan la respuesta.
    if (optOut) {
      this.logger.log(`${msg.from} pidió la baja: no recibirá difusiones, seguimientos ni flujos programados`);
    }
    // Conversación nueva: dispara la automatización de bienvenida / autopilot
    // por defecto (AutomationService) antes del flujo normal de entrante.
    if (isNewConversation) {
      this.events.emit("conversation.created", {
        conversationId: conversation.id,
        messageId: saved.id,
        ...(optOut ? { optOut: true } : {}),
      });
    }
    // Disparar la automatización de IA (palabras clave, horario, autopilot).
    // Lo maneja AutomationService de forma asíncrona con sus guardrails. Con
    // el mensaje: cada uno se atiende con su texto, aunque lleguen seguidos.
    this.events.emit("conversation.inbound", {
      conversationId: conversation.id,
      messageId: saved.id,
      ...(optOut ? { optOut: true } : {}),
    });
  }

  /**
   * Con qué «teléfono» se guarda a quien escribe. `from` es su número o, si
   * usa nombre de usuario y Meta no lo comparte, su identificador de usuario.
   *  - Llega solo el identificador y ya lo conocíamos por su número: su
   *    contacto de siempre.
   *  - Llega por fin su número y lo teníamos solo por el identificador: ese
   *    contacto pasa a tener el número (salvo que ya haya otro con él).
   */
  private async contactPhone(orgId: string, from: string, waUserId?: string): Promise<string> {
    if (!waUserId) return from;
    const known = await this.prisma.contact.findMany({
      where: { orgId, waUserId },
      select: { id: true, phone: true },
      take: 5,
    });
    const byNumber = known.find((k) => !isWaUserId(k.phone));
    if (isWaUserId(from)) return (byNumber ?? known[0])?.phone ?? from;
    const byId = known.find((k) => isWaUserId(k.phone));
    if (byId && !byNumber) {
      const taken = await this.prisma.contact.findUnique({
        where: { orgId_phone: { orgId, phone: from } },
        select: { id: true },
      });
      if (!taken) {
        await this.prisma.contact
          .update({ where: { id: byId.id }, data: { phone: from } })
          .then(() => this.logger.log(`Contacto ${byId.phone} ya tiene número: ${from}`))
          .catch((e: Error) => this.logger.warn(`No se pudo poner ${from} a ${byId.phone}: ${e.message}`));
      }
    }
    return from;
  }

  /**
   * El cliente cambió de número y Meta, sin poder compartirlo, le dio otro
   * identificador de usuario: sus contactos pasan al nuevo y siguen su chat.
   */
  async handleUserIdChange(previousUserId: string, userId: string): Promise<void> {
    const orgId = this.tenant.orgId();
    const rows = await this.prisma.contact.findMany({
      where: { orgId, waUserId: previousUserId },
      select: { id: true, phone: true },
    });
    for (const c of rows) {
      const data: Prisma.ContactUpdateInput = { waUserId: userId };
      if (c.phone === previousUserId) {
        const taken = await this.prisma.contact.findUnique({
          where: { orgId_phone: { orgId, phone: userId } },
          select: { id: true },
        });
        if (!taken) data.phone = userId;
      }
      await this.prisma.contact.update({ where: { id: c.id }, data });
    }
    if (rows.length) this.logger.log(`Usuario de WhatsApp ${previousUserId} ahora es ${userId}`);
  }

  /**
   * Si no hay contacto con este número exacto pero sí con una forma
   * equivalente (México «52»/«521», Argentina «54»/«549»), ese contacto pasa a
   * tener el número de WhatsApp. Con el exacto, o sin ninguno, no hace nada.
   */
  private async adoptPhoneVariant(orgId: string, waPhone: string): Promise<void> {
    const others = phoneVariants(waPhone).filter((p) => p !== waPhone);
    if (others.length === 0) return;
    const exact = await this.prisma.contact.findUnique({
      where: { orgId_phone: { orgId, phone: waPhone } },
      select: { id: true },
    });
    if (exact) return;
    const twin = await this.prisma.contact.findFirst({
      where: { orgId, phone: { in: others } },
      select: { id: true, phone: true },
    });
    if (!twin) return;
    await this.prisma.contact
      .update({ where: { id: twin.id }, data: { phone: waPhone } })
      .then(() => this.logger.log(`Contacto ${twin.phone} unido a su WhatsApp ${waPhone}`))
      .catch((e: Error) => this.logger.warn(`No se pudo unir ${twin.phone} con ${waPhone}: ${e.message}`));
  }

  // ── Coexistencia: mensaje enviado desde la app del celular ─────
  // Se registra como saliente (autor humano) y se pausa la IA, porque un
  // humano está respondiendo desde el teléfono.
  async handleEcho(echo: {
    to: string;
    toUserId?: string;
    waMessageId: string;
    type: MessageType;
    text?: string;
    note?: string;
    channelPhoneNumberId?: string;
    timestampMs?: number;
  }): Promise<void> {
    const existing = await this.prisma.message.findUnique({
      where: { waMessageId: echo.waMessageId },
      select: { id: true },
    });
    if (existing) return; // idempotencia

    // Primero el canal: el `phone_number_id` que trae Meta es lo único que
    // dice de qué organización es este mensaje. De él cuelga todo lo demás.
    const channel = echo.channelPhoneNumberId
      ? await this.connection.resolveChannel(echo.channelPhoneNumberId)
      : null;
    const channelId = channel?.id ?? null;
    const orgId = channel?.orgId ?? this.tenant.orgId();

    const now = new Date();
    // Igual que un mensaje del cliente (ver STALE_MS): un eco anterior a
    // conectar el número o de hace horas es pasado (Meta reintenta avisos que
    // no pudo entregar). Se guarda en su chat, pero no abre uno, no pausa la
    // IA ni programa seguimientos o flujos «el cliente no responde»: eso
    // hacía que el agente escribiera a clientes antiguos al conectar.
    const sentAt = echo.timestampMs && echo.timestampMs < now.getTime() ? new Date(echo.timestampMs) : now;
    if (now.getTime() - sentAt.getTime() > STALE_MS || (!!channel?.connectedAt && sentAt < channel.connectedAt)) {
      await this.saveStaleEcho(orgId, channelId, echo, sentAt);
      return;
    }
    const phone = await this.contactPhone(orgId, echo.to, echo.toUserId);
    const contact = await this.prisma.contact.upsert({
      where: { orgId_phone: { orgId, phone } },
      create: {
        orgId,
        phone,
        waUserId: echo.toUserId ?? null,
        lastMessageAt: now,
        origin: "whatsapp",
        originDetail: echo.channelPhoneNumberId ?? null,
        sourceId: channel?.sourceId ?? (await fuenteAutomatica(this.prisma, orgId, "whatsapp")),
      },
      update: { lastMessageAt: now },
    });

    const open = await this.prisma.conversation.findFirst({
      where: { contactId: contact.id, status: { not: "CLOSED" } },
      orderBy: { createdAt: "desc" },
    });
    const opened = open
      ? { conversation: open, created: false }
      : await findOrOpenConversation(this.prisma, contact.id, {
          orgId,
          channelId,
          status: "OPEN",
          lastMessageAt: now,
          awaitingReply: false,
          aiPausedUntil: new Date(now.getTime() + this.humanPauseMs),
        });
    const current = opened.conversation;
    const conversation = opened.created
      ? current
      : await this.prisma.conversation.update({
          where: { id: current.id },
          data: {
            lastMessageAt: now,
            awaitingReply: false, // contestamos desde el celular
            // Un humano contestó desde el celular → pausar la IA.
            aiPausedUntil: new Date(now.getTime() + this.humanPauseMs),
            ...(channelId && !current.channelId ? { channelId } : {}),
          },
        });

    const echoMsg = await this.prisma.message.create({
      data: {
        orgId,
        conversationId: conversation.id,
        waMessageId: echo.waMessageId,
        direction: MessageDirection.OUTBOUND,
        type: echo.type,
        author: MessageAuthor.HUMAN,
        content: echo.text,
        note: echo.note ?? null,
        status: MessageStatus.SENT,
      },
    });

    this.outboundSent(orgId, conversation.id, echoMsg.id, MessageAuthor.HUMAN);
    this.logger.log(`→ (desde celular) ${echo.to}: "${echo.text ?? echo.type}"`);
    this.notify(conversation.id);
  }

  /** Un eco viejo: como el historial, en el último chat del cliente (o uno cerrado), sin despertar nada. */
  private async saveStaleEcho(
    orgId: string,
    channelId: string | null,
    echo: { to: string; toUserId?: string; waMessageId: string; type: MessageType; text?: string; note?: string; channelPhoneNumberId?: string },
    sentAt: Date,
  ): Promise<void> {
    const phone = await this.contactPhone(orgId, echo.to, echo.toUserId);
    const contact = await this.prisma.contact.upsert({
      where: { orgId_phone: { orgId, phone } },
      create: {
        orgId,
        phone,
        waUserId: echo.toUserId ?? null,
        lastMessageAt: sentAt,
        origin: "whatsapp",
        originDetail: echo.channelPhoneNumberId ?? null,
        sourceId: await fuenteAutomatica(this.prisma, orgId, "whatsapp"),
      },
      update: {},
    });
    const conversation =
      (await this.prisma.conversation.findFirst({ where: { contactId: contact.id }, orderBy: { createdAt: "desc" }, select: { id: true } })) ??
      (await this.prisma.conversation.create({
        data: { orgId, contactId: contact.id, channelId, status: "CLOSED", lastMessageAt: sentAt },
        select: { id: true },
      }));
    await this.prisma.message.create({
      data: {
        orgId,
        conversationId: conversation.id,
        waMessageId: echo.waMessageId,
        direction: MessageDirection.OUTBOUND,
        type: echo.type,
        author: MessageAuthor.HUMAN,
        content: echo.text,
        note: echo.note ?? null,
        status: MessageStatus.SENT,
        createdAt: sentAt,
      },
    });
    this.logger.warn(`Eco antiguo a ${echo.to} (${sentAt.toISOString()}): se guarda sin pausar la IA ni programar seguimientos`);
  }

  // ── Messenger / Instagram: ecos, leídos y borrados ─────────────
  /**
   * El negocio contestó desde otra herramienta (la bandeja de Meta, la app de
   * Instagram). Igual que el eco de coexistencia: queda como saliente humano y
   * pausa la IA. Lo que mandó Driony también vuelve como eco, con el mismo mid,
   * y se reconoce por idempotencia.
   */
  async handleSocialEcho(echo: {
    social: SocialChannelRef;
    to: string;
    mid: string;
    type: MessageType;
    text?: string;
    note?: string;
    mediaUrl?: string;
  }): Promise<void> {
    const existing = await this.prisma.message.findUnique({ where: { waMessageId: echo.mid }, select: { id: true } });
    if (existing) return;
    const orgId = this.tenant.orgId();
    const now = new Date();
    const contact = await this.prisma.contact.upsert({
      where: { orgId_phone: { orgId, phone: echo.to } },
      create: {
        orgId,
        phone: echo.to,
        fbPsid: echo.social.kind === "messenger" ? socialUserId(echo.to) : null,
        igsid: echo.social.kind === "instagram" ? socialUserId(echo.to) : null,
        ttUserId: echo.social.kind === "tiktok" ? socialUserId(echo.to) : null,
        lastMessageAt: now,
        origin: echo.social.kind,
        originDetail: echo.social.label,
        sourceId: echo.social.sourceId ?? (await fuenteAutomatica(this.prisma, orgId, echo.social.kind)),
      },
      update: { lastMessageAt: now },
    });
    const open = await this.prisma.conversation.findFirst({
      where: { contactId: contact.id, status: { not: "CLOSED" } },
      orderBy: { createdAt: "desc" },
    });
    const paused = { aiPausedUntil: new Date(now.getTime() + this.humanPauseMs) };
    const opened = open
      ? { conversation: open, created: false }
      : await findOrOpenConversation(this.prisma, contact.id, {
          orgId,
          channelKind: echo.social.kind,
          metaPageId: echo.social.metaPageId ?? null,
          tiktokAccountId: echo.social.tiktokAccountId ?? null,
          externalId: echo.social.externalId ?? null,
          status: "OPEN",
          lastMessageAt: now,
          awaitingReply: false,
          ...paused,
        });
    const current = opened.conversation;
    const conversation = opened.created
      ? current
      : await this.prisma.conversation.update({
          where: { id: current.id },
          data: {
            lastMessageAt: now,
            awaitingReply: false,
            ...paused,
            ...(!current.metaPageId && !current.tiktokAccountId
              ? { metaPageId: echo.social.metaPageId ?? null, tiktokAccountId: echo.social.tiktokAccountId ?? null, externalId: echo.social.externalId ?? null, channelKind: echo.social.kind }
              : {}),
          },
        });
    const saved = await this.prisma.message.create({
      data: {
        orgId,
        conversationId: conversation.id,
        waMessageId: echo.mid,
        direction: MessageDirection.OUTBOUND,
        type: echo.type,
        author: MessageAuthor.HUMAN,
        content: echo.text,
        note: echo.note ?? null,
        mediaUrl: echo.mediaUrl,
        status: MessageStatus.SENT,
      },
    });
    this.outboundSent(orgId, conversation.id, saved.id, MessageAuthor.HUMAN);
    this.logger.log(`→ (desde ${echo.social.label}) ${echo.to}: "${echo.text ?? echo.type}"`);
    this.notify(conversation.id);
  }

  /** El cliente retiró un mensaje (Instagram lo avisa): su contenido se quita y queda el aviso. */
  async markDeletedByContact(mid: string): Promise<void> {
    const m = await this.prisma.message.findUnique({
      where: { waMessageId: mid },
      select: { id: true, conversationId: true, direction: true, mediaUrl: true },
    });
    // Solo lo que escribió el cliente: un aviso sobre un mensaje nuestro no borra nada.
    if (!m || m.direction !== MessageDirection.INBOUND) return;
    // Lo que retiró deja de estar en Driony: el texto, el adjunto (también nuestra
    // copia del archivo) y lo que la IA entendió de él. Queda la burbuja con el
    // aviso, para que la conversación se siga entendiendo.
    const file = parseStorageRef(m.mediaUrl);
    if (file) await this.storage.remove(file).catch(() => undefined);
    await this.prisma.message.update({
      where: { id: m.id },
      data: { content: null, transcript: null, mediaUrl: null, note: "El cliente eliminó este mensaje." },
    });
    this.notify(m.conversationId);
  }

  /**
   * Messenger avisa «leído hasta tal hora» (watermark) e Instagram «leído este
   * mensaje»; «entregado», igual. Se aplica a los salientes del contacto sin
   * retroceder estados (como handleStatus).
   */
  async markReadUpTo(contactPhone: string, untilMs: number, mid?: string): Promise<void> {
    await this.advanceStatus(contactPhone, MessageStatus.READ, mid ? [mid] : [], untilMs);
  }

  async markDeliveredUpTo(contactPhone: string, mids: string[], untilMs?: number): Promise<void> {
    await this.advanceStatus(contactPhone, MessageStatus.DELIVERED, mids, untilMs);
  }

  private async advanceStatus(contactPhone: string, status: MessageStatus, mids: string[], untilMs?: number): Promise<void> {
    const below = status === MessageStatus.READ ? [MessageStatus.SENT, MessageStatus.DELIVERED] : [MessageStatus.SENT];
    const or: Prisma.MessageWhereInput[] = [];
    if (mids.length) or.push({ waMessageId: { in: mids } });
    if (untilMs) or.push({ createdAt: { lte: new Date(untilMs) } });
    if (!or.length) return;
    const rows = await this.prisma.message.findMany({
      where: { direction: MessageDirection.OUTBOUND, status: { in: below }, conversation: { contact: { phone: contactPhone } }, OR: or },
      select: { id: true, conversationId: true },
    });
    if (!rows.length) return;
    await this.prisma.message.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status } });
    for (const id of new Set(rows.map((r) => r.conversationId))) this.notify(id);
  }

  // ── Reacción entrante (emoji sobre un mensaje) ─────────────────
  async handleReaction(targetWaMessageId: string, emoji: string): Promise<void> {
    const msg = await this.prisma.message.findUnique({
      where: { waMessageId: targetWaMessageId },
      select: { id: true, conversationId: true },
    });
    if (!msg) return;
    await this.prisma.message.update({
      where: { id: msg.id },
      data: { reaction: emoji || null },
    });
    this.notify(msg.conversationId);
  }

  // ── Reaccionar a un mensaje desde el CRM (enviar a WhatsApp) ───
  async reactToMessage(messageId: string, emoji: string): Promise<MessageDto> {
    const message = await this.prisma.message.findUnique({
      where: { id: messageId },
      include: { conversation: { include: { contact: true, channel: true, metaPage: true, tiktokAccount: true } } },
    });
    if (!message) throw new NotFoundException("Mensaje no encontrado");
    // En el chat de soporte la reacción se queda en la Bandeja: el cliente no la ve.
    if (message.waMessageId && message.conversation.channelKind !== SUPPORT_CHANNEL) {
      if (message.conversation.channelKind === "tiktok") {
        throw new BadRequestException("TikTok no admite reacciones desde la API.");
      }
      if (message.conversation.channelKind !== "whatsapp") {
        const { creds, to } = this.socialTarget(message.conversation);
        await this.meta!.react(creds, to, message.waMessageId, emoji || null);
      } else {
        await this.wa.sendReaction(
          message.conversation.contact.phone,
          message.waMessageId,
          emoji,
          message.conversation.channel?.phoneNumberId,
        );
      }
    }
    const updated = await this.prisma.message.update({
      where: { id: messageId },
      data: { reaction: emoji || null },
    });
    this.notify(message.conversationId);
    return this.toMessageDto(updated);
  }

  // ── Coexistencia: importar un mensaje del historial ────────────
  /**
   * Coexistencia: el negocio editó o borró desde el celular un mensaje ya
   * enviado. Cambia el original y no toca la conversación: no es una respuesta.
   * Lo borrado no se quita del CRM, solo se avisa: el equipo debe poder ver qué
   * se le dijo al cliente. Si no lo tenemos, no hay nada que cambiar.
   */
  async handleEchoChange(change: "edit" | "revoke", originalWaMessageId: string, text?: string): Promise<void> {
    const original = await this.prisma.message.findUnique({
      where: { waMessageId: originalWaMessageId },
      select: { id: true, conversationId: true },
    });
    if (!original) return;
    await this.prisma.message.update({
      where: { id: original.id },
      data:
        change === "revoke"
          ? { note: "Eliminaste este mensaje desde el celular." }
          : { note: "Editado desde el celular.", ...(text ? { content: text } : {}) },
    });
    this.notify(original.conversationId);
  }

  async handleHistory(job: {
    customerWaId: string;
    fromCustomer: boolean;
    waMessageId: string;
    type: MessageType;
    text?: string;
    note?: string;
    timestampMs: number;
    channelPhoneNumberId?: string;
  }): Promise<void> {
    const existing = await this.prisma.message.findUnique({
      where: { waMessageId: job.waMessageId },
      select: { id: true, type: true, content: true },
    });
    if (existing) {
      // Meta manda primero un hueco por cada archivo del historial y, si es
      // reciente, otro aviso con lo que era. Ese segundo completa el primero.
      const wasEmpty = existing.type === MessageType.TEXT && !existing.content;
      if (wasEmpty && (job.type !== MessageType.TEXT || job.text)) {
        await this.prisma.message.update({
          where: { id: existing.id },
          data: { type: job.type, content: job.text ?? null, note: job.note ?? null },
        });
      }
      return; // idempotencia
    }

    // Primero el canal: el `phone_number_id` que trae Meta es lo único que
    // dice de qué organización es este mensaje. De él cuelga todo lo demás.
    const channel = job.channelPhoneNumberId
      ? await this.connection.resolveChannel(job.channelPhoneNumberId)
      : null;
    const channelId = channel?.id ?? null;
    const orgId = channel?.orgId ?? this.tenant.orgId();

    const when = new Date(job.timestampMs);
    // Sin número que compartir, el hilo es el de su identificador de usuario.
    const waUserId = isWaUserId(job.customerWaId) ? job.customerWaId : undefined;
    const phone = await this.contactPhone(orgId, job.customerWaId, waUserId);
    const contact = await this.prisma.contact.upsert({
      where: { orgId_phone: { orgId, phone } },
      create: {
        orgId,
        phone,
        waUserId: waUserId ?? null,
        lastMessageAt: when,
        origin: "whatsapp",
        originDetail: job.channelPhoneNumberId ?? null,
        sourceId: await fuenteAutomatica(this.prisma, orgId, "whatsapp"),
      },
      update: {},
    });

    let conversation = await this.prisma.conversation.findFirst({
      where: { contactId: contact.id },
      orderBy: { createdAt: "desc" },
    });
    if (!conversation) {
      conversation = await this.prisma.conversation.create({
        data: {
          orgId,
          contactId: contact.id,
          channelId,
          status: "CLOSED", // historial: no abre una conversación activa
          lastMessageAt: when,
        },
      });
    }

    await this.prisma.message.create({
      data: {
        orgId,
        conversationId: conversation.id,
        waMessageId: job.waMessageId,
        direction: job.fromCustomer
          ? MessageDirection.INBOUND
          : MessageDirection.OUTBOUND,
        type: job.type,
        author: job.fromCustomer ? MessageAuthor.CONTACT : MessageAuthor.HUMAN,
        content: job.text,
        note: job.note ?? null,
        status: MessageStatus.DELIVERED,
        createdAt: when, // conserva el orden histórico
      },
    });
    // Importación silenciosa: no dispara IA ni automatización.
  }

  // ── Coexistencia: sincronizar contactos y etiquetas ───────────
  async handleStateSync(
    items: {
      kind: "contact" | "label" | "association";
      action: "add" | "remove";
      phone?: string;
      name?: string;
      labelId?: string;
      labelName?: string;
      labelColor?: string;
    }[],
  ): Promise<void> {
    const orgId = this.tenant.orgId();
    for (const it of items) {
      try {
        if (it.kind === "contact" && it.phone) {
          await this.prisma.contact.upsert({
            where: { orgId_phone: { orgId, phone: it.phone } },
            create: {
              orgId,
              phone: it.phone,
              name: it.name,
              origin: "import",
              originDetail: "Sincronización de WhatsApp",
              sourceId: await fuenteAutomatica(this.prisma, orgId, "whatsapp"),
            },
            update: it.name ? { name: it.name } : {},
          });
        } else if (it.kind === "label" && it.labelId) {
          await this.prisma.tag.upsert({
            where: { orgId_waLabelId: { orgId, waLabelId: it.labelId } },
            create: {
              orgId,
              waLabelId: it.labelId,
              name: it.labelName ?? it.labelId,
              color: it.labelColor,
            },
            update: it.labelName ? { name: it.labelName } : {},
          });
        } else if (it.kind === "association" && it.phone && it.labelId) {
          const [contact, tag] = await Promise.all([
            this.prisma.contact.findFirst({ where: { phone: it.phone } }),
            this.prisma.tag.findFirst({ where: { waLabelId: it.labelId } }),
          ]);
          if (contact && tag) {
            if (it.action === "remove") {
              await this.prisma.contactTag
                .delete({
                  where: { contactId_tagId: { contactId: contact.id, tagId: tag.id } },
                })
                .catch(() => undefined);
            } else {
              await this.prisma.contactTag
                .create({ data: { contactId: contact.id, tagId: tag.id } })
                .catch(() => undefined);
            }
          }
        }
      } catch (e) {
        this.logger.warn(`State sync item falló: ${(e as Error).message}`);
      }
    }
  }

  // ── Actualización de estado (sent/delivered/read/failed) ───────
  /** Devuelve false si el mensaje no está (todavía): quien avisa decide si vale la pena reintentar. */
  async handleStatus(waMessageId: string, status: MessageStatus, errorReason?: string): Promise<boolean> {
    const msg = await this.prisma.message.findUnique({
      where: { waMessageId },
      select: { conversationId: true, campaignId: true, status: true },
    });
    if (!msg) return false;
    // Meta no garantiza el orden de los avisos: un «entregado» que llega
    // después de «leído» no debe devolver el mensaje atrás, ni un «enviado»
    // atrasado tapar un fallo (quedaba como enviado algo que nunca llegó).
    const RANK: Record<string, number> = { QUEUED: 0, SENT: 1, FAILED: 1.5, DELIVERED: 2, READ: 3 };
    if (status !== MessageStatus.FAILED && (RANK[msg.status] ?? 0) > (RANK[status] ?? 0)) return true;
    await this.prisma.message.update({
      where: { waMessageId },
      data: {
        status,
        // Meta aceptó el envío y luego no pudo entregarlo: el motivo llega aquí.
        ...(status === MessageStatus.FAILED && errorReason ? { errorReason: errorReason.slice(0, 500) } : {}),
        // Al final sí llegó: el motivo del fallo ya no vale.
        ...(status !== MessageStatus.FAILED && msg.status === MessageStatus.FAILED ? { errorReason: null } : {}),
      },
    });
    // Métricas de la difusión: se recalculan desde los mensajes (no se suman a ciegas).
    if (msg.campaignId && msg.status !== status) {
      this.events.emit("campaign.stats_stale", { campaignId: msg.campaignId });
    }
    this.notify(msg.conversationId);
    return true;
  }

  /**
   * Mensaje con botones (sin plantilla). Solo dentro de la ventana de 24h:
   * fuera de ella Meta únicamente admite plantillas aprobadas.
   */
  async queueInteractive(
    input: SendInteractiveInput,
    author: MessageAuthor,
    /** La respuesta de la IA que lo escribió (para «¿Por qué respondió esto?»). */
    opts: { aiRunId?: string } = {},
  ): Promise<MessageDto> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: input.conversationId },
    });
    if (!conversation) throw new NotFoundException("Conversación no encontrada");
    if (
      !conversation.windowExpiresAt ||
      conversation.windowExpiresAt <= new Date()
    ) {
      throw new BadRequestException(
        "Fuera de la ventana de 24h: solo se pueden enviar plantillas aprobadas.",
      );
    }

    // El id identifica al botón cuando el contacto lo pulsa (llega por webhook).
    const buttons = input.buttons.map((b, i) => ({
      id: b.id?.trim() || `btn_${i + 1}`,
      title: b.title,
    }));
    const kind = input.carousel ? "carousel" : input.list ? "list" : "buttons";
    // En la bandeja se pintan como botones: los botones, las opciones de la
    // lista o el botón de cada tarjeta.
    const shown =
      kind === "list"
        ? input.list!.rows.map((r) => ({ id: r.id, title: r.title }))
        : kind === "carousel"
          ? input.carousel!.cards.map((c) => ({ id: c.id, title: c.button.title }))
          : buttons;

    const message = await this.prisma.message.create({
      data: {
        orgId: conversation.orgId,
        conversationId: conversation.id,
        direction: MessageDirection.OUTBOUND,
        type: MessageType.TEXT,
        author,
        content: input.body,
        aiRunId: opts.aiRunId || null,
        interactive: {
          kind,
          buttons: shown,
          ...(input.header ? { header: input.header } : {}),
          ...(input.headerMedia ? { headerMedia: input.headerMedia } : {}),
          ...(input.footer ? { footer: input.footer } : {}),
          ...(input.list ? { list: input.list } : {}),
          ...(input.carousel ? { carousel: input.carousel } : {}),
        } as Prisma.InputJsonValue,
        status: MessageStatus.QUEUED,
      },
    });

    await this.outbound.add("send", {
      messageId: message.id,
      orgId: conversation.orgId,
    });
    await this.prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        awaitingReply: false,
        ...(author === MessageAuthor.HUMAN
          ? { aiPausedUntil: new Date(Date.now() + this.humanPauseMs), handoffAt: null, handoffReason: null }
          : {}),
      },
    });
    this.notify(conversation.id);
    return this.toMessageDto(message);
  }

  /**
   * Envía una plantilla aprobada a la conversación. Es la única forma de
   * escribir fuera de la ventana de 24h (p. ej. para reactivar un chat).
   */
  async sendTemplateMessage(
    input: SendTemplateMessageInput,
    author: MessageAuthor,
  ): Promise<MessageDto> {
    const [conversation, template] = await Promise.all([
      this.prisma.conversation.findUnique({
        where: { id: input.conversationId },
        include: { contact: true, channel: true, metaPage: true, tiktokAccount: true },
      }),
      this.prisma.template.findUnique({ where: { id: input.templateId } }),
    ]);
    if (!conversation) throw new NotFoundException("Conversación no encontrada");
    if (!template) throw new NotFoundException("Plantilla no encontrada");
    if (conversation.channelKind !== "whatsapp") {
      throw new BadRequestException("Las plantillas son de WhatsApp. En Messenger e Instagram escribe un mensaje normal.");
    }
    const from = conversation.channel?.phoneNumberId;
    let spec: Awaited<ReturnType<TemplateFillService["build"]>>;
    try {
      if (template.status !== "APPROVED") {
        throw new BadRequestException(
          "La plantilla no está aprobada por Meta, así que no se puede enviar.",
        );
      }
      spec = await this.fills.build(
        fillableOf(template),
        input.fill,
        conversation.contact,
        from,
      );
    } catch (e) {
      // No llegó a salir. A mano, quien la envía ve el motivo al momento; una
      // automática (la bienvenida de un formulario, un flujo, un seguimiento,
      // una cita) solo dejaba una línea en el registro del servidor: queda en
      // el chat, como fallida y con el motivo.
      if (author === MessageAuthor.AI) {
        await this.prisma.message
          .create({
            data: {
              orgId: conversation.orgId,
              conversationId: conversation.id,
              templateId: template.id,
              direction: MessageDirection.OUTBOUND,
              type: MessageType.TEMPLATE,
              author,
              content: template.body,
              status: MessageStatus.FAILED,
              errorReason: (e as Error).message.slice(0, 500),
            },
          })
          .catch((err: unknown) => this.logger.warn(`No se pudo dejar constancia de la plantilla: ${(err as Error).message}`));
        this.notify(conversation.id);
      }
      throw e;
    }

    const message = await this.prisma.message.create({
      data: {
        orgId: conversation.orgId,
        conversationId: conversation.id,
        templateId: template.id,
        direction: MessageDirection.OUTBOUND,
        type: MessageType.TEMPLATE,
        author,
        content: this.fills.preview(template.body, spec),
        mediaUrl: headerMediaFor(spec.header ?? null, input.fill),
        status: MessageStatus.QUEUED,
      },
    });

    try {
      const res = await this.wa.sendTemplate(
        conversation.contact.phone,
        spec,
        from,
      );
      const sent = await this.prisma.message.update({
        where: { id: message.id },
        data: { waMessageId: res.waMessageId, status: MessageStatus.SENT },
      });
      this.outboundSent(conversation.orgId, conversation.id, sent.id, author);
      await this.prisma.conversation.update({
        where: { id: conversation.id },
        data: {
          awaitingReply: false,
          ...(author === MessageAuthor.HUMAN
            ? { aiPausedUntil: new Date(Date.now() + this.humanPauseMs), handoffAt: null, handoffReason: null }
            : {}),
        },
      });
      this.notify(conversation.id);
      return this.toMessageDto(sent);
    } catch (e) {
      const failed = await this.prisma.message.update({
        where: { id: message.id },
        data: {
          status: MessageStatus.FAILED,
          errorReason: (e as Error).message.slice(0, 500),
        },
      });
      this.notify(conversation.id);
      void failed;
      throw new BadRequestException(
        i18n("template.sendFailed", { reason: (e as Error).message }),
      );
    }
  }

  // ── Saliente: validar ventana, persistir QUEUED y encolar ──────
  async queueOutbound(
    input: SendMessageInput,
    author: MessageAuthor,
    /** La respuesta de la IA que lo escribió (autopilot): para «¿Por qué respondió esto?». */
    opts: { aiRunId?: string } = {},
  ): Promise<MessageDto> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: input.conversationId },
    });
    if (!conversation) throw new NotFoundException("Conversación no encontrada");
    // El chat de soporte de la app solo lleva texto: un adjunto se rechaza aquí,
    // al instante, en vez de fallar en la cola tras varios reintentos.
    if (conversation.channelKind === SUPPORT_CHANNEL && input.type !== MessageType.TEXT) {
      throw new BadRequestException("El chat de soporte solo admite texto por ahora: describe el archivo o pega un enlace.");
    }

    const windowOpen =
      !!conversation.windowExpiresAt &&
      conversation.windowExpiresAt > new Date();

    // Regla 3: fuera de ventana, WhatsApp solo admite plantillas aprobadas.
    // Messenger e Instagram no tienen plantillas, pero dejan responder como
    // agente humano hasta 7 días después del último mensaje del cliente.
    // El chat de soporte de la app no tiene ventana: es nuestro.
    if (!windowOpen && conversation.channelKind !== SUPPORT_CHANNEL) {
      if (conversation.channelKind === "whatsapp") {
        if (input.type === MessageType.TEXT) {
          throw new BadRequestException(
            "Fuera de la ventana de 24h: solo se pueden enviar plantillas aprobadas.",
          );
        }
      } else if (conversation.channelKind === "tiktok") {
        throw new BadRequestException(
          "Pasaron más de 48 h desde el último mensaje del cliente: TikTok no permite escribirle hasta que vuelva a escribir.",
        );
      } else if (!humanAgentOpen(conversation.windowExpiresAt)) {
        throw new BadRequestException(
          "Pasaron más de 7 días desde el último mensaje del cliente: Messenger e Instagram no permiten escribirle hasta que vuelva a escribir.",
        );
      } else if (author !== MessageAuthor.HUMAN) {
        // Entre las 24 h y los 7 días Meta solo deja responder a una PERSONA (la
        // etiqueta de agente humano): la IA, los flujos, los seguimientos y los
        // avisos automáticos no pueden usarla.
        throw new BadRequestException(
          "Pasaron más de 24 h desde el último mensaje del cliente: en Messenger e Instagram solo puede responderle una persona del equipo.",
        );
      }
    }

    const message = await this.prisma.message.create({
      data: {
        orgId: conversation.orgId,
        conversationId: conversation.id,
        direction: MessageDirection.OUTBOUND,
        type: input.type,
        author,
        content: input.type === MessageType.TEXT ? input.text : input.caption,
        mediaUrl: input.mediaUrl,
        replyToId: input.replyToId ?? null,
        status: MessageStatus.QUEUED,
        // Vacío si la IA no llegó a ejecutarse (cupo o presupuesto agotado): sin enlace.
        aiRunId: opts.aiRunId || null,
      },
    });

    await this.outbound.add("send", {
      messageId: message.id,
      orgId: conversation.orgId,
    });

    // Respondimos: la conversación deja de estar "sin responder". Y si responde
    // un humano, pausar la IA un rato (no pisar al agente humano).
    await this.prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        awaitingReply: false,
        ...(author === MessageAuthor.HUMAN
          ? { aiPausedUntil: new Date(Date.now() + this.humanPauseMs), handoffAt: null, handoffReason: null }
          : {}),
      },
    });
    // Ya respondió una persona: el borrador que hubiera dejado un asistente sobra.
    if (author === MessageAuthor.HUMAN) await this.prisma.replyDraft.deleteMany({ where: { conversationId: conversation.id } });

    this.notify(conversation.id);
    return this.toMessageDto(message);
  }

  /**
   * Envía un medio. Si el fichero es nuestro (referencia "storage://"), se
   * sube a Meta en este momento y se manda por media id: así no hace falta
   * que el archivo sea accesible desde internet. Una URL externa se pasa tal
   * cual como `link`, que es lo que Meta espera en ese caso.
   */
  private buildInteractive(i: StoredInteractive, body: string, from?: string): Promise<Record<string, unknown>> {
    return buildInteractivePayload(i, body, (url) => this.mediaRef(url, from));
  }

  /** Un archivo del CRM se sube a Meta y va por id; una URL externa, tal cual. */
  private async mediaRef(mediaUrl: string, from?: string): Promise<{ id: string } | { link: string }> {
    const storageId = parseStorageRef(mediaUrl);
    if (!storageId) return { link: mediaUrl };
    const file = await this.storage.read(storageId);
    if (!file) throw new Error("El archivo del mensaje ya no está disponible en el almacenamiento");
    return { id: await this.wa.uploadMedia(file.buffer, file.mimeType, file.fileName ?? storageId, from) };
  }

  private async sendMediaMessage(
    message: { id: string; type: MessageType; mediaUrl: string | null; content: string | null },
    to: string,
    from?: string,
  ): Promise<{ waMessageId: string }> {
    const kind =
      message.type === MessageType.IMAGE || message.type === MessageType.VIDEO || message.type === MessageType.AUDIO
        ? message.type
        : "DOCUMENT";
    const caption = message.content ?? undefined;
    const storageId = parseStorageRef(message.mediaUrl);

    // El nombre con que le llega al cliente («Brochure Power BI.pdf»): el pegado a
    // la referencia o, si no hay, el del archivo que se subió.
    const named = mediaName(message.mediaUrl);

    if (!storageId) {
      const url = stripMediaName(message.mediaUrl ?? "");
      // El enlace de un archivo de producto: se baja y se sube con su nombre (ver file-link.ts).
      if (named) {
        const link = await this.fetchFile(url);
        const id = await this.wa.uploadMedia(link.buffer, link.mimeType, named, from);
        return this.wa.sendMediaById(to, kind, id, caption, from, kind === "DOCUMENT" ? named : undefined);
      }
      return this.wa.sendMedia(to, kind, url, caption, from);
    }

    const file = await this.storage.read(storageId);
    if (!file) {
      throw new Error("El archivo ya no está disponible en el almacenamiento");
    }
    const fileName = named ?? file.fileName ?? storageId;
    const mediaId = await this.wa.uploadMedia(file.buffer, file.mimeType, fileName, from);
    return this.wa.sendMediaById(to, kind, mediaId, caption, from, kind === "DOCUMENT" ? fileName : undefined);
  }

  /** Aparte para poder sustituirlo en las pruebas: sale a internet. */
  private fetchFile(url: string): Promise<{ buffer: Buffer; mimeType: string }> {
    return downloadFileLink(url);
  }

  async setAiMode(id: string, mode: AiMode): Promise<ConversationDto> {
    // Cambiar el modo a mano es una orden explícita del agente humano, así que
    // levanta la pausa que deja su propia intervención: si no, activar
    // Autopilot no hacía nada visible hasta pasados los 15 minutos.
    const c = await this.prisma.conversation
      .update({
        where: { id },
        data: { aiMode: mode, aiPausedUntil: null },
        include: { contact: { include: { tags: { include: { tag: true } }, source: true } }, assignedAgent: true, channel: true, metaPage: true, tiktokAccount: true },
      })
      .catch(() => {
        throw new NotFoundException("Conversación no encontrada");
      });
    this.notify(c.id);
    return this.toConversationDto(c);
  }

  // ── Procesamiento del envío (lo invoca el OutboundProcessor) ───
  async processOutbound(messageId: string): Promise<void> {
    const message = await this.prisma.message.findUnique({
      where: { id: messageId },
      include: {
        conversation: { include: { contact: true, channel: true, metaPage: true, tiktokAccount: true } },
        // El waMessageId del citado es lo que Meta necesita en `context`.
        replyTo: { select: { waMessageId: true } },
      },
    });
    if (!message) return;
    if (message.status === MessageStatus.SENT) return; // ya enviado (reintento)

    // Chat de soporte de la app: la respuesta va al hilo del cliente, en su empresa.
    if (message.conversation.channelKind === SUPPORT_CHANNEL) {
      if (!this.support) throw new Error("El chat de soporte no está disponible en este servidor");
      await this.support.deliverReply(message);
      await this.prisma.message.update({ where: { id: message.id }, data: { status: MessageStatus.SENT } });
      this.outboundSent(message.orgId, message.conversationId, message.id, message.author);
      this.notify(message.conversationId);
      return;
    }

    // Messenger / Instagram: por la página de Facebook, no por la Cloud API.
    if (message.conversation.channelKind !== "whatsapp") {
      const sent = message.conversation.channelKind === "tiktok" ? await this.sendTikTok(message) : await this.sendSocial(message);
      await this.prisma.message.update({
        where: { id: message.id },
        data: { waMessageId: sent.mid, status: MessageStatus.SENT },
      });
      this.outboundSent(message.orgId, message.conversationId, message.id, message.author);
      this.notify(message.conversationId);
      return;
    }

    const to = message.conversation.contact.phone;
    // Responder por el mismo número (canal) por el que entró la conversación.
    const from = message.conversation.channel?.phoneNumberId;
    const interactive = message.interactive as StoredInteractive | null;

    const result = interactive?.buttons?.length || interactive?.list || interactive?.carousel
      ? await this.wa.sendInteractive(to, await this.buildInteractive(interactive, message.content ?? "", from), from)
      : message.type === MessageType.TEXT
        ? await this.wa.sendText(
            to,
            message.content ?? "",
            from,
            message.replyTo?.waMessageId ?? undefined,
          )
        : await this.sendMediaMessage(message, to, from);

    await this.prisma.message.update({
      where: { id: message.id },
      data: { waMessageId: result.waMessageId, status: MessageStatus.SENT },
    });
    this.outboundSent(message.orgId, message.conversationId, message.id, message.author);
    this.notify(message.conversationId);
  }

  // ── Messenger / Instagram: envío por la página de Facebook ──────
  /** Token de la página y destinatario (PSID / IGSID) de una conversación social. */
  private socialTarget(convo: {
    channelKind: string;
    contact: { phone: string; fbPsid: string | null; igsid: string | null };
    metaPage: { pageId: string; accessToken: string } | null;
  }): { creds: PageCreds; to: string } {
    if (!this.meta) throw new Error("La mensajería de Meta no está disponible en este servidor");
    const kind = convo.channelKind as "messenger" | "instagram";
    if (!convo.metaPage) throw new Error("La página de Facebook de esta conversación ya no está conectada");
    const to =
      (kind === "instagram" ? convo.contact.igsid : convo.contact.fbPsid) ??
      (isSocialId(convo.contact.phone) ? socialUserId(convo.contact.phone) : null);
    if (!to) throw new Error("Este contacto no tiene identificador de Messenger ni de Instagram");
    return { creds: { pageId: convo.metaPage.pageId, accessToken: convo.metaPage.accessToken, platform: kind }, to };
  }

  /**
   * Dentro de las 24 h va como respuesta; fuera, con la etiqueta de agente
   * humano (hasta 7 días). Los botones y las listas son respuestas rápidas, el
   * carrusel una plantilla genérica, y un archivo nuestro se sube antes porque
   * no es público. Messenger e Instagram no llevan pie de foto: el texto va
   * detrás, en otro mensaje.
   */
  private async sendSocial(message: {
    type: MessageType;
    author: MessageAuthor;
    content: string | null;
    mediaUrl: string | null;
    interactive: unknown;
    replyTo: { waMessageId: string | null } | null;
    conversation: {
      channelKind: string;
      windowExpiresAt: Date | null;
      contact: { phone: string; fbPsid: string | null; igsid: string | null };
      metaPage: { pageId: string; accessToken: string } | null;
    };
  }): Promise<{ mid: string }> {
    const { creds, to } = this.socialTarget(message.conversation);
    const meta = this.meta!;
    const windowOpen = !!message.conversation.windowExpiresAt && message.conversation.windowExpiresAt > new Date();
    // La etiqueta de agente humano es solo para lo que escribe una persona: algo
    // automático que se quedó en cola hasta cerrarse la ventana no sale con ella.
    if (!windowOpen && message.author !== MessageAuthor.HUMAN) {
      throw new Error("Pasaron más de 24 h desde el último mensaje del cliente: en Messenger e Instagram solo puede responderle una persona del equipo.");
    }
    const opts = { humanAgent: !windowOpen, replyToMid: message.replyTo?.waMessageId ?? undefined };
    const body = message.content ?? "";
    const i = message.interactive as StoredInteractive | null;

    if (i?.carousel) {
      const elements: GenericElement[] = i.carousel.cards.map((c) => ({
        title: (c.body ?? c.button.title).slice(0, 80) || c.button.title,
        // Solo una URL pública sirve de imagen: un archivo del CRM no lo es.
        imageUrl: c.kind === "IMAGE" && !parseStorageRef(c.mediaUrl) ? c.mediaUrl : undefined,
        buttons: [
          c.button.url
            ? { type: "web_url" as const, title: c.button.title, url: c.button.url }
            : { type: "postback" as const, title: c.button.title, payload: c.id },
        ],
      }));
      if (body.trim()) await meta.sendText(creds, to, body, opts);
      return meta.sendGenericTemplate(creds, to, elements, opts);
    }
    if (i?.list || i?.buttons?.length) {
      const options = i.list
        ? i.list.rows.map((r) => ({ title: r.title, payload: r.id }))
        : (i.buttons ?? []).map((b) => ({ title: b.title, payload: b.id }));
      const text = [i.header, body, i.footer].filter((t): t is string => !!t?.trim()).join("\n\n");
      return meta.sendText(creds, to, text, { ...opts, quickReplies: options });
    }
    if (message.type === MessageType.TEXT) return meta.sendText(creds, to, body, opts);

    const kind: SocialMediaKind =
      message.type === MessageType.IMAGE || message.type === MessageType.STICKER
        ? "image"
        : message.type === MessageType.VIDEO
          ? "video"
          : message.type === MessageType.AUDIO
            ? "audio"
            : "file";
    const storageId = parseStorageRef(message.mediaUrl);
    let ref: { url: string } | { attachmentId: string };
    if (storageId) {
      const file = await this.storage.read(storageId);
      if (!file) throw new Error("El archivo ya no está disponible en el almacenamiento");
      ref = { attachmentId: await meta.uploadMedia(creds, kind, file.buffer, file.mimeType, mediaName(message.mediaUrl) ?? file.fileName ?? storageId) };
    } else {
      ref = { url: stripMediaName(message.mediaUrl ?? "") };
    }
    const sent = await meta.sendMedia(creds, to, kind, ref, opts);
    if (body.trim()) await meta.sendText(creds, to, body, { humanAgent: opts.humanAgent });
    return sent;
  }

  /**
   * TikTok: solo texto e imagen (JPG/PNG, 3 MB), dentro de las 48 h desde el
   * último mensaje del cliente. Los botones y las listas van numerados en el
   * texto, porque TikTok no tiene respuestas rápidas; un pie de foto va detrás
   * de la imagen, en otro mensaje.
   */
  private async sendTikTok(message: {
    type: MessageType;
    content: string | null;
    mediaUrl: string | null;
    interactive: unknown;
    replyTo: { waMessageId: string | null } | null;
    conversation: {
      externalId: string | null;
      tiktokAccount: { id: string; businessId: string; accessToken: string; refreshToken: string; tokenExpiresAt: Date; refreshExpiresAt: Date } | null;
    };
  }): Promise<{ mid: string }> {
    if (!this.tiktok) throw new Error("La mensajería de TikTok no está disponible en este servidor");
    const acc = message.conversation.tiktokAccount;
    if (!acc) throw new Error("La cuenta de TikTok de esta conversación ya no está conectada");
    const thread = message.conversation.externalId;
    if (!thread) throw new Error("Esta conversación no tiene identificador de TikTok");
    const creds = { businessId: acc.businessId, accessToken: await this.tiktok.validToken(acc) };
    const replyTo = message.replyTo?.waMessageId ?? undefined;
    const body = message.content ?? "";
    const i = message.interactive as StoredInteractive | null;

    if (i?.buttons?.length || i?.list || i?.carousel) {
      const options = i.list
        ? i.list.rows.map((r) => r.title)
        : i.carousel
          ? i.carousel.cards.map((c) => c.body ?? c.button.title)
          : (i.buttons ?? []).map((b) => b.title);
      const text = [i.header, body, ...options.map((t, k) => `${k + 1}) ${t}`), i.footer].filter((t): t is string => !!t?.trim()).join("\n");
      const r = await this.tiktok.sendText(creds, thread, text, replyTo);
      return { mid: r.messageId };
    }
    if (message.type === MessageType.TEXT) {
      const r = await this.tiktok.sendText(creds, thread, body, replyTo);
      return { mid: r.messageId };
    }
    if (message.type !== MessageType.IMAGE && message.type !== MessageType.STICKER) {
      throw new Error("TikTok solo admite texto e imágenes (JPG o PNG de hasta 3 MB).");
    }
    const storageId = parseStorageRef(message.mediaUrl);
    let buffer: Buffer;
    let mimeType: string;
    let filename: string;
    if (storageId) {
      const file = await this.storage.read(storageId);
      if (!file) throw new Error("El archivo ya no está disponible en el almacenamiento");
      buffer = file.buffer;
      mimeType = file.mimeType;
      filename = file.fileName ?? storageId;
    } else {
      const res = await fetch(message.mediaUrl ?? "");
      if (!res.ok) throw new Error("No se pudo leer la imagen para enviarla a TikTok");
      buffer = Buffer.from(await res.arrayBuffer());
      mimeType = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0]!.trim();
      filename = "imagen";
    }
    const sent = await this.tiktok.sendImage(creds, thread, buffer, mimeType, filename, replyTo);
    if (body.trim()) await this.tiktok.sendText(creds, thread, body);
    return { mid: sent.messageId };
  }

  async markFailed(messageId: string, reason: string): Promise<void> {
    await this.prisma.message.update({
      where: { id: messageId },
      data: { status: MessageStatus.FAILED, errorReason: reason.slice(0, 500) },
    });
  }

  // ── Consultas para la bandeja ──────────────────────────────────
  async listConversations(
    userId: string,
    opts: ConversationsQuery,
    role?: string,
  ): Promise<ConversationDto[]> {
    const where = await this.conversationWhere(userId, opts, role);
    const cursor = opts.before ? parseConversationCursor(opts.before) : null;
    const rows = await this.prisma.conversation.findMany({
      where: cursor ? { AND: [where, afterConversation(cursor)] } : where,
      // Lo último que se envió, sea de quien sea (la fecha la mantiene la base).
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
      include: {
        contact: { include: { tags: { include: { tag: true } }, source: true } },
        assignedAgent: true,
        channel: true,
        metaPage: true,
        tiktokAccount: true,
        // El último mensaje, para la vista previa de la fila.
        messages: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { direction: true, type: true, content: true, note: true, author: true, createdAt: true },
        },
        // ¿Un asistente dejó un borrador de respuesta? Para marcarlo en la fila.
        replyDraft: { select: { id: true } },
      },
      take: CONVERSATION_PAGE,
    });
    return rows.map((c) => this.toConversationDto(c));
  }

  /**
   * Cuántos chats esperan a una persona (la IA los pasó y nadie respondió),
   * con el mismo alcance que la lista: un vendedor cuenta solo lo que ve.
   */
  async handoffCount(userId: string, role?: string): Promise<number> {
    return this.prisma.conversation.count({ where: await this.conversationWhere(userId, { filter: "handoff", reply: "all" }, role) });
  }

  /** Las condiciones de la bandeja: filtros elegidos y alcance de quien mira. */
  private async conversationWhere(userId: string, opts: ConversationsQuery, role?: string): Promise<Prisma.ConversationWhereInput> {
    const where: Prisma.ConversationWhereInput = {};

    // Estado: si se indica, filtra; si no, oculta las cerradas.
    if (opts.status) where.status = opts.status;
    else where.status = { not: "CLOSED" };

    // Asignación.
    if (opts.filter === "unassigned") where.assignedAgentId = null;
    else if (opts.filter === "mine") where.assignedAgentId = userId;
    // Esperan persona: la IA pasó el chat y nadie del equipo respondió todavía
    // (responder o cambiar el estado lo limpia). No basta «Sin responder»: el
    // aviso de traspaso que la IA le manda al cliente cuenta como respuesta.
    else if (opts.filter === "handoff") where.handoffAt = { not: null };

    // Estado de respuesta: pendientes (el contacto espera) vs respondidas.
    if (opts.reply === "pending") where.awaitingReply = true;
    else if (opts.reply === "replied") where.awaitingReply = false;

    // Vendedor concreto (del panel de filtros): manda sobre Todas/Sin asignar/Mías.
    if (opts.agentId) where.assignedAgentId = opts.agentId === FILTER_NONE ? null : opts.agentId;
    if (opts.channelId) where.channelId = opts.channelId;
    if (opts.from || opts.to) {
      where.lastMessageAt = {
        ...(opts.from ? { gte: new Date(opts.from) } : {}),
        ...(opts.to ? { lte: new Date(opts.to) } : {}),
      };
    }

    // Condiciones sobre el contacto: fuente, etiquetas y texto buscado.
    const contact: Prisma.ContactWhereInput = {};
    if (opts.tags?.length) {
      if (opts.tags.includes(FILTER_NONE)) contact.tags = { none: {} };
      else contact.AND = opts.tags.map((name) => ({ tags: { some: { tag: { name } } } }));
    }
    // Etapa del embudo: la de una oportunidad en curso del contacto (las
    // descartadas no cuentan). «Sin oportunidad» = no tiene ninguna en curso.
    if (opts.stageId) {
      contact.deals =
        opts.stageId === FILTER_NONE ? { none: { discardedAt: null } } : { some: { stageId: opts.stageId, discardedAt: null } };
    }
    if (opts.q) {
      contact.OR = [
        { name: { contains: opts.q, mode: "insensitive" } },
        { phone: { contains: opts.q.replace(/[^\d+]/g, "") || opts.q } },
        { waUsername: { contains: opts.q.replace(/^@/, ""), mode: "insensitive" } },
      ];
    }
    // Alcance del usuario (ver PermissionsService): todo, solo sus fuentes, o
    // solo lo asignado a él. Un admin siempre es "todo". Si filtra por fuente
    // y su alcance son fuentes, se cruza con las suyas (`in: []` = nada).
    const { perms, sourceIds } = role === "ADMIN" ? { perms: null, sourceIds: [] } : await this.perms.forUser(userId);
    if (perms?.scope === "sources") {
      let allowed = sourceIds;
      if (opts.sourceId) allowed = allowed.filter((id) => id === opts.sourceId);
      contact.sourceId = { in: allowed };
    } else {
      if (perms?.scope === "assigned") {
        // Solo ve lo suyo. Si pidió «Sin asignar» o los chats de otra persona,
        // no hay nada que enseñar (antes devolvía los suyos, como si el filtro
        // no existiera). `in: []` = nada.
        const asked = where.assignedAgentId;
        where.assignedAgentId = asked === undefined || asked === userId ? userId : { in: [] };
      }
      if (opts.sourceId) contact.sourceId = opts.sourceId === FILTER_NONE ? null : opts.sourceId;
    }
    if (Object.keys(contact).length) where.contact = contact;
    return where;
  }

  /** Alguien abrió el chat: los mensajes del contacto ya no cuentan como nuevos. */
  async markRead(id: string): Promise<ConversationDto> {
    const c = await this.prisma.conversation
      .update({
        where: { id },
        data: { unreadCount: 0, lastReadAt: new Date() },
        include: { contact: { include: { tags: { include: { tag: true } }, source: true } }, assignedAgent: true, channel: true, metaPage: true, tiktokAccount: true },
      })
      .catch(() => {
        throw new NotFoundException("Conversación no encontrada");
      });
    // Que las demás pestañas y compañeros dejen de ver el contador.
    this.notify(c.id);
    // Chat de soporte: el cliente ve que su mensaje fue leído.
    if (c.channelKind === SUPPORT_CHANNEL) this.support?.seenByTeamSoon(c);
    return this.toConversationDto(c);
  }

  async assignConversation(
    id: string,
    agentId: string | null,
  ): Promise<ConversationDto> {
    if (agentId) {
      const agent = await this.prisma.user.findUnique({ where: { id: agentId } });
      if (!agent) throw new NotFoundException("Agente no encontrado");
    }
    const c = await this.prisma.conversation
      .update({
        where: { id },
        data: { assignedAgentId: agentId },
        include: { contact: { include: { tags: { include: { tag: true } }, source: true } }, assignedAgent: true, channel: true, metaPage: true, tiktokAccount: true },
      })
      .catch(() => {
        throw new NotFoundException("Conversación no encontrada");
      });
    this.notify(c.id);
    return this.toConversationDto(c);
  }

  async setStatus(
    id: string,
    status: ConversationStatus,
  ): Promise<ConversationDto> {
    const c = await this.prisma.conversation
      .update({
        where: { id },
        data: {
          status,
          ...(status !== "PENDING" ? { handoffAt: null, handoffReason: null } : {}),
          // Un chat cerrado no recibe seguimientos.
          ...(status === "CLOSED" ? { followUpDueAt: null } : {}),
        },
        include: { contact: { include: { tags: { include: { tag: true } }, source: true } }, assignedAgent: true, channel: true, metaPage: true, tiktokAccount: true },
      })
      .catch(() => {
        throw new NotFoundException("Conversación no encontrada");
      });
    this.notify(c.id);
    // El copiloto actualiza la memoria del cliente en segundo plano.
    if (status === "CLOSED") {
      this.events.emit("conversation.closed", { conversationId: c.id, orgId: c.orgId });
    }
    return this.toConversationDto(c);
  }

  /** Quita el seguimiento automático programado; no vuelve hasta que el cliente escriba. */
  async cancelFollowUp(id: string): Promise<ConversationDto> {
    const c = await this.prisma.conversation
      .update({
        where: { id },
        // También apaga el seguimiento activado a mano en este chat.
        data: { followUpStep: FOLLOW_UP_CANCELLED, followUpDueAt: null, followUpManual: false },
        include: { contact: { include: { tags: { include: { tag: true } }, source: true } }, assignedAgent: true, channel: true, metaPage: true, tiktokAccount: true },
      })
      .catch(() => {
        throw new NotFoundException("Conversación no encontrada");
      });
    this.notify(c.id);
    return this.toConversationDto(c);
  }

  // ── Borrador de un asistente de IA ─────────────────────────────
  /** El borrador de respuesta que dejó un asistente en este chat, si hay. */
  async getDraft(conversationId: string): Promise<ReplyDraftDto | null> {
    const d = await this.prisma.replyDraft.findUnique({ where: { conversationId } });
    return d ? { text: d.text, by: d.by, createdAt: d.createdAt.toISOString() } : null;
  }

  /** Se usó (pasó al cuadro de escribir) o se descartó: en los dos casos deja de mostrarse. */
  async discardDraft(conversationId: string): Promise<{ ok: true }> {
    const { count } = await this.prisma.replyDraft.deleteMany({ where: { conversationId } });
    if (count) this.notify(conversationId);
    return { ok: true };
  }

  // ── Notas internas ─────────────────────────────────────────────
  async listNotes(conversationId: string): Promise<NoteDto[]> {
    const rows = await this.prisma.note.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
      include: { author: true },
    });
    return rows.map((n) => ({
      id: n.id,
      body: n.body,
      author: { id: n.author.id, name: n.author.name },
      createdAt: n.createdAt.toISOString(),
    }));
  }

  async addNote(
    conversationId: string,
    authorId: string,
    body: string,
  ): Promise<NoteDto> {
    const n = await this.prisma.note.create({
      data: { conversationId, authorId, body },
      include: { author: true },
    });
    return {
      id: n.id,
      body: n.body,
      author: { id: n.author.id, name: n.author.name },
      createdAt: n.createdAt.toISOString(),
    };
  }

  private toConversationDto(c: {
    id: string;
    status: string;
    aiMode: string;
    aiPausedUntil: Date | null;
    awaitingReply: boolean;
    followUpStep?: number;
    followUpDueAt?: Date | null;
    followUpManual?: boolean;
    handoffAt?: Date | null;
    handoffReason?: string | null;
    windowExpiresAt: Date | null;
    lastMessageAt: Date | null;
    lastInboundAt?: Date | null;
    unreadCount?: number;
    contact: {
      id: string;
      phone: string;
      name: string | null;
      waUsername?: string | null;
      tags?: { tag: { name: string; color: string | null } }[];
      source?: { id: string; name: string; color: string | null; kind?: string | null } | null;
      // Los campos del contacto; de aquí sale el formulario de Meta que llenó.
      metadata?: unknown;
    };
    assignedAgent: { id: string; name: string | null } | null;
    channel?: {
      id: string;
      label: string | null;
      displayPhoneNumber: string | null;
    } | null;
    channelKind?: string;
    metaPage?: { id: string; name: string; instagramUsername: string | null } | null;
    tiktokAccount?: { id: string; username: string | null; displayName: string | null } | null;
    // Solo el listado lo trae (take: 1); el resto de llamadas no lo necesita.
    messages?: {
      direction: string;
      type: string;
      content: string | null;
      note?: string | null;
      author: string;
      createdAt: Date;
    }[];
    referral?: unknown;
    // Solo el listado lo trae.
    replyDraft?: { id: string } | null;
  }): ConversationDto {
    const now = new Date();
    const last = c.messages?.[0];
    return {
      id: c.id,
      status: c.status as ConversationStatus,
      hasDraft: !!c.replyDraft,
      unreadCount: c.unreadCount ?? 0,
      handoffAt: c.handoffAt?.toISOString() ?? null,
      handoffReason: c.handoffReason ?? null,
      ad: adSummaryOf(c.referral),
      followUpStep: c.followUpStep ?? 0,
      followUpDueAt: c.followUpDueAt?.toISOString() ?? null,
      followUpManual: c.followUpManual ?? false,
      lastMessage: last
        ? {
            direction: last.direction as MessageDirection,
            type: last.type as MessageType,
            author: last.author as MessageAuthor,
            text: last.content ?? last.note ?? null,
            at: last.createdAt.toISOString(),
          }
        : null,
      contact: {
        id: c.contact.id,
        phone: c.contact.phone,
        name: c.contact.name,
        waUsername: c.contact.waUsername ?? null,
        tags: (c.contact.tags ?? []).map((ct) => ({
          name: ct.tag.name,
          color: ct.tag.color,
        })),
        source: c.contact.source
          ? {
              id: c.contact.source.id,
              name: c.contact.source.name,
              color: c.contact.source.color,
              kind: c.contact.source.kind ?? null,
            }
          : null,
        form: formName(c.contact.metadata),
      },
      assignedAgent: c.assignedAgent
        ? { id: c.assignedAgent.id, name: c.assignedAgent.name }
        : null,
      channel: c.channel
        ? {
            id: c.channel.id,
            kind: "whatsapp",
            label: c.channel.label,
            displayPhoneNumber: c.channel.displayPhoneNumber,
          }
        : c.metaPage && c.channelKind && c.channelKind !== "whatsapp"
          ? {
              id: c.metaPage.id,
              kind: c.channelKind as ChannelKind,
              label: c.channelKind === "instagram" ? `@${c.metaPage.instagramUsername ?? c.metaPage.name}` : c.metaPage.name,
              displayPhoneNumber: null,
            }
          : c.channelKind === SUPPORT_CHANNEL
            ? { id: SUPPORT_CHANNEL, kind: SUPPORT_CHANNEL, label: "Soporte de la app", displayPhoneNumber: null }
          : c.tiktokAccount && c.channelKind === "tiktok"
            ? {
                id: c.tiktokAccount.id,
                kind: "tiktok",
                label: c.tiktokAccount.username ? `@${c.tiktokAccount.username}` : (c.tiktokAccount.displayName ?? "TikTok"),
                displayPhoneNumber: null,
              }
            : null,
      aiMode: c.aiMode as AiMode,
      aiPaused: !!c.aiPausedUntil && c.aiPausedUntil > now,
      awaitingReply: c.awaitingReply,
      windowExpiresAt: c.windowExpiresAt?.toISOString() ?? null,
      // El chat de soporte de la app no tiene ventana de 24 h.
      windowOpen: c.channelKind === SUPPORT_CHANNEL || (!!c.windowExpiresAt && c.windowExpiresAt > now),
      lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
      lastInboundAt: c.lastInboundAt?.toISOString() ?? null,
    };
  }

  /**
   * Los mensajes del chat, del más antiguo al más reciente. Con tope: los
   * ÚLTIMOS. Hasta el 2026-12-07 eran los primeros, y en un chat largo (o con
   * el historial que trae la coexistencia, que entra con su fecha original) lo
   * nuevo dejaba de verse al abrirlo.
   */
  async getMessages(conversationId: string): Promise<MessageDto[]> {
    const latest = await this.prisma.message.findMany({
      where: { conversationId },
      // Del más reciente hacia atrás para quedarse con los últimos; el id desempata fechas iguales.
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: CHAT_MESSAGES,
      // Lo justo para pintar la cita, como en WhatsApp.
      include: {
        replyTo: { select: { id: true, content: true, note: true, type: true, direction: true } },
        // Para enseñar como foto, video o documento el archivo de una plantilla.
        template: { select: { header: true } },
      },
    });
    return latest.reverse().map((m) => this.toMessageDto(m));
  }

  /**
   * Las conversaciones anteriores del mismo cliente (las que se abrieron antes
   * que esta), de la más antigua a la más reciente. Tras cerrar un chat, el
   * siguiente mensaje del cliente abre otro: sin esto, quien lo atiende no ve
   * lo que ya se habló. Sin `full` va solo el resumen (se pide en cada chat
   * que se abre); con `full`, también los últimos mensajes de cada una.
   */
  async earlierConversations(conversationId: string, full: boolean): Promise<EarlierConversation[]> {
    const current = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { contactId: true, createdAt: true },
    });
    if (!current) throw new NotFoundException("Conversación no encontrada");
    const found = await this.prisma.conversation.findMany({
      where: { contactId: current.contactId, id: { not: conversationId }, createdAt: { lt: current.createdAt } },
      // Las últimas primero, para quedarse con las más recientes si hay muchas.
      orderBy: { createdAt: "desc" },
      take: EARLIER_CONVERSATIONS,
      select: {
        id: true,
        status: true,
        createdAt: true,
        lastMessageAt: true,
        assignedAgent: { select: { name: true } },
        _count: { select: { messages: true } },
      },
    });
    // Una conversación que se abrió y no llegó a tener mensajes no cuenta nada.
    const rows = found.filter((c) => c._count.messages > 0);
    const messages =
      full && rows.length
        ? await this.prisma.message.findMany({
            where: { conversationId: { in: rows.map((c) => c.id) } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: EARLIER_CONVERSATIONS * EARLIER_MESSAGES,
            include: {
              replyTo: { select: { id: true, content: true, note: true, type: true, direction: true } },
              template: { select: { header: true } },
            },
          })
        : [];
    return rows.reverse().map((c) => ({
      id: c.id,
      status: c.status as ConversationStatus,
      startedAt: c.createdAt.toISOString(),
      lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
      agentName: c.assignedAgent?.name ?? null,
      messageCount: c._count.messages,
      // Vienen del más reciente al más antiguo: los últimos de cada una, en orden de tiempo.
      messages: messages
        .filter((m) => m.conversationId === c.id)
        .slice(0, EARLIER_MESSAGES)
        .reverse()
        .map((m) => this.toMessageDto(m)),
    }));
  }

  /** Mensajes sin leer en la bandeja (y en cuántas conversaciones). */
  async unreadCount(): Promise<UnreadCount> {
    const agg = await this.prisma.conversation.aggregate({
      where: { status: { not: "CLOSED" }, unreadCount: { gt: 0 } },
      _sum: { unreadCount: true },
      _count: { _all: true },
    });
    return { unread: agg._sum.unreadCount ?? 0, conversations: agg._count._all };
  }

  private toMessageDto(m: {
    id: string;
    direction: string;
    type: string;
    author: string;
    content: string | null;
    mediaUrl: string | null;
    mediaPurgedAt?: Date | null;
    transcript?: string | null;
    note?: string | null;
    replyTo?: {
      id: string;
      content: string | null;
      note?: string | null;
      type: MessageType;
      direction: MessageDirection;
    } | null;
    reaction?: string | null;
    status: string;
    errorReason?: string | null;
    template?: { header: unknown } | null;
    createdAt: Date;
    interactive?: unknown;
    referral?: unknown;
    aiRunId?: string | null;
  }): MessageDto {
    const interactive = m.interactive as {
      buttons?: { id: string; title: string }[];
    } | null;
    const header = m.type === MessageType.TEMPLATE ? ((m.template?.header as TemplateHeader | null | undefined) ?? null) : null;
    return {
      id: m.id,
      direction: m.direction as MessageDirection,
      type: m.type as MessageType,
      author: m.author as MessageAuthor,
      content: m.content,
      mediaUrl: m.mediaUrl,
      mediaKind: m.mediaUrl && isMediaHeader(header) ? header.format : null,
      mediaPurgedAt: m.mediaPurgedAt?.toISOString() ?? null,
      transcript: m.transcript ?? null,
      note: m.note ?? null,
      buttons: interactive?.buttons?.length ? interactive.buttons : null,
      ad: adSummaryOf(m.referral),
      aiRunId: m.aiRunId ?? null,
      replyTo: m.replyTo
        ? {
            id: m.replyTo.id,
            content: m.replyTo.content,
            note: m.replyTo.note ?? null,
            type: m.replyTo.type,
            direction: m.replyTo.direction,
          }
        : null,
      reaction: m.reaction ?? null,
      status: m.status as MessageStatus,
      failedReason: m.status === MessageStatus.FAILED ? (m.errorReason ?? null) : null,
      createdAt: m.createdAt.toISOString(),
    };
  }
}

