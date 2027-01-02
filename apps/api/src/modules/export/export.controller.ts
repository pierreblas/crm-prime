import { BadRequestException, Controller, Get, Logger, Query, UseGuards } from "@nestjs/common";
import {
  ACCOUNT_EXPORT_DOCS_PAGE_SIZE,
  ACCOUNT_EXPORT_PAGE_SIZE,
  Role,
  type AccessTokenClaims,
  type AccountExportPage,
  type AccountExportSummary,
  type ExportDeal,
  type ExportDealEvent,
  type ExportKnowledgeDoc,
  type ExportMessage,
  type ExportNote,
} from "@crm/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { PipelineService } from "../pipeline/pipeline.service";

/** Por dónde seguir en una lista ordenada por fecha: «2026-12-31T18:30:05.123Z_<id>». */
interface TimeCursor {
  at: Date;
  id: string;
}

function parseTimeCursor(after?: string): TimeCursor | null {
  if (!after) return null;
  const cut = after.indexOf("_");
  const at = new Date(cut > 0 ? after.slice(0, cut) : "");
  const id = cut > 0 ? after.slice(cut + 1, cut + 65) : "";
  if (Number.isNaN(at.getTime()) || !id) throw new BadRequestException("No se entiende desde dónde seguir");
  return { at, id };
}

const timeCursor = (row: { createdAt: Date; id: string }) => `${row.createdAt.toISOString()}_${row.id}`;

/**
 * Lo que viene después del cursor, yendo por (fecha, id). Escrito como «desde
 * esa fecha, menos lo ya entregado de ese mismo instante» para que la base
 * use el índice por empresa y fecha en vez de recorrer la tabla.
 */
const afterTime = (c: TimeCursor | null) => (c ? { createdAt: { gte: c.at }, NOT: { createdAt: c.at, id: { lte: c.id } } } : {});

/** Corta el tramo: se pidió una fila de más para saber si quedan. */
function cut<T>(rows: T[], size: number): { items: T[]; more: boolean } {
  const more = rows.length > size;
  return { items: more ? rows.slice(0, size) : rows, more };
}

/**
 * La copia de los datos de la empresa (Ajustes › Copia de tus datos). Cada
 * lista se entrega por tramos y el navegador arma los archivos; los contactos
 * salen por `GET /contacts/export`.
 *
 * Solo un administrador: es todo lo que la empresa tiene en Driony. Vale en
 * cualquier plan, también en Gratis y con la prueba terminada: los datos son
 * de la empresa. Nunca sale un token ni una clave.
 */
@Controller("export")
@UseGuards(JwtAuthGuard)
export class ExportController {
  private readonly logger = new Logger(ExportController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly pipeline: PipelineService,
  ) {}

  /** Queda constancia de quién empezó una copia y de qué. */
  private started(user: AccessTokenClaims, what: string, total: number) {
    this.logger.log(`Copia de datos (${what}): usuario ${user.sub}, empresa ${this.tenant.orgId()}, ${total} filas`);
  }

