import { Inject, Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { explainWhatsappError, isWaUserId, parseGraphError } from "@crm/shared";
import type {
  DownloadedMedia,
  InteractiveButton,
  OutboundMediaKind,
  SendResult,
  TemplateSendSpec,
  WhatsAppProvider,
} from "../whatsapp-provider.interface";
import {
  WhatsappConnectionService,
  type WhatsappCreds,
} from "../whatsapp-connection.service";
import {
  STORAGE_PROVIDER,
  toStorageRef,
  type StorageProvider,
} from "../../../infra/storage/storage.provider";
import {
  RouteMemory,
  failureToTell,
  marketingApiEnabled,
  retryRoute,
  routeFor,
  type RouteFailure,
  type SendRoute,
} from "../marketing-route.rules";

/**
 * Adaptador de la WhatsApp Business Cloud API (Meta).
 * Resuelve las credenciales en cada envío desde la conexión activa
 * (Embedded Signup en BD) o, en su defecto, del .env. Si no hay credenciales,
 * funciona en modo simulado (registra en log y devuelve un id sintético),
 * así el CRM nunca se rompe por no estar conectado todavía.
 */
@Injectable()
export class MetaWhatsAppProvider implements WhatsAppProvider {
  readonly name = "meta";
  private readonly logger = new Logger("WhatsApp");
  /** Plantillas que la vía de marketing acaba de rechazar: un rato van por la de siempre. */
  private readonly viaCloud = new RouteMemory();
  /** Plantillas que Meta trata como marketing aunque aquí consten con otra categoría. */
  private readonly asMarketing = new RouteMemory(60 * 60_000);

  constructor(
    private readonly connection: WhatsappConnectionService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {}

  async sendText(
    to: string,
    text: string,
    fromPhoneNumberId?: string,
    replyToWaMessageId?: string,
  ): Promise<SendResult> {
    const creds = await this.connection.resolveCreds(fromPhoneNumberId);
    if (!creds) return this.simulate("text", to, text);
    return this.post(creds, {
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text },
      // `context` es lo que hace que WhatsApp pinte la cita en el móvil.
      ...(replyToWaMessageId
        ? { context: { message_id: replyToWaMessageId } }
        : {}),
    });
  }

  async sendMedia(
    to: string,
    kind: OutboundMediaKind,
    mediaUrl: string,
    caption?: string,
    fromPhoneNumberId?: string,
    filename?: string,
  ): Promise<SendResult> {
    const creds = await this.connection.resolveCreds(fromPhoneNumberId);
    if (!creds) return this.simulate(kind, to, mediaUrl);
    const key = kind.toLowerCase();
    return this.post(creds, {
      messaging_product: "whatsapp",
      to,
      type: key,
      // El audio no admite pie de foto.
      [key]: { link: mediaUrl, ...(caption && kind !== "AUDIO" ? { caption } : {}), ...(filename && kind === "DOCUMENT" ? { filename } : {}) },
    });
  }

  async sendTemplate(
    to: string,
    spec: TemplateSendSpec,
    fromPhoneNumberId?: string,
  ): Promise<SendResult> {
    const creds = await this.connection.resolveCreds(fromPhoneNumberId);
    if (!creds) return this.simulate("template", to, spec.name);
    const components = buildTemplateComponents(spec);
    // Las de marketing salen por la API de mensajes de marketing de Meta
    // (ver marketing-route.rules.ts); el resto, por la vía de siempre.
    const key = `${creds.phoneNumberId}:${spec.name}:${spec.language}`;
    const route = routeFor({
      category: this.asMarketing.skip(key) ? "MARKETING" : spec.category,
      to,
      enabled: marketingApiEnabled(),
      skip: this.viaCloud.skip(key),
    });
    return this.post(
      creds,
      {
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: {
          name: spec.name,
          language: { code: spec.language },
          ...(components.length ? { components } : {}),
        },
      },
      { route, key },
    );
  }

  async sendInteractiveButtons(
    to: string,
    body: string,
    buttons: InteractiveButton[],
    options?: { header?: string; footer?: string },
    fromPhoneNumberId?: string,
  ): Promise<SendResult> {
    const creds = await this.connection.resolveCreds(fromPhoneNumberId);
    if (!creds) return this.simulate("interactive", to, body);
    return this.post(creds, {
      messaging_product: "whatsapp",
      to,
      type: "interactive",
      interactive: {
        type: "button",
        ...(options?.header
          ? { header: { type: "text", text: options.header } }
          : {}),
        body: { text: body },
        ...(options?.footer ? { footer: { text: options.footer } } : {}),
        action: {
          buttons: buttons.map((b) => ({
            type: "reply",
            reply: { id: b.id, title: b.title },
          })),
        },
      },
    });
  }

  async sendReaction(
    to: string,
    targetWaMessageId: string,
    emoji: string,
    fromPhoneNumberId?: string,
  ): Promise<SendResult> {
    const creds = await this.connection.resolveCreds(fromPhoneNumberId);
    if (!creds) return this.simulate("reaction", to, emoji);
    return this.post(creds, {
      messaging_product: "whatsapp",
      to,
      type: "reaction",
      reaction: { message_id: targetWaMessageId, emoji },
    });
  }

  /**
   * Marca como leído + "escribiendo…". Comparte endpoint con los envíos pero
   * NO devuelve waMessageId (responde {"success":true}), por eso no reutiliza
   * `post`. Un fallo aquí es cosmético: nunca debe tumbar la respuesta.
   * https://developers.facebook.com/docs/whatsapp/cloud-api/typing-indicators/
   */
  async sendTypingIndicator(
    waMessageId: string,
    fromPhoneNumberId?: string,
  ): Promise<void> {
    const creds = await this.connection.resolveCreds(fromPhoneNumberId);
    if (!creds) return;
    try {
      const res = await fetch(
        `https://graph.facebook.com/${creds.version}/${creds.phoneNumberId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${creds.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            status: "read",
            message_id: waMessageId,
            typing_indicator: { type: "text" },
          }),
        },
      );
      if (!res.ok) {
        this.logger.warn(
          `Indicador de escritura ${res.status}: ${(await res.text()).slice(0, 160)}`,
        );
      }
    } catch (e) {
      this.logger.warn(`Indicador de escritura falló: ${(e as Error).message}`);
    }
  }

  async downloadMedia(
    mediaId: string,
    fromPhoneNumberId?: string,
  ): Promise<DownloadedMedia> {
    const creds = await this.connection.resolveCreds(fromPhoneNumberId);
    if (!creds) {
      // Sin credenciales no hay forma de bajar el archivo: el mensaje entra sin
      // medio (la bandeja lo marca «no disponible») y aquí queda el porqué.
      this.logger.warn(
        `No se pudo descargar el medio ${mediaId}: el número ${fromPhoneNumberId ?? "(sin phone_number_id)"} no tiene token de acceso`,
      );
      return {
        url: `https://example.invalid/media/${mediaId}`,
        mimeType: "application/octet-stream",
      };
    }
    // Dos pasos: primero los metadatos (que traen una URL temporal), y luego
    // el binario. Esa URL exige el token y caduca, así que no sirve para
    // guardarla: hay que descargar y almacenar el contenido.
    const res = await fetch(
      `https://graph.facebook.com/${creds.version}/${mediaId}`,
      { headers: { Authorization: `Bearer ${creds.token}` } },
    );
    if (!res.ok) throw new Error(`Meta media lookup ${res.status}`);
    const meta = (await res.json()) as { url: string; mime_type: string };

    const bin = await fetch(meta.url, {
      headers: { Authorization: `Bearer ${creds.token}` },
    });
    if (!bin.ok) throw new Error(`Meta media download ${bin.status}`);
    const buffer = Buffer.from(await bin.arrayBuffer());

    const stored = await this.storage.save(buffer, meta.mime_type, mediaId);
    return { url: toStorageRef(stored.id), mimeType: stored.mimeType };
  }

  async uploadMedia(
    buffer: Buffer,
    mimeType: string,
    filename: string,
    fromPhoneNumberId?: string,
  ): Promise<string> {
    const creds = await this.connection.resolveCreds(fromPhoneNumberId);
    if (!creds) return `simulated-media-${Date.now()}`;

    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", mimeType);
    form.append("file", new Blob([buffer], { type: mimeType }), filename);

    const res = await fetch(
      `https://graph.facebook.com/${creds.version}/${creds.phoneNumberId}/media`,
      {
        method: "POST",
        // Sin Content-Type: fetch pone el boundary del multipart por su cuenta.
        headers: { Authorization: `Bearer ${creds.token}` },
        body: form,
      },
    );
    if (!res.ok) {
      const err = await res.text();
      this.logger.error(`Subida de medio ${res.status}: ${err.slice(0, 200)}`);
      throw new Error(`No se pudo subir el archivo a WhatsApp (${res.status})`);
    }
    const data = (await res.json()) as { id?: string };
    if (!data.id) throw new Error("Meta no devolvió el id del medio");
    return data.id;
  }

  async sendMediaById(
    to: string,
    kind: OutboundMediaKind,
    mediaId: string,
    caption?: string,
    fromPhoneNumberId?: string,
    filename?: string,
  ): Promise<SendResult> {
    const creds = await this.connection.resolveCreds(fromPhoneNumberId);
    if (!creds) return this.simulate(kind, to, mediaId);
    const key = kind.toLowerCase();
    return this.post(creds, {
      messaging_product: "whatsapp",
      to,
      type: key,
      [key]: { id: mediaId, ...(caption && kind !== "AUDIO" ? { caption } : {}), ...(filename && kind === "DOCUMENT" ? { filename } : {}) },
    });
  }

  async sendInteractive(
    to: string,
    interactive: Record<string, unknown>,
    fromPhoneNumberId?: string,
  ): Promise<SendResult> {
    const creds = await this.connection.resolveCreds(fromPhoneNumberId);
    if (!creds) return this.simulate(`interactive:${String(interactive.type)}`, to, JSON.stringify(interactive).slice(0, 200));
    return this.post(creds, { messaging_product: "whatsapp", recipient_type: "individual", to, type: "interactive", interactive });
  }

  private async post(
    creds: WhatsappCreds,
    body: Record<string, unknown>,
    /** Solo las plantillas eligen vía, y pueden cambiarla una vez tras un rechazo. */
    template?: { route: SendRoute; key: string },
  ): Promise<SendResult> {
    const route = template?.route ?? "messages";
    const first = await this.call(creds, body, route);
    if (first.ok) return { waMessageId: first.id };
    let failure = first;
    const other = template ? retryRoute(route, first, marketingApiEnabled()) : null;
    if (template && other) {
      const second = await this.call(creds, body, other);
      if (second.ok) {
        // Quedó claro por dónde sale esta plantilla: los siguientes envíos van
        // directos y no repiten el intento fallido en cada destinatario.
        (other === "messages" ? this.viaCloud : this.asMarketing).remember(template.key);
        this.logger.warn(
          `Plantilla ${template.key}: /${route} la rechazó (${first.code ?? `HTTP ${first.status}`}) y salió por /${other}`,
        );
        return { waMessageId: second.id };
      }
      if (failureToTell(first, second) === "second") failure = second;
    }
    this.logger.error(`Meta send ${failure.status}: ${failure.raw}`);
    // OAuthException 190 = token inválido o caducado. Se marca el canal
    // para que la UI lo muestre en rojo en vez de seguir diciendo que
    // está conectado mientras nada sale.
    if (this.isAuthError(failure.status, failure.raw)) {
      await this.connection.markError(
        creds.phoneNumberId,
        "Token caducado o inválido. Vuelve a conectar el número.",
      );
    }
    // Lo que se guarda en el mensaje y ve quien envía: qué pasó y qué hacer,
    // con el código de Meta para buscarlo.
    const info = parseGraphError(failure.raw);
    throw new Error(info ? explainWhatsappError(info) : `Meta rechazó el envío (HTTP ${failure.status})`);
  }

  /** Un intento por una vía: el id del mensaje, o el rechazo de Meta tal cual. */
  private async call(
    creds: WhatsappCreds,
    body: Record<string, unknown>,
    route: SendRoute,
  ): Promise<{ ok: true; id: string } | ({ ok: false; raw: string } & RouteFailure)> {
    // La API de mensajes de marketing pide decir que el destinatario es una persona.
    const payload = route === "marketing_messages" ? { recipient_type: "individual", ...body } : body;
    const res = await fetch(
      `https://graph.facebook.com/${creds.version}/${creds.phoneNumberId}/${route}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(withRecipient(payload)),
      },
    );
    if (!res.ok) {
      const raw = await res.text();
      return { ok: false, status: res.status, raw, code: parseGraphError(raw)?.code ?? null };
    }
    const data = (await res.json()) as { messages?: { id: string }[] };
    return { ok: true, id: data.messages?.[0]?.id ?? "" };
  }

  // Meta devuelve 401 con code 190 cuando el token murió.
  private isAuthError(status: number, body: string): boolean {
    if (status !== 401 && status !== 403) return false;
    try {
      const parsed = JSON.parse(body) as { error?: { code?: number } };
      return parsed.error?.code === 190;
    } catch {
      return true; // 401 sin cuerpo legible: se asume problema de auth
    }
  }

  private simulate(kind: string, to: string, body: string): SendResult {
    const waMessageId = `wamid.sim.${randomUUID()}`;
    this.logger.warn(
      `[sin conexión WhatsApp] → [${kind}] a ${to}: "${body}" (${waMessageId})`,
    );
    return { waMessageId };
  }
}

/**
 * A quien escribe con usuario de WhatsApp sin compartir su número se le
 * contesta por su identificador: va en `recipient`, no en `to`.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids/
 */
export function withRecipient(body: Record<string, unknown>): Record<string, unknown> {
  if (typeof body.to !== "string" || !isWaUserId(body.to)) return body;
  const { to, ...rest } = body;
  return { ...rest, recipient: to };
}

/**
 * Traduce una plantilla rellenada al array `components` que espera Meta.
 * Los botones se referencian por su posición (zero-indexed) y solo se envían
 * los que llevan algo dinámico: URL con sufijo y código de cupón.
 */
export function buildTemplateComponents(
  spec: TemplateSendSpec,
): Record<string, unknown>[] {
  const components: Record<string, unknown>[] = [];
  const header = spec.header;

  if (header?.format === "TEXT" && spec.headerTextParam) {
    components.push({
      type: "header",
      parameters: [
        {
          type: "text",
          text: spec.headerTextParam,
          ...(spec.headerParamName ? { parameter_name: spec.headerParamName } : {}),
        },
      ],
    });
  } else if (
    header &&
    (header.format === "IMAGE" ||
      header.format === "VIDEO" ||
      header.format === "DOCUMENT") &&
    spec.headerMedia
  ) {
    const kind = header.format.toLowerCase();
    const media: Record<string, string> = {};
    if (spec.headerMedia.id) media.id = spec.headerMedia.id;
    if (spec.headerMedia.link) media.link = spec.headerMedia.link;
    if (kind === "document" && spec.headerMedia.filename) {
      media.filename = spec.headerMedia.filename;
    }
    components.push({
      type: "header",
      parameters: [{ type: kind, [kind]: media }],
    });
  } else if (header?.format === "LOCATION" && spec.headerLocation) {
    components.push({
      type: "header",
      parameters: [{ type: "location", location: spec.headerLocation }],
    });
  }

  if (spec.bodyParams.length) {
    components.push({
      type: "body",
      // Plantilla con variables con nombre: cada valor lleva el suyo.
      parameters: spec.bodyParams.map((text, i) => ({
        type: "text",
        text,
        ...(spec.bodyParamNames?.[i] ? { parameter_name: spec.bodyParamNames[i] } : {}),
      })),
    });
  }

  spec.buttons.forEach((button, index) => {
    if (button.type === "URL") {
      const value = spec.urlButtonParams?.find((p) => p.index === index)?.value;
      // Solo lleva parámetro si la URL termina en un hueco {{1}}.
      if (value && button.url.includes("{{")) {
        components.push({
          type: "button",
          sub_type: "url",
          index: String(index),
          parameters: [{ type: "text", text: value }],
        });
      }
    } else if (button.type === "COPY_CODE") {
      components.push({
        type: "button",
        sub_type: "copy_code",
        index: String(index),
        parameters: [{ type: "coupon_code", coupon_code: button.example }],
      });
    } else if (button.type === "FLOW") {
      // El token vuelve con las respuestas: así se sabe de qué plantilla son.
      components.push({
        type: "button",
        sub_type: "flow",
        index: String(index),
        parameters: [{ type: "action", action: { flow_token: spec.flowToken ?? "unused" } }],
      });
    }
  });

  // Carrusel: Meta pide el archivo de cada tarjeta en cada envío. Las
  // respuestas rápidas llevan su texto de payload para saber qué se pulsó.
  if (spec.cards?.length) {
    components.push({
      type: "carousel",
      cards: spec.cards.map((card, cardIndex) => {
        const kind = card.format.toLowerCase();
        const media: Record<string, string> = {};
        if (card.media.id) media.id = card.media.id;
        if (card.media.link) media.link = card.media.link;
        return {
          card_index: cardIndex,
          components: [
            { type: "header", parameters: [{ type: kind, [kind]: media }] },
            ...card.buttons.flatMap((b, index) =>
              b.type === "QUICK_REPLY"
                ? [{ type: "button", sub_type: "quick_reply", index: String(index), parameters: [{ type: "payload", payload: b.text }] }]
                : [],
            ),
          ],
        };
      }),
    });
  }

  return components;
}
