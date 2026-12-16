import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma } from "@prisma/client";
import {
  MessageAuthor,
  MessageDirection,
  MessageStatus,
  MessageType,
  SUPPORT_CHANNEL,
  SUPPORT_PAGE,
  firstReplyGaps,
  medianSeconds,
  supportId,
  supportRateProblem,
  type PlatformFeedback,
  type PlatformOpinionSummary,
  type PlatformSupportOverview,
  type PlatformSupportThread,
  type SupportDirection,
  type SupportMessageDto,
  type SupportMessageStatus,
  type SupportSettings,
  type SupportThreadDto,
  type SupportUnreadDto,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { runInOrg, runUnscoped, tenancyMode } from "../../infra/tenant/tenant.context";
import { findOrOpenConversation } from "../../infra/prisma/contact-lock";
import { env } from "../../common/utils/env";
import { orgWebUrl } from "../auth/system-email";
import { MessagingService } from "../messaging/messaging.service";
import type { SupportChangedPayload } from "./support-bridge";
import { SupportSettingsService, type SupportDesk } from "./support-settings.service";
import { feedbackReplyText, opinionStats, supportContactInfo, supportContactName } from "./support.logic";

/** Cada cuánto se reintenta entregar lo que quedó pendiente. */
const SWEEP_EVERY_MS = 60_000;
/** Cuántos mensajes pendientes se entregan por hilo en una pasada (el resto, en la siguiente). */
const DELIVER_BATCH = 100;
/** Cuántos hilos con pendientes mira cada pasada, cuántas pasadas seguidas como mucho y cuántos a la vez. */
const SWEEP_THREADS = 200;
const SWEEP_PASSES = 25;
const SWEEP_PARALLEL = 4;
const DAY_MS = 86_400_000;

type ThreadRow = {
  id: string;
  orgId: string;
  userId: string;
  user: { name: string | null; email: string; role: string };
  org: { name: string; slug: string; plan: string };
};

/**
 * Chat de soporte de la app: cada persona de una empresa escribe al equipo de
 * Driony desde el menú «?» y le responden en el mismo chat.
 *
 *  - Lo que escribe se guarda en SU empresa (support_messages, con RLS) y se
 *    copia a la Bandeja de la cuenta que atiende (SupportSettingsService) como
 *    una conversación del canal «support», sin IA ni automatizaciones.
 *  - Si no hay cuenta elegida o la copia falla, el mensaje queda «pendiente» y
 *    se entrega en la siguiente pasada (cada minuto) o al elegir la cuenta.
 *  - Las respuestas vuelven por SupportBridge (desde el envío de la Bandeja).
 */
@Injectable()
export class SupportService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("Soporte");
  private timer: NodeJS.Timeout | null = null;
  private sweeping = false;
  /** Entregas en curso por hilo: una tras otra, para no copiar dos veces ni desordenar. */
  private readonly chains = new Map<string, Promise<number>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly events: EventEmitter2,
    private readonly settings: SupportSettingsService,
    private readonly messaging: MessagingService,
  ) {}

  onModuleInit(): void {
    if (tenancyMode !== "multi" || env("SUPPORT_SWEEP") === "off") return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ── El cliente ─────────────────────────────────────────────

  async thread(userId: string, before?: string): Promise<SupportThreadDto> {
    const orgId = this.tenant.orgId();
    const desk = await this.settings.desk();
    const isDesk = desk?.orgId === orgId;
    const t = await this.prisma.supportThread.findFirst({ where: { userId }, select: { id: true, lastReadAt: true } });
    if (!t) return { available: !!desk && !isDesk, desk: isDesk, messages: [], hasMore: false, unread: 0 };
    const rows = await this.prisma.supportMessage.findMany({
      where: { threadId: t.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: SUPPORT_PAGE + 1,
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
    });
    const hasMore = rows.length > SUPPORT_PAGE;
    const page = rows.slice(0, SUPPORT_PAGE).reverse();
    return {
      available: !!desk && !isDesk,
      desk: isDesk,
      messages: page.map(toDto),
      hasMore,
      unread: await this.countUnread(t.id, t.lastReadAt),
    };
  }

  async unread(userId: string): Promise<SupportUnreadDto> {
    const t = await this.prisma.supportThread.findFirst({ where: { userId }, select: { id: true, lastReadAt: true } });
    return { unread: t ? await this.countUnread(t.id, t.lastReadAt) : 0 };
  }

  private countUnread(threadId: string, lastReadAt: Date | null): Promise<number> {
    return this.prisma.supportMessage.count({
      where: { threadId, direction: "out", ...(lastReadAt ? { createdAt: { gt: lastReadAt } } : {}) },
    });
  }

  async send(userId: string, text: string): Promise<SupportMessageDto> {
    const orgId = this.tenant.orgId();
    const desk = await this.settings.desk();
    if (desk?.orgId === orgId) {
      throw new BadRequestException("Esta es la cuenta que atiende el soporte: los chats llegan a tu Bandeja.");
    }
    const thread = await this.threadOf(orgId, userId);
    const now = Date.now();
    const [lastMinute, lastDay] = await Promise.all([
      this.prisma.supportMessage.count({ where: { threadId: thread.id, direction: "in", createdAt: { gte: new Date(now - 60_000) } } }),
      this.prisma.supportMessage.count({ where: { threadId: thread.id, direction: "in", createdAt: { gte: new Date(now - DAY_MS) } } }),
    ]);
    const problem = supportRateProblem({ lastMinute, lastDay });
    if (problem) throw new HttpException(problem, HttpStatus.TOO_MANY_REQUESTS);

    const saved = await this.prisma.supportMessage.create({
      data: { orgId, threadId: thread.id, direction: "in", text, status: "pending" },
    });
    await this.prisma.supportThread.update({ where: { id: thread.id }, data: { lastMessageAt: saved.createdAt } });
    // Se intenta entregar ya; si falla, queda pendiente y lo reintenta la pasada.
    await this.deliver(thread.id).catch((e: Error) => this.logger.warn(`Entrega aplazada: ${e.message}`));
    const fresh = await this.prisma.supportMessage.findUnique({ where: { id: saved.id } });
    return toDto(fresh ?? saved);
  }

  /** La persona abrió su chat: sus respuestas quedan leídas, aquí y en la Bandeja de soporte. */
  async markRead(userId: string): Promise<SupportUnreadDto> {
    const orgId = this.tenant.orgId();
    const t = await this.prisma.supportThread.findFirst({ where: { userId } });
    if (!t) return { unread: 0 };
    await this.prisma.supportThread.update({ where: { id: t.id }, data: { lastReadAt: new Date() } });
    this.events.emit("support.changed", { orgId, userId } satisfies SupportChangedPayload);
    if (t.supportOrgId && t.contactId) {
      const { supportOrgId, contactId } = t;
      await runInOrg(supportOrgId, async () => {
        const rows = await this.prisma.message.findMany({
          where: {
            direction: MessageDirection.OUTBOUND,
            status: { in: [MessageStatus.SENT, MessageStatus.DELIVERED] },
            conversation: { contactId, channelKind: SUPPORT_CHANNEL },
          },
          select: { id: true, conversationId: true },
        });
        if (!rows.length) return;
        await this.prisma.message.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: MessageStatus.READ } });
        for (const conversationId of new Set(rows.map((r) => r.conversationId))) {
          this.events.emit("inbox.changed", { orgId: supportOrgId, conversationId });
        }
      }).catch((e: Error) => this.logger.warn(`No se marcó como leído en la Bandeja de soporte: ${e.message}`));
    }
    return { unread: 0 };
  }

  /** El hilo de la persona (se crea con su primer mensaje). */
  private async threadOf(orgId: string, userId: string): Promise<{ id: string }> {
    const found = await this.prisma.supportThread.findFirst({ where: { userId }, select: { id: true } });
    if (found) return found;
    try {
      return await this.prisma.supportThread.create({ data: { orgId, userId }, select: { id: true } });
    } catch (e) {
      // Dos pestañas a la vez: la otra lo acaba de crear.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const again = await this.prisma.supportThread.findFirst({ where: { userId }, select: { id: true } });
        if (again) return again;
      }
      throw e;
    }
  }

  // ── Entrega a la Bandeja de soporte ────────────────────────

  /** Entrega lo pendiente de un hilo. Las llamadas del mismo hilo van en fila. */
  deliver(threadId: string): Promise<number> {
    const prev = this.chains.get(threadId) ?? Promise.resolve(0);
    const next = prev.catch(() => 0).then(() => this.deliverNow(threadId));
    this.chains.set(threadId, next);
    void next.finally(() => {
      if (this.chains.get(threadId) === next) this.chains.delete(threadId);
    }).catch(() => undefined);
    return next;
  }

  private async deliverNow(threadId: string): Promise<number> {
    const thread = await runUnscoped("soporte: hilo a entregar", () =>
      this.prisma.supportThread.findUnique({
        where: { id: threadId },
        select: {
          id: true,
          orgId: true,
          userId: true,
          user: { select: { name: true, email: true, role: true } },
          org: { select: { name: true, slug: true, plan: true } },
        },
      }),
    );
    if (!thread) return 0;
    const pending = await runInOrg(thread.orgId, () =>
      this.prisma.supportMessage.findMany({
        where: { threadId, direction: "in", status: "pending" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: DELIVER_BATCH,
      }),
    );
    if (!pending.length) return 0;
    const desk = await this.settings.desk();
    const blocked = !desk
      ? "Aún no hay quién atienda el soporte: se entrega en cuanto se elija la cuenta."
      : desk.orgId === thread.orgId
        ? "La cuenta que atiende el soporte no puede escribirse a sí misma."
        : null;
    if (blocked) {
      await this.noteError(thread.orgId, pending.map((p) => p.id), blocked);
      return 0;
    }
    // El contacto y el chat de la Bandeja se buscan una vez por tanda; luego
    // solo se copian los mensajes, en orden.
    let target: { contactId: string; contactName: string; conversationId: string; isNew: boolean };
    try {
      target = await runInOrg(desk!.orgId, () => this.deskTarget(desk!, thread));
    } catch (e) {
      this.logger.warn(`No se pudo abrir el chat de soporte en la Bandeja: ${(e as Error).message}`);
      await this.noteError(thread.orgId, pending.map((p) => p.id), "No se pudo entregar todavía: se reintenta solo.");
      return 0;
    }
    let delivered = 0;
    let last: (typeof pending)[number] | null = null;
    for (const m of pending) {
      try {
        const messageId = await runInOrg(desk!.orgId, () => this.copyMessage(desk!, target.conversationId, m));
        await runInOrg(thread.orgId, () =>
          this.prisma.supportMessage.update({
            where: { id: m.id },
            data: { status: "delivered", supportMessageId: messageId, error: null },
          }),
        );
        delivered += 1;
        last = m;
      } catch (e) {
        // En orden: si uno falla, los siguientes esperan a la próxima pasada.
        this.logger.warn(`No se entregó un mensaje de soporte: ${(e as Error).message}`);
        await this.noteError(thread.orgId, [m.id], "No se pudo entregar todavía: se reintenta solo.");
        break;
      }
    }
    if (!delivered || !last) return 0;
    const now = new Date();
    await runInOrg(desk!.orgId, async () => {
      await this.prisma.conversation.update({
        where: { id: target.conversationId },
        data: { lastMessageAt: now, awaitingReply: true, status: "OPEN", unreadCount: { increment: delivered } },
      });
      await this.prisma.contact.update({ where: { id: target.contactId }, data: { lastMessageAt: now } });
    });
    await runInOrg(thread.orgId, () =>
      this.prisma.supportThread.update({ where: { id: thread.id }, data: { supportOrgId: desk!.orgId, contactId: target.contactId } }),
    );
    // Un aviso por tanda (no uno por mensaje): al equipo, con lo último que escribió.
    this.events.emit("inbox.changed", {
      orgId: desk!.orgId,
      conversationId: target.conversationId,
      inbound: { contactName: target.contactName, preview: last.text.slice(0, 120), isNew: target.isNew },
    });
    this.events.emit("support.changed", { orgId: thread.orgId, userId: thread.userId } satisfies SupportChangedPayload);
    return delivered;
  }

  private async noteError(orgId: string, ids: string[], error: string): Promise<void> {
    await runInOrg(orgId, () =>
      this.prisma.supportMessage.updateMany({ where: { id: { in: ids }, status: "pending" }, data: { error } }),
    );
  }

  /** El contacto y el chat abierto de esta persona en la Bandeja de soporte. Corre dentro de la cuenta que atiende. */
  private async deskTarget(
    desk: SupportDesk,
    thread: ThreadRow,
  ): Promise<{ contactId: string; contactName: string; conversationId: string; isNew: boolean }> {
    const contact = await this.deskContact(desk, thread);
    const opened = await findOrOpenConversation(this.prisma, contact.id, {
      orgId: desk.orgId,
      channelKind: SUPPORT_CHANNEL,
      status: "OPEN",
      // La IA de la cuenta de soporte no contesta sola: la conversación nace sin IA
      // y nunca se avisa a la automatización (ni «conversation.inbound» ni «created»).
      aiMode: "OFF",
      lastMessageAt: new Date(),
      awaitingReply: true,
      unreadCount: 0,
    });
    return { contactId: contact.id, contactName: contact.name, conversationId: opened.conversation.id, isNew: opened.created };
  }

  /** Copia un mensaje del cliente al chat de la Bandeja. Idempotente: «sop_<id>» es único. */
  private async copyMessage(desk: SupportDesk, conversationId: string, m: { id: string; text: string; createdAt: Date }): Promise<string> {
    const waMessageId = `sop_${m.id}`;
    const already = await this.prisma.message.findUnique({ where: { waMessageId }, select: { id: true } });
    if (already) return already.id;
    try {
      const saved = await this.prisma.message.create({
        data: {
          orgId: desk.orgId,
          conversationId,
          waMessageId,
          direction: MessageDirection.INBOUND,
          type: MessageType.TEXT,
          author: MessageAuthor.CONTACT,
          content: m.text,
          status: MessageStatus.DELIVERED,
          createdAt: m.createdAt,
        },
        select: { id: true },
      });
      return saved.id;
    } catch (e) {
      // Otra entrega lo copió en el mismo instante.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const again = await this.prisma.message.findUnique({ where: { waMessageId }, select: { id: true } });
        if (again) return again.id;
      }
      throw e;
    }
  }

  /** El contacto «SOP.<usuario>» en la cuenta que atiende. Sus datos de empresa se refrescan; el nombre, solo al crearlo. */
  private async deskContact(desk: SupportDesk, thread: ThreadRow): Promise<{ id: string; name: string }> {
    const phone = supportId(thread.userId);
    const info = supportContactInfo(thread.user, thread.org);
    const existing = await this.prisma.contact.findUnique({
      where: { orgId_phone: { orgId: desk.orgId, phone } },
      select: { id: true, name: true, metadata: true },
    });
    if (existing) {
      const prev = (existing.metadata && typeof existing.metadata === "object" && !Array.isArray(existing.metadata) ? existing.metadata : {}) as Record<string, unknown>;
      if (Object.entries(info).some(([k, v]) => prev[k] !== v)) {
        await this.prisma.contact.update({ where: { id: existing.id }, data: { metadata: { ...prev, ...info } as Prisma.InputJsonObject } });
      }
      return { id: existing.id, name: existing.name ?? phone };
    }
    const name = supportContactName(thread.user, thread.org);
    try {
      const created = await this.prisma.contact.create({
        data: {
          orgId: desk.orgId,
          phone,
          name,
          origin: SUPPORT_CHANNEL,
          originDetail: `${thread.org.name} (${thread.org.slug})`,
          metadata: info as Prisma.InputJsonObject,
          // No es un cliente de marketing: nada de difusiones ni seguimientos.
          optIn: false,
        },
        select: { id: true, name: true },
      });
      return { id: created.id, name: created.name ?? name };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const again = await this.prisma.contact.findUnique({ where: { orgId_phone: { orgId: desk.orgId, phone } }, select: { id: true, name: true } });
        if (again) return { id: again.id, name: again.name ?? name };
      }
      throw e;
    }
  }

  /** Reintenta lo pendiente de todos los hilos. La lanza el reloj y la consola al elegir cuenta. */
  async sweep(): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    try {
      const desk = await this.settings.desk();
      if (!desk) return 0;
      let total = 0;
      // Pasadas seguidas mientras avance: un atraso grande (la cuenta estuvo sin
      // elegir) sale de una vez, sin esperar un minuto entre tandas.
      for (let pass = 0; pass < SWEEP_PASSES; pass++) {
        const rows = await runUnscoped("soporte: hilos con mensajes pendientes", () =>
          this.prisma.supportMessage.findMany({
            where: { direction: "in", status: "pending" },
            distinct: ["threadId"],
            select: { threadId: true },
            orderBy: { threadId: "asc" },
            take: SWEEP_THREADS,
          }),
        );
        if (!rows.length) break;
        let moved = 0;
        // Unas pocas personas a la vez: rápido sin acaparar las conexiones de la base.
        for (let i = 0; i < rows.length; i += SWEEP_PARALLEL) {
          const done = await Promise.all(rows.slice(i, i + SWEEP_PARALLEL).map((r) => this.deliver(r.threadId).catch(() => 0)));
          moved += done.reduce((a, b) => a + b, 0);
        }
        total += moved;
        if (!moved) break; // todo lo que queda está fallando: se reintenta en la próxima vuelta del reloj
      }
      if (total) this.logger.log(`Entregados ${total} mensajes de soporte pendientes`);
      return total;
    } finally {
      this.sweeping = false;
    }
  }

  // ── Consola ────────────────────────────────────────────────

  async saveSettings(input: SupportSettings, by: string): Promise<PlatformSupportOverview> {
    const before = await this.settings.read();
    await this.settings.save(input, by);
    await runUnscoped("consola: diario", () =>
      this.prisma.platformAuditLog.create({
        data: { actorEmail: by, action: "support.settings", orgId: null, details: { antes: before.orgSlug, ahora: input.orgSlug } },
      }),
    );
    // Lo que esperaba a que hubiera cuenta sale ahora, sin esperar al reloj.
    void this.sweep().catch(() => undefined);
    return this.overview();
  }

  async overview(filter: { orgId?: string } = {}): Promise<PlatformSupportOverview> {
    const settings = await this.settings.read();
    const desk = await this.settings.desk();
    const since30 = new Date(Date.now() - 30 * DAY_MS);
    const since7 = new Date(Date.now() - 7 * DAY_MS);
    return runUnscoped("consola de plataforma: soporte", async () => {
      const deskOpen = desk ? { orgId: desk.orgId, channelKind: SUPPORT_CHANNEL, status: { not: "CLOSED" as const } } : null;
      const [threads, pending, inbound7d, open, awaiting, unassigned, recent, top] = await Promise.all([
        this.prisma.supportThread.findMany({
          where: filter.orgId ? { orgId: filter.orgId } : {},
          orderBy: { lastMessageAt: "desc" },
          take: filter.orgId ? 50 : 100,
          select: {
            id: true,
            orgId: true,
            supportOrgId: true,
            contactId: true,
            user: { select: { name: true, email: true } },
            org: { select: { name: true, slug: true } },
            messages: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: { text: true, direction: true, createdAt: true } },
            _count: { select: { messages: { where: { direction: "in", status: "pending" } } } },
          },
        }),
        this.prisma.supportMessage.count({ where: { direction: "in", status: "pending" } }),
        this.prisma.supportMessage.count({ where: { direction: "in", createdAt: { gte: since7 } } }),
        deskOpen ? this.prisma.conversation.count({ where: deskOpen }) : Promise.resolve(0),
        deskOpen ? this.prisma.conversation.count({ where: { ...deskOpen, awaitingReply: true } }) : Promise.resolve(0),
        deskOpen ? this.prisma.conversation.count({ where: { ...deskOpen, assignedAgentId: null } }) : Promise.resolve(0),
        this.prisma.supportMessage.findMany({
          where: { createdAt: { gte: since30 } },
          orderBy: [{ threadId: "asc" }, { createdAt: "asc" }],
          select: { threadId: true, direction: true, createdAt: true },
          take: 20_000,
        }),
        this.prisma.supportMessage.groupBy({
          by: ["orgId"],
          where: { direction: "in", createdAt: { gte: since30 } },
          _count: { _all: true },
          orderBy: { _count: { orgId: "desc" } },
          take: 5,
        }),
      ]);

      // Primera respuesta: por hilo, en orden.
      const byThread = new Map<string, { direction: SupportDirection; at: Date }[]>();
      for (const r of recent) {
        const list = byThread.get(r.threadId) ?? [];
        list.push({ direction: r.direction as SupportDirection, at: r.createdAt });
        byThread.set(r.threadId, list);
      }
      const gaps = [...byThread.values()].flatMap((l) => firstReplyGaps(l));

      // El chat de cada hilo en la Bandeja de soporte: el más reciente de su contacto.
      const contactIds = threads.filter((t) => desk && t.supportOrgId === desk.orgId && t.contactId).map((t) => t.contactId!);
      const convos = desk && contactIds.length
        ? await this.prisma.conversation.findMany({
            where: { orgId: desk.orgId, contactId: { in: contactIds } },
            orderBy: { createdAt: "desc" },
            select: { id: true, contactId: true, status: true, assignedAgent: { select: { name: true, email: true } } },
          })
        : [];
      const convoOf = new Map<string, (typeof convos)[number]>();
      for (const c of convos) if (!convoOf.has(c.contactId)) convoOf.set(c.contactId, c);

      const topOrgs = top.length
        ? await this.prisma.organization.findMany({ where: { id: { in: top.map((t) => t.orgId) } }, select: { id: true, name: true, slug: true } })
        : [];
      const orgName = new Map(topOrgs.map((o) => [o.id, o]));
      const base = desk ? orgWebUrl(desk.slug) : null;

      return {
        settings: { orgSlug: settings.orgSlug, orgName: desk?.name ?? null, inboxBase: base },
        kpis: { open, awaiting, unassigned, pending, firstReplySec: medianSeconds(gaps), inbound7d },
        topOrgs: top.map((t) => ({
          orgId: t.orgId,
          orgName: orgName.get(t.orgId)?.name ?? "—",
          orgSlug: orgName.get(t.orgId)?.slug ?? "",
          messages: t._count._all,
        })),
        threads: threads.map((t): PlatformSupportThread => {
          const last = t.messages[0];
          const c = t.contactId ? convoOf.get(t.contactId) : undefined;
          return {
            threadId: t.id,
            orgId: t.orgId,
            orgName: t.org.name,
            orgSlug: t.org.slug,
            userName: t.user.name,
            userEmail: t.user.email,
            lastText: last?.text.slice(0, 160) ?? "",
            lastDirection: (last?.direction ?? "in") as SupportDirection,
            lastAt: (last?.createdAt ?? new Date(0)).toISOString(),
            awaiting: last?.direction === "in",
            pending: t._count.messages,
            assignee: c?.assignedAgent ? (c.assignedAgent.name ?? c.assignedAgent.email) : null,
            inboxUrl: c && base ? `${base}/?c=${c.id}` : null,
          };
        }),
      };
    });
  }

  /** Resumen de las opiniones con estrellas: los últimos `days` días y los anteriores. */
  async opinionSummary(days: number): Promise<PlatformOpinionSummary> {
    const now = Date.now();
    const since = new Date(now - days * DAY_MS);
    const prevSince = new Date(now - 2 * days * DAY_MS);
    return runUnscoped("consola de plataforma: opiniones", async () => {
      const rows = await this.prisma.feedback.findMany({
        where: { kind: "opinion", rating: { not: null }, createdAt: { gte: prevSince } },
        select: { rating: true, createdAt: true },
      });
      const cur = opinionStats(rows.filter((r) => r.createdAt >= since).map((r) => r.rating!));
      const prev = opinionStats(rows.filter((r) => r.createdAt < since).map((r) => r.rating!));
      return { days, count: cur.count, avg: cur.avg, stars: cur.stars, prevCount: prev.count, prevAvg: prev.avg };
    });
  }

  /**
   * Responder una opinión: la respuesta sale por el chat de soporte de quien la
   * envió, desde la Bandeja de soporte (queda en su historial, como cualquier
   * respuesta del equipo).
   */
  async replyToFeedback(feedbackId: string, reply: string, by: string): Promise<Pick<PlatformFeedback, "id" | "status" | "reply" | "repliedAt">> {
    const f = await runUnscoped("consola: opinión a responder", () =>
      this.prisma.feedback.findUnique({ where: { id: feedbackId }, select: { id: true, orgId: true, userId: true, rating: true, message: true } }),
    );
    if (!f) throw new NotFoundException("Opinión no encontrada");
    if (!f.userId) throw new BadRequestException("La persona que la envió ya no está en Driony: no hay a quién responder.");
    const desk = await this.settings.desk();
    if (!desk) throw new BadRequestException("Primero elige en «Soporte» la cuenta que atiende el chat.");
    if (desk.orgId === f.orgId) throw new BadRequestException("Esta opinión es de la propia cuenta de soporte.");
    const userId = f.userId;

    const thread = await runInOrg(f.orgId, () => this.threadOf(f.orgId, userId));
    const full = await runUnscoped("soporte: hilo para responder una opinión", () =>
      this.prisma.supportThread.findUniqueOrThrow({
        where: { id: thread.id },
        select: {
          id: true,
          orgId: true,
          userId: true,
          user: { select: { name: true, email: true, role: true } },
          org: { select: { name: true, slug: true, plan: true } },
        },
      }),
    );
    // Lo que el cliente tuviera pendiente va antes, en su orden.
    await this.deliver(thread.id).catch(() => 0);
    const conversationId = await runInOrg(desk.orgId, async () => {
      const target = await this.deskTarget(desk, full);
      await runInOrg(full.orgId, () =>
        this.prisma.supportThread.update({ where: { id: full.id }, data: { supportOrgId: desk.orgId, contactId: target.contactId } }),
      );
      // Sale por la Bandeja de soporte como cualquier respuesta del equipo: queda en su historial.
      await this.messaging.queueOutbound(
        { conversationId: target.conversationId, type: MessageType.TEXT, text: feedbackReplyText(f, reply) },
        MessageAuthor.HUMAN,
      );
      return target.conversationId;
    });
    const updated = await runUnscoped("consola: opinión respondida", async () => {
      const r = await this.prisma.feedback.update({
        where: { id: f.id },
        data: { reply: reply.trim(), repliedAt: new Date(), status: "done" },
        select: { id: true, status: true, reply: true, repliedAt: true },
      });
      await this.prisma.platformAuditLog.create({
        data: { actorEmail: by, action: "feedback.reply", orgId: f.orgId, details: { feedbackId: f.id, conversationId } },
      });
      return r;
    });
    return {
      id: updated.id,
      status: updated.status as PlatformFeedback["status"],
      reply: updated.reply,
      repliedAt: updated.repliedAt?.toISOString() ?? null,
    };
  }
}

function toDto(m: { id: string; direction: string; text: string; status: string; createdAt: Date }): SupportMessageDto {
  return {
    id: m.id,
    direction: m.direction as SupportDirection,
    text: m.text,
    status: m.status as SupportMessageStatus,
    createdAt: m.createdAt.toISOString(),
  };
}