  /** Cuánto hay de cada cosa, para enseñarlo antes de empezar. */
  @Get("summary")
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  async summary(): Promise<AccountExportSummary> {
    const orgId = this.tenant.orgId();
    const [org, contacts, conversations, messages, notes, deals, dealEvents, knowledgeDocs, flows] = await Promise.all([
      this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } }),
      this.prisma.contact.count({ where: {} }),
      this.prisma.conversation.count({ where: {} }),
      this.prisma.message.count({ where: {} }),
      this.prisma.note.count({ where: { conversation: { orgId } } }),
      this.prisma.deal.count({ where: {} }),
      this.prisma.dealEvent.count({ where: {} }),
      this.prisma.knowledgeDoc.count({ where: {} }),
      this.prisma.flow.count({ where: {} }),
    ]);
    return { company: org?.name ?? "", contacts, conversations, messages, notes, deals, dealEvents, knowledgeDocs, flows };
  }

  /** Mensajes de todos los chats, del más antiguo al más nuevo. */
  @Get("messages")
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  async messages(@CurrentUser() user: AccessTokenClaims, @Query("after") after?: string): Promise<AccountExportPage<ExportMessage>> {
    const cursor = parseTimeCursor(after);
    const rows = await this.prisma.message.findMany({
      where: afterTime(cursor),
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: ACCOUNT_EXPORT_PAGE_SIZE + 1,
      select: {
        id: true,
        conversationId: true,
        createdAt: true,
        direction: true,
        type: true,
        author: true,
        content: true,
        mediaUrl: true,
        mediaPurgedAt: true,
        transcript: true,
        note: true,
        status: true,
        conversation: {
          select: {
            channelKind: true,
            contact: { select: { name: true, phone: true } },
            channel: { select: { displayPhoneNumber: true, label: true } },
            metaPage: { select: { name: true } },
            tiktokAccount: { select: { displayName: true, username: true } },
          },
        },
      },
    });
    const { items, more } = cut(rows, ACCOUNT_EXPORT_PAGE_SIZE);
    const total = cursor ? null : await this.prisma.message.count({ where: {} });
    if (total !== null) this.started(user, "mensajes", total);
    return {
      items: items.map((m): ExportMessage => {
        const c = m.conversation;
        return {
          id: m.id,
          conversationId: m.conversationId,
          at: m.createdAt.toISOString(),
          contactName: c.contact.name,
          contactPhone: c.contact.phone,
          channel: c.channelKind,
          line: c.channel?.displayPhoneNumber ?? c.channel?.label ?? c.metaPage?.name ?? c.tiktokAccount?.displayName ?? c.tiktokAccount?.username ?? null,
          author: m.author === "CONTACT" ? "contact" : m.author === "AI" ? "ai" : "human",
          type: m.type.toLowerCase(),
          text: m.content,
          attachment: m.mediaPurgedAt ? "purged" : m.mediaUrl ? "stored" : "none",
          transcript: m.transcript || null,
          detail: m.note || null,
          status: m.direction === "INBOUND" ? null : m.status.toLowerCase(),
        };
      }),
      next: more ? timeCursor(items[items.length - 1]!) : null,
      total,
    };
  }

  /** Notas internas de los chats. */
  @Get("notes")
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  async notes(@CurrentUser() user: AccessTokenClaims, @Query("after") afterParam?: string): Promise<AccountExportPage<ExportNote>> {
    const after = afterParam?.slice(0, 64) || null;
    // Las notas no llevan empresa propia: la heredan del chat, y el filtro
    // automático por empresa no las alcanza. Aquí va a mano.
    const where = { conversation: { orgId: this.tenant.orgId() } };
    const rows = await this.prisma.note.findMany({
      where: after ? { AND: [where, { id: { gt: after } }] } : where,
      orderBy: { id: "asc" },
      take: ACCOUNT_EXPORT_PAGE_SIZE + 1,
      select: {
        id: true,
        conversationId: true,
        body: true,
        createdAt: true,
        author: { select: { name: true, email: true } },
        conversation: { select: { contact: { select: { name: true, phone: true } } } },
      },
    });
    const { items, more } = cut(rows, ACCOUNT_EXPORT_PAGE_SIZE);
    const total = after ? null : await this.prisma.note.count({ where });
    if (total !== null) this.started(user, "notas", total);
    return {
      items: items.map(
        (n): ExportNote => ({
          id: n.id,
          conversationId: n.conversationId,
          at: n.createdAt.toISOString(),
          contactName: n.conversation.contact.name,
          contactPhone: n.conversation.contact.phone,
          author: n.author?.name ?? n.author?.email ?? null,
          body: n.body,
        }),
      ),
      next: more ? items[items.length - 1]!.id : null,
      total,
    };
  }

  /** Oportunidades, con su etapa de ahora. */
  @Get("deals")
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  async deals(@CurrentUser() user: AccessTokenClaims, @Query("after") afterParam?: string): Promise<AccountExportPage<ExportDeal>> {
    const after = afterParam?.slice(0, 64) || null;
    const rows = await this.prisma.deal.findMany({
      where: after ? { id: { gt: after } } : {},
      orderBy: { id: "asc" },
      take: ACCOUNT_EXPORT_PAGE_SIZE + 1,
      select: {
        id: true,
        title: true,
        value: true,
        currency: true,
        discardedAt: true,
        closedAt: true,
        createdAt: true,
        lostReason: true,
        fields: true,
        contact: { select: { name: true, phone: true } },
        stage: { select: { name: true, isWon: true, isLost: true, pipeline: { select: { name: true } } } },
        owner: { select: { name: true, email: true } },
      },
    });
    const { items, more } = cut(rows, ACCOUNT_EXPORT_PAGE_SIZE);
    const total = after ? null : await this.prisma.deal.count({ where: {} });
    if (total !== null) this.started(user, "oportunidades", total);
    return {
      items: items.map((d): ExportDeal => {
        const fields: Record<string, string> = {};
        if (d.fields && typeof d.fields === "object" && !Array.isArray(d.fields)) {
          for (const [k, v] of Object.entries(d.fields as Record<string, unknown>)) {
            if (v !== null && v !== undefined && v !== "") fields[k] = typeof v === "string" ? v : JSON.stringify(v);
          }
        }
        return {
          id: d.id,
          title: d.title,
          contactName: d.contact.name,
          contactPhone: d.contact.phone,
          pipeline: d.stage.pipeline.name,
          stage: d.stage.name,
          state: d.discardedAt ? "discarded" : d.stage.isWon ? "won" : d.stage.isLost ? "lost" : "open",
          value: d.value === null ? null : Number(d.value),
          currency: d.currency,
          owner: d.owner?.name ?? d.owner?.email ?? null,
          createdAt: d.createdAt.toISOString(),
          closedAt: d.closedAt?.toISOString() ?? null,
          lostReason: d.lostReason,
          fields,
        };
      }),
      next: more ? items[items.length - 1]!.id : null,
      total,
    };
  }

  /** Historial de las oportunidades: cada cambio de etapa, de vendedor, de valor… */
  @Get("deal-events")
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  async dealEvents(@CurrentUser() user: AccessTokenClaims, @Query("after") after?: string): Promise<AccountExportPage<ExportDealEvent>> {
    const cursor = parseTimeCursor(after);
    const rows = await this.prisma.dealEvent.findMany({
      where: afterTime(cursor),
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: ACCOUNT_EXPORT_PAGE_SIZE + 1,
    });
    const { items, more } = cut(rows, ACCOUNT_EXPORT_PAGE_SIZE);
    const total = cursor ? null : await this.prisma.dealEvent.count({ where: {} });
    if (total !== null) this.started(user, "historial de oportunidades", total);
    // Con nombres en vez de códigos, igual que en la ficha de la oportunidad.
    const [described, deals] = await Promise.all([
      this.pipeline.describeDealEvents(items),
      this.prisma.deal.findMany({ where: { id: { in: [...new Set(items.map((e) => e.dealId))] } }, select: { id: true, title: true } }),
    ]);
    const title = new Map(deals.map((d) => [d.id, d.title]));
    return {
      items: items.map((e, i): ExportDealEvent => {
        const d = described[i]!;
        return {
          id: e.id,
          dealId: e.dealId,
          dealTitle: title.get(e.dealId) ?? "",
          at: e.createdAt.toISOString(),
          kind: d.kind,
          fromStage: d.fromStage,
          toStage: d.toStage,
          actor: d.actor.label,
          detail: d.detail,
        };
      }),
      next: more ? timeCursor(items[items.length - 1]!) : null,
      total,
    };
  }

  /** Documentos de conocimiento, con su texto. Van de pocos en pocos: cada uno puede ser largo. */
  @Get("knowledge")
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  async knowledge(@CurrentUser() user: AccessTokenClaims, @Query("after") afterParam?: string): Promise<AccountExportPage<ExportKnowledgeDoc>> {
    const after = afterParam?.slice(0, 64) || null;
    const rows = await this.prisma.knowledgeDoc.findMany({
      where: after ? { id: { gt: after } } : {},
      orderBy: { id: "asc" },
      take: ACCOUNT_EXPORT_DOCS_PAGE_SIZE + 1,
      select: { id: true, title: true, source: true, isActive: true, createdAt: true, content: true },
    });
    const { items, more } = cut(rows, ACCOUNT_EXPORT_DOCS_PAGE_SIZE);
    const total = after ? null : await this.prisma.knowledgeDoc.count({ where: {} });
    if (total !== null) this.started(user, "documentos de conocimiento", total);
    return {
      items: items.map(
        (k): ExportKnowledgeDoc => ({
          id: k.id,
          title: k.title,
          source: k.source,
          active: k.isActive,
          createdAt: k.createdAt.toISOString(),
          content: k.content,
        }),
      ),
      next: more ? items[items.length - 1]!.id : null,
      total,
    };
  }
}
