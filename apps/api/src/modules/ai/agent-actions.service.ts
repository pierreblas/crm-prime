import { Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { Prisma } from "@prisma/client";
import {
  contactCurrency,
  formatMoney,
  priceFor,
  countryFromPhone,
  COUNTRIES,
  directFileUrl,
  MessageAuthor,
  MessageType,
  paymentMethodsFor,
  paymentMethodsText,
  productFileName,
  readProductFile,
  withMediaName,
  type CountryInfo,
  type ResolveActionsResult,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { withContactLock } from "../../infra/prisma/contact-lock";
import { parseStorageRef, STORAGE_PROVIDER, type StorageProvider } from "../../infra/storage/storage.provider";
import { runAsActor } from "../../infra/tenant/actor";
import { TenantService } from "../../infra/tenant/tenant.service";
import { MessagingService } from "../messaging/messaging.service";
import { BookingsService } from "../bookings/bookings.service";
import { checkFileLink, fileKind } from "../products/file-link";
import { FOLLOW_UP_STOPPED } from "./follow-up.rules";
import { isActionTool, type ToolContext } from "./tools.registry";

// Lo que se guarda en AiToolCall.input para poder re-ejecutar tras aprobar.
type ActionInput = Record<string, unknown>;

/** Para las acciones que le mandan algo al cliente. */
export interface SendContext {
  /** La respuesta de la IA a la que pertenece: «¿Por qué respondió esto?» y saber que lo mandó el agente. */
  aiRunId?: string;
  /** Con el texto que llevaba (vacío si iba sin él), cuando ya salió. */
  onSent?: (text: string) => void;
}

/**
 * Ejecuta las acciones que la IA pide sobre el CRM (etiquetar, mover de
 * etapa, actualizar la ficha, asignar vendedor) y gestiona su aprobación.
 *
 * Reglas:
 *  - En AUTOPILOT se aplican al momento (AiToolCall queda en EXECUTED).
 *  - En COPILOT quedan en PENDING_APPROVAL y solo se aplican cuando el
 *    agente humano envía la respuesta; si la descarta, pasan a REJECTED.
 *  - En el playground no se toca la BD: solo se describe lo que haría.
 */
const LEAD_LABEL: Record<string, string> = { potential: "potencial", purchase: "compra", lost: "perdido" };
/** Lo que el agente lee tras enviar los métodos: que no repita (ni reescriba) un número. */
const PAYMENT_SENT_HINT =
  "El cliente ya tiene los datos exactos en un mensaje aparte: no los repitas ni escribas tú ningún número, cuenta o enlace. Sigue con lo demás (por ejemplo, dile que te envíe el comprobante cuando pague).";

/** El motivo que da el modelo, en una línea y sin alargarse: va a una nota que lee el equipo. */
const reasonOf = (input: ActionInput): string =>
  String(input.reason ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/, "")
    .slice(0, 200);

/** Para que el modelo sepa qué texto ya leyó el cliente. */
const sentWith = (caption: string | undefined) => (caption ? ` con el texto «${caption}»: el cliente ya lo leyó, no lo escribas otra vez` : "");

@Injectable()
export class AgentActionsService {
  private readonly logger = new Logger("AgentActions");

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly messaging: MessagingService,
    private readonly events: EventEmitter2,
    private readonly bookings: BookingsService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {}

  // Valores reales del workspace para construir los esquemas de las tools.
  async loadContext(): Promise<ToolContext> {
    const [tags, stages, sellers, customFields, products, leadStages, booking, productFields, payments] = await Promise.all([
      this.prisma.tag.findMany({
        select: { name: true },
        orderBy: { name: "asc" },
      }),
      // El agente trabaja sobre el embudo predeterminado.
      this.prisma.pipelineStage.findMany({
        where: { pipeline: { isDefault: true } },
        select: { name: true },
        orderBy: { order: "asc" },
      }),
      this.prisma.user.findMany({
        where: { isActive: true },
        select: { name: true, email: true },
        orderBy: { name: "asc" },
      }),
      this.prisma.customField.findMany({
        select: { key: true, label: true, options: true },
        orderBy: { order: "asc" },
      }),
      // Solo los que tienen foto: son los únicos que se pueden enviar.
      this.prisma.product.findMany({
        where: { isActive: true, imageUrl: { not: null } },
        select: { name: true },
        orderBy: { name: "asc" },
        take: 100,
      }),
      // Etapas con rol (potencial / ganada / perdida): habilitan mark_lead.
      this.prisma.pipelineStage.findMany({
        where: { OR: [{ isQualified: true }, { isWon: true }, { isLost: true }] },
        select: { isQualified: true, isWon: true, isLost: true },
      }),
      // Servicios de la agenda que se pueden reservar ya.
      this.bookings.agentCatalog(),
      // Campos de producto que ve la IA: con ellos search_products dice qué dato pide el cliente.
      this.prisma.productField.findMany({
        where: { aiVisible: true },
        select: { key: true, label: true, type: true },
        orderBy: { order: "asc" },
      }),
      // Métodos de pago activos: habilitan send_payment_methods.
      this.prisma.paymentMethod.findMany({
        where: { isActive: true },
        select: { name: true, countries: true },
        orderBy: { order: "asc" },
      }),
    ]);
    const leadStatuses = [
      ...(leadStages.some((s) => s.isQualified) ? ["potential"] : []),
      ...(leadStages.some((s) => s.isWon) ? ["purchase"] : []),
      ...(leadStages.some((s) => s.isLost) ? ["lost"] : []),
    ];

    return {
      tags: tags.map((t) => t.name),
      stages: stages.map((s) => s.name),
      sellers: sellers.map((u) => u.name ?? u.email),
      customFields,
      productsWithImage: products.map((p) => p.name),
      productFiles: await this.productFiles(productFields),
      leadStatuses,
      bookingServices: booking.services,
      bookingStaff: booking.staff,
      productFields: productFields.map((f) => f.label),
      paymentMethods: [...new Set(payments.map((p) => p.name))],
      paymentCountries: COUNTRIES.filter((c) => payments.some((p) => p.countries.includes(c.code))).map((c) => c.name),
    };
  }

  // Texto corto para la UI y para devolverle al modelo como tool_result.
  summarize(tool: string, input: ActionInput): string {
    switch (tool) {
      case "add_tag":
        return `Poner la etiqueta «${String(input.tag)}»`;
      case "remove_tag":
        return `Quitar la etiqueta «${String(input.tag)}»`;
      case "move_deal_stage":
        return `Mover el pipeline a «${String(input.stage)}»${
          input.reason ? ` (${String(input.reason)})` : ""
        }`;
      case "assign_to_seller":
        return `Asignar a «${String(input.seller)}»`;
      case "mark_lead":
        return `Marcar como ${LEAD_LABEL[String(input.status)] ?? String(input.status)}${
          input.status === "purchase" && input.product ? ` de «${String(input.product)}»` : ""
        }${input.reason ? ` (${String(input.reason)})` : ""}`;
      case "stop_follow_up":
        return `Dejar de hacer seguimiento${input.reason ? ` (${String(input.reason)})` : ""}`;
      case "resume_follow_up":
        return `Reanudar el seguimiento${input.reason ? ` (${String(input.reason)})` : ""}`;
      case "send_product_image":
        return `Enviar la foto de «${String(input.product)}»`;
      case "send_product_file":
        return `Enviar «${String(input.file ?? "el archivo")}» de «${String(input.product)}»`;
      case "send_payment_methods": {
        const only = Array.isArray(input.methods) ? input.methods.map(String).filter(Boolean) : [];
        return `Enviar los métodos de pago${only.length ? ` (${only.join(", ")})` : ""}${input.country ? ` de ${String(input.country)}` : " de su país"}`;
      }
      case "book_appointment":
        return `Reservar «${String(input.service)}» el ${String(input.start).replace("T", " a las ")}${input.staff ? ` con ${String(input.staff)}` : ""}`;
      case "reschedule_appointment":
        return `Mover la cita${input.service ? ` de «${String(input.service)}»` : ""} al ${String(input.start).replace("T", " a las ")}`;
      case "cancel_appointment":
        return `Cancelar la cita${input.service ? ` de «${String(input.service)}»` : ""}${input.reason ? ` (${String(input.reason)})` : ""}`;
      case "update_contact": {
        const fields = Object.entries(input)
          .filter(([, v]) => v !== undefined && v !== null && v !== "")
          .map(([k, v]) => `${k}=${String(v)}`);
        return fields.length
          ? `Actualizar la ficha: ${fields.join(", ")}`
          : "Actualizar la ficha del contacto";
      }
      default:
        return tool;
    }
  }

  // ── Ejecución real ──────────────────────────────────────────
  // Devuelve un texto de resultado; lanza si la acción no se puede aplicar.
  async execute(
    tool: string,
    input: ActionInput,
    contactId: string,
    // Solo lo necesitan las acciones que mandan mensajes al cliente.
    conversationId: string | null = null,
    send: SendContext = {},
  ): Promise<string> {
    // Lo que cambie en las oportunidades queda firmado como «agente de IA».
    return runAsActor("ai", () => this.dispatch(tool, input, contactId, conversationId, send));
  }

  private async dispatch(tool: string, input: ActionInput, contactId: string, conversationId: string | null, send: SendContext): Promise<string> {
    switch (tool) {
      case "add_tag":
        return this.addTag(contactId, String(input.tag ?? ""));
      case "remove_tag":
        return this.removeTag(contactId, String(input.tag ?? ""));
      case "move_deal_stage":
        return this.moveDeal(contactId, String(input.stage ?? ""));
      case "assign_to_seller":
        return this.assignSeller(contactId, String(input.seller ?? ""));
      case "mark_lead":
        return this.markLead(contactId, String(input.status ?? ""), String(input.reason ?? ""), input);
      case "update_contact":
        return this.updateContact(contactId, input);
      case "send_product_image":
        return this.sendProductImage(conversationId, input, send);
      case "send_product_file":
        return this.sendProductFile(conversationId, input, send);
      case "send_payment_methods":
        return this.sendPaymentMethods(contactId, conversationId, input, send);
      case "book_appointment":
        return this.bookings.agentBook(contactId, conversationId, input);
      case "reschedule_appointment":
        return this.bookings.agentReschedule(contactId, input);
      case "cancel_appointment":
        return this.bookings.agentCancel(contactId, input);
      case "stop_follow_up":
        return this.stopFollowUp(conversationId, reasonOf(input));
      case "resume_follow_up":
        return this.resumeFollowUp(conversationId, reasonOf(input));
      default:
        throw new Error(`Acción desconocida: ${tool}`);
    }
  }

  /**
   * El agente para el seguimiento de este chat porque el cliente dejó claro que
   * no quiere seguir. Queda parado aunque el cliente escriba (su «gracias» de
   * despedida no lo reinicia): vuelve con resume_follow_up o cuando alguien del
   * equipo toca «Activar seguimiento». También apaga el activado a mano.
   */
  private async stopFollowUp(conversationId: string | null, reason: string): Promise<string> {
    if (!conversationId) throw new Error("No hay un chat al que quitarle el seguimiento");
    const before = await this.prisma.conversation.findUnique({ where: { id: conversationId }, select: { followUpStep: true } });
    if (!before) throw new Error("El chat ya no existe");
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { followUpStep: FOLLOW_UP_STOPPED, followUpDueAt: null, followUpManual: false },
    });
    // Ya estaba parado (lo repite en la despedida): ni otra nota ni otro aviso.
    if (before.followUpStep !== FOLLOW_UP_STOPPED) {
      await this.followUpNote(
        conversationId,
        `el agente lo detuvo en este chat${reason ? `: ${reason}` : ""}. No saldrán más recordatorios hasta que el cliente vuelva a mostrar interés o alguien toque «Activar seguimiento».`,
      );
      this.events.emit("inbox.changed", { conversationId, orgId: this.tenant.orgId() });
    }
    return "Seguimiento detenido: este chat no recibirá más recordatorios automáticos. No se lo menciones al cliente; despídete con amabilidad y sin insistir.";
  }

  /** Vuelve a poner en marcha lo que paró el agente; uno cancelado desde la bandeja o en curso no se toca. */
  private async resumeFollowUp(conversationId: string | null, reason: string): Promise<string> {
    if (!conversationId) throw new Error("No hay un chat al que reanudarle el seguimiento");
    const moved = await this.prisma.conversation.updateMany({
      where: { id: conversationId, followUpStep: FOLLOW_UP_STOPPED },
      data: { followUpStep: 0, followUpDueAt: null },
    });
    if (!moved.count) return "El seguimiento de este chat no estaba detenido: no hay nada que reanudar.";
    await this.followUpNote(conversationId, `el agente lo reanudó${reason ? `: ${reason}` : ""}.`);
    this.events.emit("inbox.changed", { conversationId, orgId: this.tenant.orgId() });
    return "Seguimiento reanudado: si el cliente deja de contestar, volverá a recibir los recordatorios. No se lo menciones.";
  }

  /** Nota interna en el chat, a nombre del primer administrador (una nota necesita autor), como las de los toques que no salen. */
  private async followUpNote(conversationId: string, text: string): Promise<void> {
    try {
      const orgId = this.tenant.orgId();
      const author =
        (await this.prisma.user.findFirst({ where: { orgId, role: "ADMIN" }, orderBy: { createdAt: "asc" } })) ??
        (await this.prisma.user.findFirst({ where: { orgId }, orderBy: { createdAt: "asc" } }));
      if (author) await this.messaging.addNote(conversationId, author.id, `🤖 Seguimiento: ${text}`);
    } catch (e) {
      this.logger.warn(`No se pudo anotar el cambio de seguimiento en ${conversationId}: ${(e as Error).message}`);
    }
  }

  private async addTag(contactId: string, tagName: string): Promise<string> {
    const tag = await this.prisma.tag.findFirst({ where: { name: tagName } });
    if (!tag) throw new Error(`La etiqueta "${tagName}" no existe`);
    // Idempotente: si ya la tiene, no es un error.
    await this.prisma.contactTag.upsert({
      where: { contactId_tagId: { contactId, tagId: tag.id } },
      create: { contactId, tagId: tag.id },
      update: {},
    });
    this.events.emit("contact.tagged", { orgId: this.tenant.orgId(), contactId, tag: tag.name });
    return `Etiqueta "${tagName}" añadida al contacto.`;
  }

  private async removeTag(contactId: string, tagName: string): Promise<string> {
    const tag = await this.prisma.tag.findFirst({ where: { name: tagName } });
    if (!tag) throw new Error(`La etiqueta "${tagName}" no existe`);
    const r = await this.prisma.contactTag.deleteMany({
      where: { contactId, tagId: tag.id },
    });
    if (r.count) this.events.emit("contact.untagged", { orgId: this.tenant.orgId(), contactId, tag: tag.name });
    return `Etiqueta "${tagName}" quitada del contacto.`;
  }

  /**
   * Potencial / compra / perdido: la etapa que la empresa reservó para cada
   * caso en el embudo de su oportunidad (o en el predeterminado si no tiene).
   */
  private async markLead(contactId: string, status: string, reason: string, input: ActionInput = {}): Promise<string> {
    const label = LEAD_LABEL[status];
    if (!label) throw new Error(`Clasificación desconocida: ${status}`);
    const deal = await this.prisma.deal.findFirst({
      where: { contactId, discardedAt: null },
      orderBy: { updatedAt: "desc" },
      include: { stage: { select: { pipelineId: true } } },
    });
    const pipelineId =
      deal?.stage.pipelineId ??
      (await this.prisma.pipeline.findFirst({ where: { isDefault: true }, select: { id: true } }))?.id ??
      (await this.prisma.pipeline.findFirst({ orderBy: { order: "asc" }, select: { id: true } }))?.id;
    if (!pipelineId) throw new Error("No hay ningún embudo configurado");
    const flag = status === "potential" ? { isQualified: true } : status === "purchase" ? { isWon: true } : { isLost: true };
    const stage = await this.prisma.pipelineStage.findFirst({ where: { pipelineId, ...flag }, orderBy: { order: "asc" } });
    if (!stage) throw new Error(`El embudo no tiene una etapa marcada como «${label}» (Ajustes › Embudos)`);
    const why = reason ? ` (${reason})` : "";
    const orgId = this.tenant.orgId();
    if (deal) {
      // Una compra sin valor toma el del producto vendido; el que puso una persona no se toca.
      const sale = status === "purchase" && !(Number(deal.value ?? 0) > 0) ? await this.saleValue(input, deal.currency) : null;
      const priced = sale?.value != null ? { value: sale.value, currency: sale.currency } : {};
      const note = sale?.note ?? "";
      if (deal.stageId === stage.id) {
        if (sale?.value != null) {
          await this.prisma.deal.update({ where: { id: deal.id }, data: priced });
          // La compra que esperaba el valor para avisar a Meta sale ahora (ConversionsService).
          this.events.emit("deal.value_changed", { orgId, dealId: deal.id });
          this.events.emit("pipeline.changed", { orgId, dealId: deal.id });
        }
        return `Ya estaba marcado como ${label} («${stage.name}»).${note}`;
      }
      // El valor va en el mismo guardado que la etapa: quien escucha el cambio ya lo encuentra.
      await this.prisma.deal.update({ where: { id: deal.id }, data: { stageId: stage.id, ...priced } });
      this.events.emit("deal.stage_changed", { orgId, dealId: deal.id, contactId, stageId: stage.id });
      this.events.emit("pipeline.changed", { orgId, dealId: deal.id });
      return `Marcado como ${label}: oportunidad movida a «${stage.name}»${why}.${note}`;
    }
    const contact = await this.prisma.contact.findUnique({
      where: { id: contactId },
      select: { orgId: true, name: true, phone: true, currency: true },
    });
    if (!contact) throw new Error("El contacto ya no existe");
    const sale = status === "purchase" ? await this.saleValue(input, contactCurrency(contact) ?? null) : null;
    const created = await this.firstDeal(contactId, contact, stage.id, sale?.value != null ? { value: sale.value, currency: sale.currency } : undefined);
    // Se creó por otro lado mientras tanto: se mueve esa.
    if (!created) return this.markLead(contactId, status, reason, input);
    this.events.emit("deal.stage_changed", { orgId, dealId: created.id, contactId, stageId: stage.id });
    this.events.emit("pipeline.changed", { orgId, dealId: created.id });
    return `Marcado como ${label}: oportunidad creada en «${stage.name}»${why}.${sale?.note ?? ""}`;
  }

  /**
   * Cuánto fue la venta, según el producto que el agente dice que compró: su
   * precio de hoy (con el descuento vigente) por la cantidad, en la moneda de
   * la oportunidad o, si el producto no la tiene, el precio base con su
   * moneda. Sin valor, la compra no le llega a Meta ni suma en el panel hasta
   * que una persona lo escriba; `note` se lo dice al modelo.
   */
  private async saleValue(input: ActionInput, currency: string | null): Promise<{ value: number | null; currency: string; note: string } | null> {
    const wanted = String(input.product ?? "").trim();
    if (!wanted) return null;
    const product = await this.prisma.product.findFirst({
      where: { name: { equals: wanted, mode: "insensitive" }, isActive: true },
      select: { name: true, price: true, currency: true, regularPrice: true, saleEndsAt: true, prices: { select: { currency: true, amount: true, regularAmount: true } } },
    });
    if (!product) {
      return { value: null, currency: currency ?? "USD", note: ` «${wanted}» no está en el catálogo: la venta queda sin valor hasta que el equipo lo ponga.` };
    }
    const unit = priceFor(
      {
        price: Number(product.price),
        currency: product.currency,
        regularPrice: product.regularPrice == null ? null : Number(product.regularPrice),
        saleEndsAt: product.saleEndsAt,
        prices: product.prices.map((p) => ({ currency: p.currency, amount: Number(p.amount), regularAmount: p.regularAmount == null ? null : Number(p.regularAmount) })),
      },
      currency,
    );
    if (!(unit.amount > 0)) {
      return { value: null, currency: unit.currency, note: ` «${product.name}» no tiene precio en el catálogo: la venta queda sin valor hasta que el equipo lo ponga.` };
    }
    const quantity = Math.min(1000, Math.max(1, Math.floor(Number(input.quantity) || 1)));
    const value = Math.round(unit.amount * quantity * 100) / 100;
    return { value, currency: unit.currency, note: ` Valor de la venta: ${formatMoney(value, unit.currency)} (${quantity > 1 ? `${quantity} × ` : ""}«${product.name}»).` };
  }

  private async moveDeal(contactId: string, stageName: string): Promise<string> {
    // Con varios embudos el nombre puede repetirse: gana el predeterminado.
    const stage = await this.prisma.pipelineStage.findFirst({
      where: { name: stageName },
      orderBy: { pipeline: { isDefault: "desc" } },
    });
    if (!stage) throw new Error(`La etapa "${stageName}" no existe`);

    const deal = await this.prisma.deal.findFirst({
      where: { contactId, discardedAt: null },
      orderBy: { createdAt: "desc" },
    });
    if (deal) {
      await this.prisma.deal.update({
        where: { id: deal.id },
        data: { stageId: stage.id },
      });
      this.events.emit("deal.stage_changed", {
        orgId: this.tenant.orgId(),
        dealId: deal.id,
        contactId,
        stageId: stage.id,
      });
      return `Oportunidad movida a "${stageName}".`;
    }

    // Sin oportunidad previa: se crea en la etapa pedida. La organización
    // sale del contacto, que es de donde cuelga la oportunidad.
    const contact = await this.prisma.contact.findUnique({
      where: { id: contactId },
      select: { orgId: true, name: true, phone: true, currency: true },
    });
    if (!contact) throw new Error("El contacto ya no existe");
    if (!(await this.firstDeal(contactId, contact, stage.id))) return this.moveDeal(contactId, stageName);
    return `Oportunidad creada en "${stageName}".`;
  }

  /** La primera oportunidad del contacto; null si ya tiene una (la creó otro proceso a la vez). */
  private firstDeal(
    contactId: string,
    contact: { orgId: string; name: string | null; phone: string; currency: string | null },
    stageId: string,
    // La venta que el agente acaba de cerrar: valor y moneda del producto.
    sale?: { value: number; currency: string },
  ): Promise<{ id: string } | null> {
    return withContactLock(this.prisma, contactId, async (tx) => {
      if (await tx.deal.findFirst({ where: { contactId, discardedAt: null }, select: { id: true } })) return null;
      return tx.deal.create({
        data: { orgId: contact.orgId, contactId, stageId, title: contact.name ?? contact.phone, currency: contactCurrency(contact) ?? "USD", ...sale },
      });
    });
  }

  private async assignSeller(
    contactId: string,
    sellerName: string,
  ): Promise<string> {
    const seller = await this.prisma.user.findFirst({
      where: {
        isActive: true,
        OR: [{ name: sellerName }, { email: sellerName }],
      },
      select: { id: true },
    });
    if (!seller) throw new Error(`El vendedor "${sellerName}" no existe`);

    const deal = await this.prisma.deal.findFirst({
      where: { contactId, discardedAt: null },
      orderBy: { createdAt: "desc" },
    });
    if (!deal) {
      throw new Error(
        "El contacto no tiene ninguna oportunidad a la que asignar un vendedor",
      );
    }
    await this.prisma.deal.update({
      where: { id: deal.id },
      data: { ownerId: seller.id },
    });
    if (deal.ownerId !== seller.id) {
      this.events.emit("deal.owner_changed", { orgId: this.tenant.orgId(), dealId: deal.id, contactId, ownerId: seller.id });
    }
    return `Oportunidad asignada a "${sellerName}".`;
  }

  // El nombre va a su columna; el resto de claves, a metadata (campos
  // personalizados), respetando las que ya tuviera el contacto.
  private async updateContact(
    contactId: string,
    input: ActionInput,
  ): Promise<string> {
    const contact = await this.prisma.contact.findUnique({
      where: { id: contactId },
      select: { metadata: true },
    });
    if (!contact) throw new Error("El contacto no existe");

    const known = await this.prisma.customField.findMany({
      select: { key: true },
    });
    const allowed = new Set(known.map((f) => f.key));

    const metadata: Record<string, unknown> = {
      ...((contact.metadata as Record<string, unknown> | null) ?? {}),
    };
    const changed: string[] = [];
    let name: string | undefined;

    for (const [key, value] of Object.entries(input)) {
      if (value === undefined || value === null || value === "") continue;
      if (key === "name") {
        name = String(value);
        changed.push("nombre");
        continue;
      }
      // Se ignoran claves que no correspondan a un campo personalizado real.
      if (!allowed.has(key)) continue;
      metadata[key] = value;
      changed.push(key);
    }

    if (!changed.length) return "No había nada que actualizar.";

    await this.prisma.contact.update({
      where: { id: contactId },
      data: {
        ...(name !== undefined ? { name } : {}),
        metadata: metadata as Prisma.InputJsonObject,
      },
    });
    return `Ficha actualizada: ${changed.join(", ")}.`;
  }

  /**
   * Manda la foto de un producto por WhatsApp. La URL es la que el negocio
   * cargó en la ficha del producto, así que se envía como `link` y es Meta
   * quien la descarga: por eso tiene que ser pública.
   */
  private async sendProductImage(
    conversationId: string | null,
    input: ActionInput,
    send: SendContext,
  ): Promise<string> {
    if (!conversationId) {
      throw new Error("No hay conversación a la que enviar la imagen");
    }
    const name = String(input.product ?? "");
    const product = await this.prisma.product.findFirst({
      where: { name, isActive: true },
      select: { name: true, imageUrl: true },
    });
    if (!product) throw new Error(`El producto "${name}" no existe`);
    if (!product.imageUrl) {
      throw new Error(`"${name}" no tiene imagen cargada`);
    }

    const caption = String(input.caption ?? "").trim() || undefined;
    await this.messaging.queueOutbound({ conversationId, type: MessageType.IMAGE, mediaUrl: product.imageUrl, caption }, MessageAuthor.AI, { aiRunId: send.aiRunId });
    send.onSent?.(caption ?? "");
    return `Foto de "${product.name}" enviada${sentWith(caption)}.`;
  }

  // ── Archivos de producto ────────────────────────────────────
  /** Los productos activos con algún archivo en un campo que ve la IA, y cuáles. */
  private async productFiles(fields: { key: string; label: string; type: string }[]): Promise<{ product: string; files: string[] }[]> {
    const defs = fields.filter((f) => f.type === "file");
    if (!defs.length) return [];
    const rows = await this.prisma.product.findMany({
      // Un archivo siempre es una referencia o un enlace: ambos llevan «://».
      where: { isActive: true, OR: defs.map((d) => ({ attributes: { path: [d.key], string_contains: "://" } })) },
      select: { name: true, attributes: true },
      orderBy: { name: "asc" },
      take: 100,
    });
    return rows
      .map((p) => {
        const attrs = (p.attributes as Record<string, string> | null) ?? {};
        return { product: p.name, files: defs.filter((d) => readProductFile(attrs[d.key])).map((d) => d.label) };
      })
      .filter((p) => p.files.length);
  }

  /** Aparte para poder sustituirlo en las pruebas: sale a internet. */
  private checkLink(url: string) {
    return checkFileLink(url);
  }

  /**
   * El brochure, el temario… como archivo. Uno subido a Driony va como documento
   * (o foto, si es una imagen); un enlace se comprueba antes: si no es un archivo
   * que se pueda enviar, o el canal no admite documentos, sale el enlace en texto
   * y el modelo se entera, para que no diga que mandó un archivo.
   */
  private async sendProductFile(conversationId: string | null, input: ActionInput, send: SendContext): Promise<string> {
    if (!conversationId) throw new Error("No hay conversación a la que enviar el archivo");
    const wanted = String(input.product ?? "").trim();
    const product = await this.prisma.product.findFirst({
      where: { name: { equals: wanted, mode: "insensitive" }, isActive: true },
      select: { name: true, attributes: true },
    });
    if (!product) throw new Error(`El producto "${wanted}" no existe: búscalo con search_products y usa su nombre exacto`);

    const defs = await this.prisma.productField.findMany({
      where: { type: "file", aiVisible: true },
      orderBy: { order: "asc" },
      select: { key: true, label: true },
    });
    const attrs = (product.attributes as Record<string, string> | null) ?? {};
    const files = defs.flatMap((d) => {
      const file = readProductFile(attrs[d.key]);
      return file ? [{ label: d.label, file }] : [];
    });
    if (!files.length) throw new Error(`"${product.name}" no tiene archivos cargados`);
    const options = files.map((f) => `«${f.label}»`).join(", ");
    const asked = String(input.file ?? "").trim();
    const pick = asked ? files.find((f) => f.label.toLowerCase() === asked.toLowerCase()) : files.length === 1 ? files[0] : undefined;
    if (!pick) {
      throw new Error(asked ? `"${product.name}" no tiene «${asked}». Tiene: ${options}` : `"${product.name}" tiene varios archivos: di cuál en «file» (${options})`);
    }

    const convo = await this.prisma.conversation.findUnique({ where: { id: conversationId }, select: { channelKind: true } });
    const channel = convo?.channelKind ?? "whatsapp";
    const documents = channel === "whatsapp" || channel === "messenger";
    const caption = String(input.caption ?? "").trim() || undefined;
    const { label, file } = pick;
    const sent = `Archivo «${label}» de "${product.name}" enviado${sentWith(caption)}. No pegues enlaces ni repitas lo que dice: sigue con lo demás.`;

    if (file.kind === "stored") {
      const stored = await this.storage.read(parseStorageRef(file.ref)!);
      if (!stored) throw new Error(`El archivo «${label}» de "${product.name}" ya no está: hay que volver a subirlo en Productos`);
      const kind = fileKind(stored.mimeType) ?? "DOCUMENT";
      if (!documents && kind !== "IMAGE") {
        const name = channel === "tiktok" ? "TikTok" : "Instagram";
        throw new Error(`${name} no admite documentos: no digas que lo enviaste; ofrécele mandarlo por WhatsApp o por correo`);
      }
      await this.messaging.queueOutbound(
        {
          conversationId,
          type: MessageType[kind],
          mediaUrl: withMediaName(file.ref, productFileName(label, product.name, { name: stored.fileName, mimeType: stored.mimeType })),
          caption,
        },
        MessageAuthor.AI,
        { aiRunId: send.aiRunId },
      );
      send.onSent?.(caption ?? "");
      return sent;
    }

    const check = documents ? await this.checkLink(file.ref) : { ok: false as const, reason: "este canal no admite documentos" };
    if (check.ok) {
      await this.messaging.queueOutbound(
        {
          conversationId,
          type: MessageType[check.kind],
          mediaUrl: withMediaName(directFileUrl(file.ref), productFileName(label, product.name, { name: file.name, mimeType: check.mimeType })),
          caption,
        },
        MessageAuthor.AI,
        { aiRunId: send.aiRunId },
      );
      send.onSent?.(caption ?? "");
      return sent;
    }
    const link = `${label} de ${product.name}: ${file.ref}`;
    await this.messaging.queueOutbound({ conversationId, type: MessageType.TEXT, text: link }, MessageAuthor.AI, { aiRunId: send.aiRunId });
    send.onSent?.(link);
    return `No se pudo enviar «${label}» como archivo (el enlace ${check.reason.replace(/^el enlace /, "")}): al cliente le llegó el enlace en un mensaje aparte. No digas que le mandaste un archivo ni vuelvas a pegar el enlace.`;
  }

  // ── Métodos de pago ─────────────────────────────────────────
  /**
   * Qué métodos le tocan a un cliente y el texto exacto que recibe. El país
   * sale del prefijo de su teléfono; `country` lo cambia si dijo que paga desde
   * otro (o si escribe por Instagram o Messenger, donde no se sabe). Sin nada
   * que enviar, `problem` le dice al agente qué hacer en vez de inventar.
   */
  async planPaymentMethods(
    phone: string | null,
    input: ActionInput,
  ): Promise<{ country: CountryInfo | null; names: string[]; text: string; images: { name: string; url: string }[]; problem: string | null }> {
    const asked = String(input.country ?? "").trim().toLowerCase();
    const country = (asked ? COUNTRIES.find((c) => c.name.toLowerCase() === asked || c.code.toLowerCase() === asked) : null) ?? countryFromPhone(phone);
    const only = Array.isArray(input.methods) ? input.methods.map(String).filter(Boolean) : [];
    const all = await this.prisma.paymentMethod.findMany({ where: { isActive: true }, orderBy: [{ order: "asc" }, { createdAt: "asc" }] });
    const forCountry = paymentMethodsFor(all, country?.code ?? null);
    const chosen = paymentMethodsFor(all, country?.code ?? null, only);
    const where = country ? country.name : "su país";
    let problem: string | null = null;
    if (!chosen.length) {
      if (only.length && forCountry.length) {
        problem = `No hay «${only.join("», «")}» para ${where}. Para ${where} hay: ${forCountry.map((m) => m.name).join(", ")}. Díselo y, si le sirve alguno, vuelve a llamar sin «methods».`;
      } else if (!country && all.some((m) => m.countries.length)) {
        problem = "No se sabe desde qué país pagará el cliente: pregúntaselo y vuelve a llamar con «country».";
      } else {
        problem = `No hay métodos de pago para ${where}. No des ningún dato de pago: dile que una persona del equipo se los envía enseguida y pásale el chat (handoff_to_human) si puedes.`;
      }
    }
    return {
      country,
      names: chosen.map((m) => m.name),
      text: paymentMethodsText(chosen),
      images: chosen.filter((m) => m.imageUrl).map((m) => ({ name: m.name, url: m.imageUrl! })),
      problem,
    };
  }

  /** Lo que haría send_payment_methods, sin enviar nada (prueba del agente). */
  async previewPaymentMethods(phone: string | null, input: ActionInput): Promise<string> {
    const plan = await this.planPaymentMethods(phone, input);
    if (plan.problem) return plan.problem;
    const photos = plan.images.length ? `\n[+ ${plan.images.length === 1 ? "foto" : "fotos"}: ${plan.images.map((i) => i.name).join(", ")}]` : "";
    return `(simulado, no se envió) El cliente recibiría${plan.country ? ` (${plan.country.name})` : ""}:\n${plan.text}${photos}\n\n${PAYMENT_SENT_HINT}`;
  }

  private async sendPaymentMethods(contactId: string, conversationId: string | null, input: ActionInput, send: SendContext): Promise<string> {
    if (!conversationId) throw new Error("No hay conversación a la que enviar los métodos de pago");
    const contact = await this.prisma.contact.findUnique({ where: { id: contactId }, select: { phone: true } });
    const plan = await this.planPaymentMethods(contact?.phone ?? null, input);
    // No es un error de la acción: es lo que el agente tiene que saber para no inventar.
    if (plan.problem) return plan.problem;
    await this.messaging.queueOutbound({ conversationId, type: MessageType.TEXT, text: plan.text }, MessageAuthor.AI, { aiRunId: send.aiRunId });
    send.onSent?.(plan.text);
    for (const img of plan.images) {
      await this.messaging.queueOutbound({ conversationId, type: MessageType.IMAGE, mediaUrl: img.url, caption: img.name }, MessageAuthor.AI, { aiRunId: send.aiRunId });
    }
    return `Enviado al cliente${plan.country ? ` (${plan.country.name})` : ""}: ${plan.names.join(", ")}. ${PAYMENT_SENT_HINT}`;
  }

  // ── Registro y aprobación ───────────────────────────────────
  async record(
    aiRunId: string,
    tool: string,
    input: ActionInput,
    status: "PENDING_APPROVAL" | "EXECUTED" | "ERROR",
    output: string,
  ): Promise<string> {
    const row = await this.prisma.aiToolCall.create({
      data: {
        aiRunId,
        toolName: tool,
        input: input as Prisma.InputJsonObject,
        output: { result: output },
        status,
        resolvedAt: status === "PENDING_APPROVAL" ? null : new Date(),
      },
    });
    return row.id;
  }

  async pendingFor(
    aiRunId: string,
  ): Promise<{ id: string; tool: string; summary: string }[]> {
    const rows = await this.prisma.aiToolCall.findMany({
      where: { aiRunId, status: "PENDING_APPROVAL" },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => ({
      id: r.id,
      tool: r.toolName,
      summary: this.summarize(r.toolName, (r.input ?? {}) as ActionInput),
    }));
  }

  /**
   * Resuelve las acciones pendientes de un run: las ejecuta (el humano envió
   * la respuesta) o las descarta (la desechó). Una acción que falle no
   * bloquea a las demás: se marca ERROR y se informa.
   */
  async resolve(
    conversationId: string,
    aiRunId: string,
    approve: boolean,
    userId: string,
  ): Promise<ResolveActionsResult> {
    // El run tiene que ser de la conversación de la ruta (la que el guard deja
    // ver): las ejecuciones y sus acciones no llevan orgId ni RLS, y sin esto
    // se podían descartar las de otra empresa o aprobar las de un chat ajeno.
    const run = await this.prisma.aiRun.findFirst({
      where: { id: aiRunId, conversationId },
      select: { id: true, conversationId: true },
    });
    if (!run) throw new NotFoundException("Run de IA no encontrado");

    const pending = await this.prisma.aiToolCall.findMany({
      where: { aiRunId, status: "PENDING_APPROVAL" },
      orderBy: { createdAt: "asc" },
    });
    if (!pending.length) return { executed: [], rejected: 0, errors: [] };

    if (!approve) {
      await this.prisma.aiToolCall.updateMany({
        where: { id: { in: pending.map((p) => p.id) } },
        data: {
          status: "REJECTED",
          approvedById: userId,
          resolvedAt: new Date(),
        },
      });
      return { executed: [], rejected: pending.length, errors: [] };
    }

    const conversation = await this.prisma.conversation.findUnique({
      where: { id: run.conversationId },
      select: { contactId: true },
    });
    if (!conversation) throw new NotFoundException("Conversación no encontrada");

    const executed: string[] = [];
    const errors: string[] = [];

    for (const call of pending) {
      const input = (call.input ?? {}) as ActionInput;
      try {
        if (!isActionTool(call.toolName)) {
          throw new Error(`No es una acción: ${call.toolName}`);
        }
        const result = await this.execute(
          call.toolName,
          input,
          conversation.contactId,
          run.conversationId,
        );
        await this.prisma.aiToolCall.update({
          where: { id: call.id },
          data: {
            status: "EXECUTED",
            approvedById: userId,
            output: { result },
            resolvedAt: new Date(),
          },
        });
        executed.push(result);
      } catch (e) {
        const message = (e as Error).message;
        this.logger.warn(`Acción ${call.toolName} falló: ${message}`);
        await this.prisma.aiToolCall.update({
          where: { id: call.id },
          data: {
            status: "ERROR",
            approvedById: userId,
            errorReason: message.slice(0, 300),
            resolvedAt: new Date(),
          },
        });
        errors.push(`${this.summarize(call.toolName, input)}: ${message}`);
      }
    }

    return { executed, rejected: 0, errors };
  }
}
