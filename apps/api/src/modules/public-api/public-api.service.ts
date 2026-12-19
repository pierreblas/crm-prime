import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { Prisma } from "@prisma/client";
import {
  contactCurrency,
  MessageAuthor,
  MessageType,
  allUtmKeys,
  utmKeys,
  type ConversationMessagesQuery,
  type CreatePublicContactInput,
  type CreatePublicDealInput,
  type FunnelStage,
  type ListContactsQuery,
  type ListConversationsQuery,
  type ListDealsQuery,
  type PublicContact,
  type PublicConversation,
  type PublicConversationMessages,
  type PublicDeal,
  type PublicMessage,
  type SellerStats,
  type SendPublicMessageInput,
  type SendPublicMessageResult,
  type StatsSummary,
  type UpdatePublicContactInput,
  resolveFieldKeys,
  REPLY_DRAFT_MAX,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { PlansService } from "../plans/plans.service";
import { MessagingService } from "../messaging/messaging.service";
import { WebhookOutService } from "../webhooks-out/webhook-out.service";

interface Page<T> {
  data: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

/**
 * Lógica de la API pública. Trabaja con los identificadores que un sistema
 * externo conoce —el teléfono, el nombre de la etapa, el de la etiqueta— en
 * vez de con ids internos, que nadie de fuera puede saber.
 */
@Injectable()
export class PublicApiService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly messaging: MessagingService,
    private readonly webhooks: WebhookOutService,
    private readonly plans: PlansService,
    private readonly events: EventEmitter2,
  ) {}

  // ── Contactos ───────────────────────────────────────────────
  async listContacts(q: ListContactsQuery): Promise<Page<PublicContact>> {
    const where: Prisma.ContactWhereInput = {};
    if (q.search) {
      where.OR = [
        { name: { contains: q.search, mode: "insensitive" } },
        { phone: { contains: q.search } },
      ];
    }
    if (q.tag) where.tags = { some: { tag: { name: q.tag } } };
    if (q.createdSince) where.createdAt = { gte: new Date(q.createdSince) };

    // Se pide uno de más para saber si hay página siguiente sin un count().
    const rows = await this.prisma.contact.findMany({
      where,
      orderBy: { id: "desc" },
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: { tags: { include: { tag: true } }, source: true },
    });

    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    return {
      data: page.map((c) => this.toPublicContact(c)),
      nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
      hasMore,
    };
  }

  async getContact(id: string): Promise<PublicContact> {
    const c = await this.prisma.contact.findUnique({
      where: { id },
      include: { tags: { include: { tag: true } }, source: true },
    });
    if (!c) throw new NotFoundException("Contacto no encontrado");
    return this.toPublicContact(c);
  }

  async createContact(
    input: CreatePublicContactInput,
    viaApiKey: string | null,
  ): Promise<PublicContact> {
    const orgId = this.tenant.orgId();
    const existing = await this.prisma.contact.findFirst({
      where: { phone: input.phone },
    });
    if (existing) {
      throw new BadRequestException(
        `Ya existe un contacto con el teléfono ${input.phone}`,
      );
    }

    const sourceId = input.source
      ? (
          await this.prisma.source.upsert({
            where: { orgId_name: { orgId, name: input.source } },
            create: { orgId, name: input.source },
            update: {},
          })
        ).id
      : undefined;

    await this.plans.assertCanAdd("contacts");
    const c = await this.prisma.contact.create({
      data: {
        orgId,
        phone: input.phone,
        name: input.name ?? null,
        optIn: input.optIn ?? true,
        ...(sourceId ? { sourceId } : {}),
        metadata: (await this.resolveFields(input.fields ?? {})) as Prisma.InputJsonObject,
        origin: "webhook",
        originDetail: viaApiKey,
      },
      include: { tags: { include: { tag: true } }, source: true },
    });
    if (input.tags?.length) await this.setTags(c.id, input.tags);
    const created = await this.getContact(c.id);
    void this.webhooks.emit("contact.created", { contact: created });
    return created;
  }

  async updateContact(
    id: string,
    input: UpdatePublicContactInput,
  ): Promise<PublicContact> {
    const existing = await this.prisma.contact.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Contacto no encontrado");

    // Los campos se fusionan; borrar uno se hace enviándolo vacío.
    const metadata = input.fields
      ? {
          ...((existing.metadata as Record<string, unknown> | null) ?? {}),
          ...(await this.resolveFields(input.fields)),
        }
      : undefined;

    await this.prisma.contact.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.optIn !== undefined ? { optIn: input.optIn } : {}),
        ...(metadata ? { metadata: metadata as Prisma.InputJsonObject } : {}),
      },
    });
    if (input.tags) await this.setTags(id, input.tags);
    return this.getContact(id);
  }

  // Reemplaza el juego de etiquetas, creando las que no existan.
  /** Acepta la clave del campo o su nombre visible («Ciudad» → ciudad). */
  private async resolveFields(fields: Record<string, string>): Promise<Record<string, string>> {
    if (!Object.keys(fields).length) return fields;
    const defs = await this.prisma.customField.findMany({ select: { key: true, label: true } });
    return resolveFieldKeys(fields, defs);
  }

  private async setTags(contactId: string, names: string[]): Promise<void> {
    const orgId = this.tenant.orgId();
    const clean = [...new Set(names.map((t) => t.trim()).filter(Boolean))];
    const tags = await Promise.all(
      clean.map((name) =>
        this.prisma.tag.upsert({
          where: { orgId_name: { orgId, name } },
          create: { orgId, name },
          update: {},
        }),
      ),
    );
    await this.prisma.contactTag.deleteMany({ where: { contactId } });
    if (tags.length) {
      await this.prisma.contactTag.createMany({
        data: tags.map((t) => ({ contactId, tagId: t.id })),
        skipDuplicates: true,
      });
    }
  }

  // ── Oportunidades ───────────────────────────────────────────
  async listDeals(q: ListDealsQuery): Promise<Page<PublicDeal>> {
    const stage: Prisma.PipelineStageWhereInput = {};
    const where: Prisma.DealWhereInput = {};
    if (q.state === "open") {
      where.discardedAt = null;
      stage.isWon = false;
      stage.isLost = false;
    } else if (q.state === "won") stage.isWon = true;
    else if (q.state === "lost") stage.isLost = true;
    if (q.stage) stage.name = { equals: q.stage.trim(), mode: "insensitive" };
    if (Object.keys(stage).length) where.stage = stage;
    if (q.search) {
      where.OR = [
        { title: { contains: q.search, mode: "insensitive" } },
        { contact: this.contactMatching(q.search) },
      ];
    }

    const rows = await this.prisma.deal.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: { stage: true, contact: true, owner: true },
    });
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    return {
      data: page.map((d) => this.toPublicDeal(d)),
      nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
      hasMore,
    };
  }

  /** Nombre o teléfono que contiene el texto: como busca la bandeja. */
  private contactMatching(search: string): Prisma.ContactWhereInput {
    const digits = search.replace(/[^\d+]/g, "");
    return {
      OR: [
        { name: { contains: search, mode: "insensitive" } },
        ...(digits ? [{ phone: { contains: digits } }] : []),
      ],
    };
  }

  async createDeal(input: CreatePublicDealInput): Promise<PublicDeal> {
    const orgId = this.tenant.orgId();
    await this.plans.assertCanAdd("deals");
    const contact = await this.prisma.contact.upsert({
      where: { orgId_phone: { orgId, phone: input.phone } },
      create: { orgId, phone: input.phone, origin: "webhook" },
      update: {},
    });

    const stage = input.stage
      ? await this.findStage(input.stage)
      : await this.prisma.pipelineStage.findFirst({
          where: { pipeline: { isDefault: true } },
          orderBy: { order: "asc" },
        });
    if (!stage) {
      throw new BadRequestException(
        "No hay etapas de pipeline configuradas en el CRM",
      );
    }

    const deal = await this.prisma.deal.create({
      data: {
        orgId,
        contactId: contact.id,
        stageId: stage.id,
        title: input.title,
        ...(input.value !== undefined ? { value: input.value } : {}),
        currency: input.currency?.toUpperCase() ?? contactCurrency(contact) ?? "USD",
      },
      include: { stage: true, contact: true, owner: true },
    });
    this.enteredStage(deal.id, deal.contactId, stage.id);
    const dto = this.toPublicDeal(deal);
    void this.webhooks.emit("deal.created", { deal: dto });
    return dto;
  }

  async moveDeal(id: string, stageName: string): Promise<PublicDeal> {
    const existing = await this.prisma.deal.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Oportunidad no encontrada");
    const stage = await this.findStage(stageName);

    const deal = await this.prisma.deal.update({
      where: { id },
      data: { stageId: stage.id },
      include: { stage: true, contact: true, owner: true },
    });
    // Pedir la etapa en la que ya está no es un cambio: no se repiten sus automatizaciones.
    if (existing.stageId !== stage.id) this.enteredStage(deal.id, deal.contactId, stage.id);
    const dto = this.toPublicDeal(deal);
    void this.webhooks.emit("deal.stage_changed", {
      deal: dto,
      from: existing.stageId,
    });
    return dto;
  }

  /**
   * La oportunidad llegó a una etapa por la API (o por el servidor MCP): el
   * mismo aviso que da el tablero. De él cuelgan las conversiones de Meta, las
   * automatizaciones de la etapa y los flujos «cambia de etapa»; sin él, una
   * venta cerrada desde otro sistema no le llegaba a Meta.
   */
  private enteredStage(dealId: string, contactId: string, stageId: string): void {
    const orgId = this.tenant.orgId();
    this.events.emit("pipeline.changed", { orgId, dealId });
    this.events.emit("deal.stage_changed", { orgId, dealId, contactId, stageId });
  }

  // Por nombre, no por id: un sistema externo no conoce los cuids.
  private async findStage(name: string) {
    const stage = await this.prisma.pipelineStage.findFirst({
      where: { name: { equals: name.trim(), mode: "insensitive" } },
      orderBy: { pipeline: { isDefault: "desc" } },
    });
    if (!stage) {
      const all = await this.prisma.pipelineStage.findMany({
        select: { name: true },
        orderBy: { order: "asc" },
      });
      throw new BadRequestException(
        `La etapa "${name}" no existe. Disponibles: ${all.map((s) => s.name).join(", ")}`,
      );
    }
    return stage;
  }

  // ── Conversaciones (solo lectura) ───────────────────────────
  private readonly conversationInclude = {
    contact: { select: { name: true, phone: true } },
    assignedAgent: { select: { name: true, email: true } },
    // El último mensaje, para saber de qué va el chat sin abrirlo.
    messages: {
      orderBy: { createdAt: "desc" },
      take: 1,
      select: { author: true, type: true, content: true, transcript: true, note: true, createdAt: true },
    },
  } satisfies Prisma.ConversationInclude;

  async listConversations(q: ListConversationsQuery): Promise<Page<PublicConversation>> {
    const where: Prisma.ConversationWhereInput = {};
    if (q.state === "active") where.status = { not: "CLOSED" };
    else if (q.state === "closed") where.status = "CLOSED";
    if (q.awaitingReply !== undefined) where.awaitingReply = q.awaitingReply;
    if (q.search) where.contact = this.contactMatching(q.search);

    const rows = await this.prisma.conversation.findMany({
      where,
      // Como la bandeja: lo último que se movió, arriba.
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: this.conversationInclude,
    });
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    return {
      data: page.map((c) => this.toPublicConversation(c)),
      nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
      hasMore,
    };
  }

  /** Los últimos mensajes de un chat, en orden cronológico. */
  async conversationMessages(id: string, q: ConversationMessagesQuery): Promise<PublicConversationMessages> {
    const conversation = await this.prisma.conversation.findUnique({ where: { id }, include: this.conversationInclude });
    if (!conversation) throw new NotFoundException("Conversación no encontrada");
    const rows = await this.prisma.message.findMany({
      where: { conversationId: id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.before ? { cursor: { id: q.before }, skip: 1 } : {}),
      select: { id: true, direction: true, author: true, type: true, content: true, transcript: true, note: true, status: true, createdAt: true },
    });
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    return {
      conversation: this.toPublicConversation(conversation),
      messages: page.reverse().map((m) => this.toPublicMessage(m)),
      hasMore,
    };
  }

  /**
   * Deja en un chat un borrador de respuesta para que una persona lo revise y
   * lo envíe desde la bandeja. No es un mensaje: no sale hacia el cliente ni
   * despierta a la IA ni a las automatizaciones. Uno por chat: reemplaza al
   * que hubiera. `by` es quién lo deja (el nombre de la clave).
   */
  async saveDraft(conversationId: string, text: string, by: string): Promise<{ conversationId: string; saved: true; replaced: boolean }> {
    const conversation = await this.prisma.conversation.findUnique({ where: { id: conversationId }, select: { id: true, orgId: true } });
    if (!conversation) throw new NotFoundException("Conversación no encontrada");
    const body = text.trim().slice(0, REPLY_DRAFT_MAX);
    if (!body) throw new BadRequestException("El borrador está vacío");
    const existing = await this.prisma.replyDraft.findUnique({ where: { conversationId }, select: { id: true } });
    await this.prisma.replyDraft.upsert({
      where: { conversationId },
      create: { orgId: conversation.orgId, conversationId, text: body, by: by.slice(0, 80) },
      update: { text: body, by: by.slice(0, 80), createdAt: new Date() },
    });
    // La bandeja abierta lo enseña al momento.
    this.events.emit("inbox.changed", { orgId: conversation.orgId, conversationId });
    return { conversationId, saved: true, replaced: !!existing };
  }

  /** El chat más reciente de un teléfono; null si ese contacto no tiene ninguno. */
  async conversationIdByPhone(phone: string): Promise<string | null> {
    const row = await this.prisma.conversation.findFirst({
      where: { contact: { phone } },
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
      select: { id: true },
    });
    return row?.id ?? null;
  }

  // ── Mensajes ────────────────────────────────────────────────
  async sendMessage(
    input: SendPublicMessageInput,
  ): Promise<SendPublicMessageResult> {
    const contact = await this.prisma.contact.findFirst({
      where: { phone: input.phone },
    });
    if (!contact) {
      throw new NotFoundException(
        `No hay ningún contacto con el teléfono ${input.phone}`,
      );
    }
    const conversation = await this.prisma.conversation.findFirst({
      where: { contactId: contact.id, status: { not: "CLOSED" } },
      orderBy: { createdAt: "desc" },
    });
    if (!conversation) {
      throw new BadRequestException(
        "El contacto no tiene ninguna conversación abierta. WhatsApp solo permite escribir a quien te escribió en las últimas 24 h.",
      );
    }

    const msg = await this.messaging.queueOutbound(
      {
        conversationId: conversation.id,
        type: MessageType.TEXT,
        text: input.text,
      },
      MessageAuthor.HUMAN,
    );
    return {
      id: msg.id,
      conversationId: conversation.id,
      status: msg.status,
    };
  }

  // ── Métricas ────────────────────────────────────────────────
  async summary(days: number): Promise<StatsSummary> {
    const from = new Date(Date.now() - days * 86_400_000);
    const since = { gte: from };
    // Las ejecuciones de la IA no llevan orgId ni RLS: sin acotarlas por la
    // conversación, se sumaban las de todas las empresas.
    const runsWhere = { createdAt: since, conversation: { orgId: this.tenant.orgId() } };

    const [
      contactsTotal,
      contactsNew,
      convTotal,
      convOpen,
      convPending,
      msgIn,
      msgOut,
      runs,
      escalated,
      totals,
    ] = await Promise.all([
      this.prisma.contact.count(),
      this.prisma.contact.count({ where: { createdAt: since } }),
      this.prisma.conversation.count(),
      this.prisma.conversation.count({ where: { status: "OPEN" } }),
      this.prisma.conversation.count({ where: { status: "PENDING" } }),
      this.prisma.message.count({
        where: { direction: "INBOUND", createdAt: since },
      }),
      this.prisma.message.count({
        where: { direction: "OUTBOUND", createdAt: since },
      }),
      this.prisma.aiRun.count({ where: runsWhere }),
      this.prisma.aiRun.count({
        where: { ...runsWhere, status: "ESCALATED" },
      }),
      this.prisma.aiRun.aggregate({
        where: runsWhere,
        _sum: { inputTokens: true, outputTokens: true, costUsd: true },
      }),
    ]);

    return {
      from: from.toISOString(),
      to: new Date().toISOString(),
      contacts: { total: contactsTotal, nuevos: contactsNew },
      conversations: {
        total: convTotal,
        abiertas: convOpen,
        pendientes: convPending,
      },
      messages: { entrantes: msgIn, salientes: msgOut },
      ai: {
        runs,
        escalados: escalated,
        tokens:
          (totals._sum.inputTokens ?? 0) + (totals._sum.outputTokens ?? 0),
        costeUsd: Number(totals._sum.costUsd ?? 0),
      },
    };
  }

  async funnel(): Promise<FunnelStage[]> {
    // Embudo predeterminado, solo oportunidades abiertas.
    const stages = await this.prisma.pipelineStage.findMany({
      where: { pipeline: { isDefault: true } },
      orderBy: { order: "asc" },
      include: { deals: { where: { discardedAt: null }, select: { value: true } } },
    });
    return stages.map((s) => ({
      stage: s.name,
      order: s.order,
      deals: s.deals.length,
      value: s.deals.reduce((acc, d) => acc + Number(d.value ?? 0), 0),
    }));
  }

  async sellers(): Promise<SellerStats[]> {
    const users = await this.prisma.user.findMany({
      where: { isActive: true },
      select: {
        name: true,
        email: true,
        ownedDeals: { include: { stage: { select: { isWon: true } } } },
      },
    });
    return users
      .map((u) => ({
        seller: u.name ?? u.email,
        deals: u.ownedDeals.length,
        value: u.ownedDeals.reduce((a, d) => a + Number(d.value ?? 0), 0),
        ganados: u.ownedDeals.filter((d) => d.stage.isWon).length,
        wonValue: u.ownedDeals.filter((d) => d.stage.isWon).reduce((a, d) => a + Number(d.value ?? 0), 0),
      }))
      .sort((a, b) => b.value - a.value);
  }

  // ── Mapeadores ──────────────────────────────────────────────
  private toPublicContact(c: {
    id: string;
    phone: string;
    name: string | null;
    optIn: boolean;
    origin: string;
    metadata: unknown;
    createdAt: Date;
    lastMessageAt: Date | null;
    tags: { tag: { name: string } }[];
    source: { name: string } | null;
  }): PublicContact {
    const meta =
      (c.metadata as Record<string, unknown> | null) ?? ({} as Record<string, unknown>);
    const fields: Record<string, string> = {};
    const utm: Record<string, string> = {};
    for (const [k, v] of Object.entries(meta)) {
      if (v == null) continue;
      // Los utm_* se devuelven aparte: son atribución, no datos del negocio.
      if ((utmKeys as readonly string[]).includes(k)) utm[k] = String(v);
      else if (allUtmKeys.includes(k)) continue;
      else fields[k] = String(v);
    }

    return {
      id: c.id,
      phone: c.phone,
      name: c.name,
      optIn: c.optIn,
      tags: c.tags.map((t) => t.tag.name),
      source: c.source?.name ?? null,
      origin: c.origin ?? "manual",
      fields,
      utm,
      createdAt: c.createdAt.toISOString(),
      lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
    };
  }

  private toPublicDeal(d: {
    id: string;
    title: string;
    value: Prisma.Decimal | null;
    currency: string;
    contactId: string;
    stageEnteredAt: Date;
    createdAt: Date;
    updatedAt: Date;
    stage: { name: string };
    contact: { phone: string; name: string | null };
    owner: { name: string | null; email: string } | null;
  }): PublicDeal {
    return {
      id: d.id,
      title: d.title,
      stage: d.stage.name,
      value: d.value === null ? null : Number(d.value),
      currency: d.currency,
      contactId: d.contactId,
      contactName: d.contact.name,
      contactPhone: d.contact.phone,
      owner: d.owner?.name ?? d.owner?.email ?? null,
      stageEnteredAt: d.stageEnteredAt.toISOString(),
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
    };
  }

  private toPublicConversation(c: {
    id: string;
    contactId: string;
    channelKind: string;
    status: string;
    awaitingReply: boolean;
    unreadCount: number;
    aiMode: string;
    handoffAt: Date | null;
    handoffReason: string | null;
    lastMessageAt: Date | null;
    lastInboundAt: Date | null;
    contact: { name: string | null; phone: string };
    assignedAgent: { name: string | null; email: string } | null;
    messages: { author: string; type: string; content: string | null; transcript: string | null; note: string | null; createdAt: Date }[];
  }): PublicConversation {
    const last = c.messages[0];
    return {
      id: c.id,
      contactId: c.contactId,
      contactName: c.contact.name,
      contactPhone: c.contact.phone,
      channel: c.channelKind,
      status: c.status,
      awaitingReply: c.awaitingReply,
      unreadCount: c.unreadCount,
      aiMode: c.aiMode,
      handoffReason: c.handoffAt ? (c.handoffReason ?? "") : null,
      assignedTo: c.assignedAgent?.name ?? c.assignedAgent?.email ?? null,
      lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
      lastInboundAt: c.lastInboundAt?.toISOString() ?? null,
      lastMessage: last
        ? { author: last.author, type: last.type, text: messageText(last), createdAt: last.createdAt.toISOString() }
        : null,
    };
  }

  private toPublicMessage(m: {
    id: string;
    direction: string;
    author: string;
    type: string;
    content: string | null;
    transcript: string | null;
    note: string | null;
    status: string;
    createdAt: Date;
  }): PublicMessage {
    return {
      id: m.id,
      direction: m.direction,
      author: m.author,
      type: m.type,
      text: messageText(m),
      status: m.status,
      createdAt: m.createdAt.toISOString(),
    };
  }
}

/**
 * Lo que se puede leer de un mensaje: lo escrito; si no, lo que la IA entendió
 * del audio o la imagen; si no, la nota de Driony (contacto compartido,
 * ubicación…). null si no hay nada.
 */
export function messageText(m: { content: string | null; transcript: string | null; note: string | null }): string | null {
  return [m.content, m.transcript, m.note].map((s) => s?.trim()).find((s) => !!s) ?? null;
}
