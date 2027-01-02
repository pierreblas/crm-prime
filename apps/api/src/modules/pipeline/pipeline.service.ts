import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { contactCurrency, conversionsAfterRoleChange, leadFieldsOf, parseLeadOrigin, parseStageConversionEvents,
  NO_CONDITIONS,
  stageAutomationConditionsSchema,
  type StageAutomationConditions,
} from "@crm/shared";
import { DEFAULT_LOSS_REASONS } from "@crm/shared";
import type {
  BulkDealsInput,
  BulkDealsResult,
  DealEventDto,
  LossReasonDto,
  CreateDealInput,
  CreatePipelineInput,
  CreateStageAutomationInput,
  CreateStageInput,
  DealDto,
  DiscardDealInput,
  MoveDealInput,
  PipelineDto,
  PipelineSummaryDto,
  PipelineView,
  ReorderStagesInput,
  StageAutomationDto,
  StageDto,
  StageRef,
  UpdateDealInput,
  UpdatePipelineInput,
  UpdateStageAutomationInput,
  UpdateStageInput,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { withContactLock } from "../../infra/prisma/contact-lock";
import { runAsActor } from "../../infra/tenant/actor";
import { TenantService } from "../../infra/tenant/tenant.service";
import { PlansService } from "../plans/plans.service";
import { PermissionsService } from "../permissions/permissions.service";
import { runInOrg, runUnscoped } from "../../infra/tenant/tenant.context";
import { env } from "../../common/utils/env";
import { publicApiBase } from "../../common/utils/public-api-base";
import { decideIntake, intakeDeal, pickLeastLoaded } from "./intake";

/**
 * Etapas con las que arranca un embudo nuevo (y cualquier empresa nueva). Las
 * de rol llevan ya su conversión de Meta: así la atribución de anuncios
 * funciona sin configurar nada más que activarla en Integraciones.
 */
export const DEFAULT_STAGES = [
  { name: "Entrantes", order: 0 },
  { name: "Contactado", order: 1 },
  { name: "Calificado", order: 2, isQualified: true, conversionEvents: [{ eventName: "LeadSubmitted", withValue: false }] },
  { name: "Propuesta", order: 3 },
  { name: "Ganado", order: 4, isWon: true, conversionEvents: [{ eventName: "Purchase", withValue: true }] },
  { name: "Perdido", order: 5, isLost: true },
];

const DEAL_INCLUDE = {
  contact: {
    include: {
      source: true,
      tags: { include: { tag: { select: { name: true, color: true } } } },
      // Solo la conversación más reciente: es la que se abre desde la tarjeta.
      conversations: {
        orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
        take: 1,
        select: { id: true, awaitingReply: true, lastMessageAt: true, lastInboundAt: true, unreadCount: true },
      },
    },
  },
  owner: true,
  stage: { select: { pipelineId: true } },
} as const;

const PIPELINE_INCLUDE = {
  channels: { select: { id: true } },
  bot: { select: { id: true, name: true } },
  _count: { select: { stages: true } },
} as const;

/** Token secreto de un webhook de etapa (apto para URL). */
function newToken(): string {
  return randomBytes(24).toString("base64url");
}

const STAGE_INCLUDE = {
  automations: {
    orderBy: { order: "asc" as const },
    include: { flow: { select: { name: true, isActive: true } } },
  },
} as const;

type AutomationRow = {
  id: string;
  stageId: string;
  trigger: string;
  flowId: string;
  delayMinutes: number | null;
  conditions?: unknown;
  token: string | null;
  enabled: boolean;
  order: number;
  flow: { name: string; isActive: boolean };
};

// Barrido del descarte automático: cada hora, y una primera pasada al minuto
// de arrancar.
const SWEEP_EVERY_MS = 60 * 60 * 1000;
const SWEEP_FIRST_MS = 60 * 1000;

@Injectable()
export class PipelineService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("Pipeline");
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly events: EventEmitter2,
    private readonly plans: PlansService,
    private readonly perms: PermissionsService,
  ) {}

  onModuleInit(): void {
    if (env("PIPELINE_SWEEP") === "off") return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    setTimeout(() => void this.sweep(), SWEEP_FIRST_MS).unref();
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ── Tablero ─────────────────────────────────────────────────
  async getPipeline(pipelineId?: string, view: PipelineView = "open", userId?: string): Promise<PipelineDto> {
    // Alcance del usuario: solo las oportunidades de los contactos que ve.
    const scope = userId ? await this.perms.contactWhere(userId) : null;
    let pipelines = await this.listPipelines();
    if (!pipelines.length) {
      // Empresa sin embudo (instalación anterior a esta versión, sin migrar):
      // se crea el predeterminado y se sigue.
      await this.createPipeline({ name: "Ventas", makeDefault: true });
      pipelines = await this.listPipelines();
    }
    const current =
      pipelines.find((p) => p.id === pipelineId) ??
      pipelines.find((p) => p.isDefault) ??
      pipelines[0]!;

    const [stagesAll, deals, discardedCount] = await Promise.all([
      this.prisma.pipelineStage.findMany({
        orderBy: [{ pipeline: { order: "asc" } }, { order: "asc" }],
        include: { pipeline: { select: { name: true } }, ...STAGE_INCLUDE },
      }),
      this.prisma.deal.findMany({
        where: {
          stage: { pipelineId: current.id },
          discardedAt: view === "discarded" ? { not: null } : null,
          ...(scope ? { contact: scope } : {}),
        },
        orderBy: view === "discarded" ? { discardedAt: "desc" } : { createdAt: "desc" },
        include: DEAL_INCLUDE,
      }),
      this.prisma.deal.count({
        where: { stage: { pipelineId: current.id }, discardedAt: { not: null } },
      }),
    ]);

    return {
      pipelineId: current.id,
      pipelines,
      stages: stagesAll.filter((s) => s.pipelineId === current.id).map((s) => this.toStageDto(s)),
      stagesAll: stagesAll.map((s) => ({ ...this.toStageDto(s), pipelineName: s.pipeline.name })),
      deals: deals.map((d) => this.toDealDto(d)),
      view,
      discardedCount,
    };
  }

  // ── Embudos ─────────────────────────────────────────────────
  async listPipelines(): Promise<PipelineSummaryDto[]> {
    const rows = await this.prisma.pipeline.findMany({
      orderBy: { order: "asc" },
      include: PIPELINE_INCLUDE,
    });
    if (!rows.length) return [];
    const [stages, open] = await Promise.all([
      this.prisma.pipelineStage.findMany({ select: { id: true, pipelineId: true } }),
      this.prisma.deal.groupBy({
        by: ["stageId"],
        where: { discardedAt: null },
        _count: { _all: true },
      }),
    ]);
    const stageToPipeline = new Map(stages.map((s) => [s.id, s.pipelineId]));
    const openByPipeline = new Map<string, number>();
    for (const g of open) {
      const p = stageToPipeline.get(g.stageId);
      if (p) openByPipeline.set(p, (openByPipeline.get(p) ?? 0) + g._count._all);
    }
    return rows.map((p) => this.toPipelineDto(p, openByPipeline.get(p.id) ?? 0));
  }

  /** El embudo predeterminado de la empresa (se crea si no hay ninguno). */
  async defaultPipeline(): Promise<{ id: string }> {
    const p =
      (await this.prisma.pipeline.findFirst({ where: { isDefault: true }, select: { id: true } })) ??
      (await this.prisma.pipeline.findFirst({ orderBy: { order: "asc" }, select: { id: true } }));
    if (p) return p;
    return this.createPipeline({ name: "Ventas", makeDefault: true });
  }

  async createPipeline(input: CreatePipelineInput): Promise<PipelineSummaryDto> {
    const orgId = this.tenant.orgId();
    const [last, count] = await Promise.all([
      this.prisma.pipeline.findFirst({ orderBy: { order: "desc" }, select: { order: true } }),
      this.prisma.pipeline.count(),
    ]);
    const makeDefault = count === 0 || !!input.makeDefault;

    const created = await this.prisma.$transaction(async (tx) => {
      const p = await tx.pipeline.create({
        data: {
          orgId,
          name: input.name.trim(),
          order: (last?.order ?? -1) + 1,
          isDefault: makeDefault,
        },
      });
      if (makeDefault && count > 0) {
        await tx.pipeline.updateMany({
          where: { orgId, id: { not: p.id } },
          data: { isDefault: false },
        });
      }
      // Un embudo que no es de ventas (soporte, posventa…) nace sin avisar nada a Meta.
      const quiet = input.conversions === false ? { conversionEvents: [] } : {};
      await tx.pipelineStage.createMany({
        data: DEFAULT_STAGES.map((s) => ({ ...s, ...quiet, orgId, pipelineId: p.id })),
      });
      const entrada = await tx.pipelineStage.findFirst({
        where: { pipelineId: p.id },
        orderBy: { order: "asc" },
        select: { id: true },
      });
      return tx.pipeline.update({
        where: { id: p.id },
        data: { inboundStageId: entrada?.id ?? null },
        include: PIPELINE_INCLUDE,
      });
    });
    this.changed();
    return this.toPipelineDto(created, 0);
  }

  async updatePipeline(id: string, input: UpdatePipelineInput): Promise<PipelineSummaryDto> {
    const existing = await this.prisma.pipeline.findUnique({
      where: { id },
      include: { stages: { select: { id: true } } },
    });
    if (!existing) throw new NotFoundException("Embudo no encontrado");
    if (input.inboundStageId && !existing.stages.some((s) => s.id === input.inboundStageId)) {
      throw new BadRequestException("La etapa de entrada no es de este embudo");
    }
    const orgId = this.tenant.orgId();

    const updated = await this.prisma.$transaction(async (tx) => {
      // Solo puede haber un predeterminado; se cambia eligiendo otro, nunca
      // quitándoselo al actual.
      if (input.isDefault === true) {
        await tx.pipeline.updateMany({ where: { orgId, id: { not: id } }, data: { isDefault: false } });
      }
      // Números que entran a este embudo: los que no estén en la lista vuelven
      // al predeterminado (pipelineId null).
      if (input.channelIds) {
        await tx.whatsappConnection.updateMany({
          where: { pipelineId: id, id: { notIn: input.channelIds } },
          data: { pipelineId: null },
        });
        if (input.channelIds.length) {
          await tx.whatsappConnection.updateMany({
            where: { id: { in: input.channelIds } },
            data: { pipelineId: id },
          });
        }
      }
      return tx.pipeline.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.isDefault === true ? { isDefault: true } : {}),
          ...(input.inboundEnabled !== undefined ? { inboundEnabled: input.inboundEnabled } : {}),
          ...(input.inboundStageId !== undefined ? { inboundStageId: input.inboundStageId } : {}),
          ...(input.inboundDiscardDays !== undefined
            ? { inboundDiscardDays: input.inboundDiscardDays }
            : {}),
          ...(input.botId !== undefined ? { botId: input.botId } : {}),
        },
        include: PIPELINE_INCLUDE,
      });
    });
    this.changed();
    return this.toPipelineDto(updated, await this.openCount(id));
  }

  async deletePipeline(id: string): Promise<{ ok: true }> {
    const p = await this.prisma.pipeline.findUnique({ where: { id } });
    if (!p) throw new NotFoundException("Embudo no encontrado");
    if (p.isDefault) {
      throw new BadRequestException(
        "No se puede eliminar el embudo predeterminado: marca otro como predeterminado primero",
      );
    }
    const deals = await this.prisma.deal.count({ where: { stage: { pipelineId: id } } });
    if (deals > 0) {
      throw new BadRequestException(
        "El embudo tiene oportunidades. Muévelas o elimínalas antes de borrarlo.",
      );
    }
    await this.prisma.pipeline.delete({ where: { id } }); // las etapas caen en cascada
    this.changed();
    return { ok: true };
  }

  async reorderPipelines(ids: string[]): Promise<{ ok: true }> {
    await this.prisma.$transaction(
      ids.map((id, i) => this.prisma.pipeline.update({ where: { id }, data: { order: i } })),
    );
    this.changed();
    return { ok: true };
  }

  /**
   * Todas las etapas de la empresa, en orden de embudo y de etapa. El embudo
   * predeterminado va primero: su primera etapa es la que se ofrece por defecto.
   */
  async listStagesAll(): Promise<StageRef[]> {
    const rows = await this.prisma.pipelineStage.findMany({
      orderBy: [{ pipeline: { isDefault: "desc" } }, { pipeline: { order: "asc" } }, { order: "asc" }],
      include: { pipeline: { select: { name: true } }, ...STAGE_INCLUDE },
    });
    return rows.map((s) => ({ ...this.toStageDto(s), pipelineName: s.pipeline.name }));
  }

  // ── Oportunidades ───────────────────────────────────────────
  /** Oportunidades abiertas de un contacto, la más reciente primero. */
  async dealsForContact(contactId: string): Promise<DealDto[]> {
    if (!contactId) throw new BadRequestException("Falta contactId");
    const rows = await this.prisma.deal.findMany({
      where: { contactId, discardedAt: null },
      orderBy: { createdAt: "desc" },
      include: DEAL_INCLUDE,
    });
    return rows.map((d) => this.toDealDto(d));
  }

  async createDeal(input: CreateDealInput): Promise<DealDto> {
    const contact = await this.prisma.contact.findUnique({ where: { id: input.contactId } });
    if (!contact) throw new NotFoundException("Contacto no encontrado");
    // A mano cuenta contra el plan; la entrada automática desde WhatsApp, no.
    await this.plans.assertCanAdd("deals");

    let stageId = input.stageId;
    if (!stageId) {
      const pipelineId = input.pipelineId ?? (await this.defaultPipeline()).id;
      stageId = (
        await this.prisma.pipelineStage.findFirst({
          where: { pipelineId },
          orderBy: { order: "asc" },
          select: { id: true },
        })
      )?.id;
    }
    if (!stageId) throw new BadRequestException("No hay etapas configuradas");

    const deal = await this.prisma.deal.create({
      data: {
        orgId: this.tenant.orgId(),
        contactId: input.contactId,
        stageId,
        title: input.title,
        value: input.value,
        // Sin moneda explícita: la del contacto (fijada o la de su país).
        currency: input.currency ?? contactCurrency(contact) ?? "USD",
      },
      include: DEAL_INCLUDE,
    });
    this.changed(deal.id);
    this.enteredStage(deal.id, deal.contactId, stageId);
    return this.toDealDto(deal);
  }

  /** Mover a otra etapa (también a la de otro embudo). Si estaba descartada, vuelve. */
  //
  // `silent` es para DESHACER un movimiento (el «Deshacer» del copiloto): la
  // oportunidad vuelve a donde estaba sin avisar de que «entró» en esa etapa,
  // porque no entró: sus automatizaciones y flujos ya corrieron en su día.
  async moveDeal(id: string, input: MoveDealInput, opts: { silent?: boolean } = {}): Promise<DealDto> {
    const stage = await this.prisma.pipelineStage.findUnique({ where: { id: input.stageId } });
    if (!stage) throw new BadRequestException("Etapa inválida");

    const deal = await this.prisma.deal
      .update({
        where: { id },
        data: {
          stageId: input.stageId,
          discardedAt: null,
          discardReason: null,
          // En una etapa de perdido, el motivo (si lo hay). Al salir, lo borra la base.
          ...(stage.isLost && input.lostReason !== undefined ? { lostReason: input.lostReason?.trim() || null } : {}),
        },
        include: DEAL_INCLUDE,
      })
      .catch(() => {
        throw new NotFoundException("Deal no encontrado");
      });
    this.changed(deal.id);
    if (!opts.silent) this.enteredStage(deal.id, deal.contactId, input.stageId);
    return this.toDealDto(deal);
  }

  /**
   * Quita una oportunidad recién creada por error (el «Deshacer» del copiloto).
   * No pide el permiso de eliminar: quien llama ya comprobó que la creó esa
   * misma persona hace un momento y que nadie la ha movido.
   */
  async removeJustCreated(id: string): Promise<void> {
    const { count } = await this.prisma.deal.deleteMany({ where: { id } });
    if (count) this.changed();
  }

  async updateDeal(id: string, input: UpdateDealInput): Promise<DealDto> {
    // Para avisar si cambia el responsable (los flujos pueden arrancar con eso).
    const before =
      input.ownerId !== undefined ? await this.prisma.deal.findUnique({ where: { id }, select: { ownerId: true } }) : null;
    // Campos del lead: lo que viene se guarda sobre lo que hay; una clave vacía borra ese dato.
    let fields: Record<string, string> | undefined;
    if (input.fields !== undefined) {
      const current = await this.prisma.deal.findUnique({ where: { id }, select: { fields: true } });
      fields = leadFieldsOf(current?.fields);
      for (const [k, v] of Object.entries(input.fields)) {
        if (v.trim()) fields[k] = v.trim();
        else delete fields[k];
      }
    }
    const deal = await this.prisma.deal
      .update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.value !== undefined ? { value: input.value } : {}),
          ...(input.currency !== undefined ? { currency: input.currency } : {}),
          ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
          ...(fields !== undefined ? { fields } : {}),
        },
        include: DEAL_INCLUDE,
      })
      .catch(() => {
        throw new NotFoundException("Deal no encontrado");
      });
    this.changed(deal.id);
    if (before && before.ownerId !== deal.ownerId) this.ownerChanged(deal.id, deal.contactId, deal.ownerId);
    // Las compras que esperaban el valor para avisar a Meta salen ahora (ConversionsService).
    if (input.value !== undefined && Number(deal.value ?? 0) > 0) {
      this.events.emit("deal.value_changed", { orgId: this.tenant.orgId(), dealId: deal.id });
    }
    return this.toDealDto(deal);
  }

  async discardDeal(id: string, input: DiscardDealInput): Promise<DealDto> {
    const deal = await this.prisma.deal
      .update({
        where: { id },
        data: { discardedAt: new Date(), discardReason: input.reason?.trim() || "manual" },
        include: DEAL_INCLUDE,
      })
      .catch(() => {
        throw new NotFoundException("Deal no encontrado");
      });
    this.changed(deal.id);
    return this.toDealDto(deal);
  }

  async restoreDeal(id: string): Promise<DealDto> {
    const deal = await this.prisma.deal
      .update({
        where: { id },
        data: { discardedAt: null, discardReason: null },
        include: DEAL_INCLUDE,
      })
      .catch(() => {
        throw new NotFoundException("Deal no encontrado");
      });
    this.changed(deal.id);
    return this.toDealDto(deal);
  }

  async deleteDeal(id: string, userId: string): Promise<{ ok: true }> {
    if (!(await this.deleteDeals(userId, [id]))) throw new NotFoundException("Deal no encontrado");
    return { ok: true };
  }

  /**
   * Eliminar de verdad (descartar solo las aparta): con el permiso de
   * eliminar y solo las de contactos que esa persona ve. Se va su historial;
   * el contacto y su chat se quedan.
   */
  async deleteDeals(userId: string, ids: string[]): Promise<number> {
    await this.perms.assertAction(userId, "delete");
    const scope = await this.perms.contactWhere(userId);
    const { count } = await this.prisma.deal.deleteMany({
      where: { id: { in: [...new Set(ids)] }, ...(scope ? { contact: scope } : {}) },
    });
    if (count) this.changed();
    return count;
  }

  // ── Entrada automática desde WhatsApp ───────────────────────
  /**
   * Se llama con cada mensaje entrante. Si la empresa activó la entrada
   * automática en el embudo del número (o en el predeterminado) y el contacto
   * no tiene una oportunidad en curso, se crea una en la etapa de entrada,
   * asignada al vendedor de su fuente con menos carga. Si tenía una
   * descartada por inactividad, vuelve: acaba de responder.
   */
  async intakeFromWhatsapp(
    contactId: string,
    channelId: string | null,
    conversationId: string | null = null,
    /** Messenger/Instagram: el embudo elegido para esa página (no hay número de WhatsApp). */
    pipelineId: string | null = null,
  ): Promise<void> {
    return runAsActor("system:whatsapp", () => this.intake(contactId, channelId, conversationId, pipelineId));
  }

  private async intake(contactId: string, channelId: string | null, conversationId: string | null, forcedPipelineId: string | null = null): Promise<void> {
    const channel = channelId
      ? await this.prisma.whatsappConnection.findUnique({
          where: { id: channelId },
          select: { pipelineId: true },
        })
      : null;
    const withStages = { include: { stages: { orderBy: { order: "asc" as const } } } };
    const wanted = channel?.pipelineId ?? forcedPipelineId;
    const pipeline =
      (wanted ? await this.prisma.pipeline.findUnique({ where: { id: wanted }, ...withStages }) : null) ??
      (await this.prisma.pipeline.findFirst({ where: { isDefault: true }, ...withStages }));
    if (!pipeline || !pipeline.inboundEnabled) return;
    const entry = pipeline.stages.find((s) => s.id === pipeline.inboundStageId) ?? pipeline.stages[0];
    if (!entry) return;

    // Lo normal (ya tiene una en curso) no espera turno: corre con cada mensaje.
    if (decideIntake(await intakeDeal(this.prisma, contactId), pipeline.id) === "skip") return;

    const contact = await this.prisma.contact.findUnique({
      where: { id: contactId },
      select: { orgId: true, name: true, phone: true, sourceId: true },
    });
    if (!contact) return;
    const ownerId = await this.pickOwner(contact.sourceId, pipeline.id);
    const deal = await withContactLock(this.prisma, contactId, async (tx) => {
      const last = await intakeDeal(tx, contactId);
      const decision = decideIntake(last, pipeline.id);
      if (decision === "skip") return null;
      if (decision === "restore" && last) {
        await tx.deal.update({ where: { id: last.id }, data: { discardedAt: null, discardReason: null, stageId: entry.id } });
        return { id: last.id, created: false };
      }
      const made = await tx.deal.create({
        data: {
          orgId: contact.orgId,
          contactId,
          stageId: entry.id,
          ownerId,
          title: contact.name ?? contact.phone,
          currency: contactCurrency(contact) ?? "USD",
        },
      });
      return { id: made.id, created: true };
    });
    if (!deal) return;
    // La conversación sigue al mismo vendedor: le aparece en "Mías" sin que
    // nadie la reparta a mano. Solo si nadie la había asignado ya.
    if (deal.created && ownerId && conversationId) {
      await this.prisma.conversation.updateMany({
        where: { id: conversationId, assignedAgentId: null },
        data: { assignedAgentId: ownerId },
      });
    }
    this.changed(deal.id);
    this.enteredStage(deal.id, contactId, entry.id);
  }

  /**
   * La oportunidad llegó a una etapa (movida o creada ahí): lo escuchan los
   * flujos «cambia de etapa» y las automatizaciones de la etapa.
   */
  // ── Historial ───────────────────────────────────────────────
  async dealEvents(dealId: string): Promise<DealEventDto[]> {
    const rows = await this.prisma.dealEvent.findMany({ where: { dealId }, orderBy: { createdAt: "desc" }, take: 100 });
    return this.describeDealEvents(rows);
  }

  /**
   * Los movimientos con nombres en vez de códigos (etapas, personas, flujos),
   * en el mismo orden en que llegan. Lo usan la ficha de la oportunidad y la
   * copia de datos de la empresa.
   */
  async describeDealEvents(
    rows: ReadonlyArray<{ id: string; kind: string; fromStageId: string | null; toStageId: string | null; meta: unknown; actor: string | null; createdAt: Date }>,
  ): Promise<DealEventDto[]> {
    const stageIds = new Set<string>();
    const userIds = new Set<string>();
    const flowIds = new Set<string>();
    for (const r of rows) {
      if (r.fromStageId) stageIds.add(r.fromStageId);
      if (r.toStageId) stageIds.add(r.toStageId);
      if (r.actor?.startsWith("user:")) userIds.add(r.actor.slice(5));
      if (r.actor?.startsWith("flow:")) flowIds.add(r.actor.slice(5));
      if (r.kind === "owner") {
        const m = (r.meta ?? {}) as { from?: string | null; to?: string | null };
        if (m.from) userIds.add(m.from);
        if (m.to) userIds.add(m.to);
      }
    }
    const [stages, users, flows] = await Promise.all([
      this.prisma.pipelineStage.findMany({ where: { id: { in: [...stageIds] } }, select: { id: true, name: true } }),
      this.prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true, email: true } }),
      this.prisma.flow.findMany({ where: { id: { in: [...flowIds] } }, select: { id: true, name: true } }),
    ]);
    const stageName = new Map(stages.map((s) => [s.id, s.name]));
    const userName = new Map(users.map((u) => [u.id, u.name ?? u.email]));
    const flowName = new Map(flows.map((f) => [f.id, f.name]));
    const SYSTEM: Record<string, string> = {
      "auto-discard": "Descarte automático",
      whatsapp: "Entrada desde WhatsApp",
      meta: "Formulario de Meta",
      cotizador: "Cotizador de implementaciones",
    };
    const actorOf = (a: string | null): DealEventDto["actor"] => {
      if (!a) return { kind: "unknown", label: "Sistema" };
      if (a === "ai") return { kind: "ai", label: "Agente de IA" };
      if (a.startsWith("user:")) return { kind: "user", label: userName.get(a.slice(5)) ?? "Una persona del equipo" };
      if (a.startsWith("flow:")) return { kind: "flow", label: `Flujo «${flowName.get(a.slice(5)) ?? "eliminado"}»` };
      if (a.startsWith("api:")) return { kind: "api", label: "API" };
      if (a.startsWith("system:")) return { kind: "system", label: SYSTEM[a.slice(7)] ?? "Proceso automático" };
      return { kind: "unknown", label: "Sistema" };
    };
    const money = (v: unknown, c: unknown) => (v === null || v === undefined ? "sin valor" : `${Number(v).toLocaleString("es")} ${String(c ?? "")}`.trim());
    return rows.map((r) => {
      const m = (r.meta ?? {}) as Record<string, unknown>;
      let detail: string | null = null;
      if (r.kind === "owner") {
        const from = m.from ? (userName.get(String(m.from)) ?? "otro vendedor") : "sin vendedor";
        const to = m.to ? (userName.get(String(m.to)) ?? "otro vendedor") : "sin vendedor";
        detail = `${from} → ${to}`;
      } else if (r.kind === "discarded") {
        detail = m.reason === "auto" ? "Sin respuesta del contacto" : m.reason && m.reason !== "manual" ? String(m.reason) : null;
      } else if (r.kind === "lost_reason") {
        detail = String(m.reason ?? "");
      } else if (r.kind === "value") {
        detail = `${money(m.from, m.currency)} → ${money(m.to, m.currency)}`;
      } else if (r.kind === "form") {
        // «Curso Power BI» · campaña «Bootcamp» · anuncio «AD1»
        detail = [m.form ? `«${String(m.form)}»` : null, m.campaign ? `campaña «${String(m.campaign)}»` : null, m.ad ? `anuncio «${String(m.ad)}»` : null]
          .filter(Boolean)
          .join(" · ");
      } else if (r.kind === "booking") {
        // «Cita reservada: Corte · martes, 3 de noviembre, 10:30»
        detail = `${String(m.label ?? "Cita")}: ${String(m.service ?? "")} · ${String(m.when ?? "")}${m.reason ? ` (${String(m.reason)})` : ""}`;
      } else if (r.kind === "quote") {
        // «COT-2026-0007 v2 aceptada por el cliente · 1.200 USD» (solo en la empresa propia de Driony)
        const version = m.version === null || m.version === undefined ? "" : ` v${String(m.version)}`;
        const amount = typeof m.amountCents === "number" ? ` · ${money(m.amountCents / 100, m.currency)}` : "";
        detail = `${String(m.number ?? "Cotización")}${version} ${String(m.label ?? "")}${amount}${m.reason ? ` (${String(m.reason)})` : ""}`;
      }
      return {
        id: r.id,
        kind: r.kind as DealEventDto["kind"],
        fromStage: r.fromStageId ? (stageName.get(r.fromStageId) ?? "etapa eliminada") : null,
        toStage: r.toStageId ? (stageName.get(r.toStageId) ?? "etapa eliminada") : null,
        actor: actorOf(r.actor),
        detail,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  // ── Motivos de pérdida ──────────────────────────────────────
  async lossReasons(): Promise<LossReasonDto[]> {
    let rows = await this.prisma.lossReason.findMany({ orderBy: [{ order: "asc" }, { createdAt: "asc" }], select: { id: true, name: true } });
    if (rows.length === 0) {
      // Primera vez: una lista de partida que la empresa puede cambiar.
      await this.prisma.lossReason.createMany({
        data: DEFAULT_LOSS_REASONS.map((name, i) => ({ orgId: this.tenant.orgId(), name, order: i })),
        skipDuplicates: true,
      });
      rows = await this.prisma.lossReason.findMany({ orderBy: { order: "asc" }, select: { id: true, name: true } });
    }
    return rows;
  }

  async saveLossReasons(names: string[]): Promise<LossReasonDto[]> {
    const unique = [...new Map(names.map((n) => [n.trim().toLowerCase(), n.trim()])).values()].filter(Boolean);
    const orgId = this.tenant.orgId();
    await this.prisma.lossReason.deleteMany({ where: { name: { notIn: unique } } });
    for (let i = 0; i < unique.length; i++) {
      await this.prisma.lossReason.upsert({
        where: { orgId_name: { orgId, name: unique[i]! } },
        create: { orgId, name: unique[i]!, order: i },
        update: { order: i },
      });
    }
    return this.prisma.lossReason.findMany({ orderBy: { order: "asc" }, select: { id: true, name: true } });
  }

  // ── Acciones en bloque ──────────────────────────────────────
  async bulk(input: BulkDealsInput, userId?: string): Promise<BulkDealsResult> {
    if (input.action === "delete") {
      if (!userId) throw new ForbiddenException("Eliminar necesita saber quién lo pide");
      const deleted = await this.deleteDeals(userId, input.ids);
      return { updated: deleted, skipped: new Set(input.ids).size - deleted };
    }
    const deals = await this.prisma.deal.findMany({
      where: { id: { in: input.ids } },
      select: { id: true, contactId: true, stageId: true, discardedAt: true, ownerId: true },
    });
    let updated = 0;
    if (input.action === "move") {
      const stage = await this.prisma.pipelineStage.findUnique({ where: { id: input.stageId! } });
      if (!stage) throw new BadRequestException("Etapa inválida");
      for (const d of deals) {
        if (d.stageId === stage.id && !d.discardedAt) continue;
        await this.prisma.deal.update({
          where: { id: d.id },
          data: {
            stageId: stage.id,
            discardedAt: null,
            discardReason: null,
            ...(stage.isLost && input.lostReason !== undefined ? { lostReason: input.lostReason?.trim() || null } : {}),
          },
        });
        this.enteredStage(d.id, d.contactId, stage.id);
        updated++;
      }
    } else if (input.action === "owner") {
      if (input.ownerId) {
        const user = await this.prisma.user.findFirst({ where: { id: input.ownerId, isActive: true }, select: { id: true } });
        if (!user) throw new BadRequestException("Ese vendedor no existe o está desactivado");
      }
      const r = await this.prisma.deal.updateMany({
        // «Distinto de X» en SQL deja fuera los vacíos: se piden explícitamente.
        where: {
          id: { in: deals.map((d) => d.id) },
          ...(input.ownerId ? { OR: [{ ownerId: null }, { ownerId: { not: input.ownerId } }] } : { ownerId: { not: null } }),
        },
        data: { ownerId: input.ownerId ?? null },
      });
      updated = r.count;
      for (const d of deals) {
        if (d.ownerId !== (input.ownerId ?? null)) this.ownerChanged(d.id, d.contactId, input.ownerId ?? null);
      }
    } else if (input.action === "tag") {
      const name = input.tag!.trim();
      const orgId = this.tenant.orgId();
      const tag = await this.prisma.tag.upsert({ where: { orgId_name: { orgId, name } }, create: { orgId, name }, update: {} });
      const contactIds = [...new Set(deals.map((d) => d.contactId))];
      const had = new Set(
        (await this.prisma.contactTag.findMany({ where: { tagId: tag.id, contactId: { in: contactIds } }, select: { contactId: true } })).map((c) => c.contactId),
      );
      const fresh = contactIds.filter((c) => !had.has(c));
      if (fresh.length) {
        await this.prisma.contactTag.createMany({ data: fresh.map((contactId) => ({ contactId, tagId: tag.id })), skipDuplicates: true });
        for (const contactId of fresh) this.events.emit("contact.tagged", { orgId, contactId, tag: name });
      }
      updated = fresh.length;
    } else if (input.action === "discard") {
      const r = await this.prisma.deal.updateMany({
        where: { id: { in: deals.map((d) => d.id) }, discardedAt: null },
        data: { discardedAt: new Date(), discardReason: "manual" },
      });
      updated = r.count;
    }
    this.changed();
    return { updated, skipped: input.ids.length - updated };
  }

  private ownerChanged(dealId: string, contactId: string, ownerId: string | null): void {
    this.events.emit("deal.owner_changed", { orgId: this.tenant.orgId(), dealId, contactId, ownerId });
  }

  private enteredStage(dealId: string, contactId: string, stageId: string): void {
    this.events.emit("deal.stage_changed", { orgId: this.tenant.orgId(), dealId, contactId, stageId });
  }

  // ── Automatizaciones de etapa ───────────────────────────────
  async createStageAutomation(stageId: string, input: CreateStageAutomationInput): Promise<StageAutomationDto> {
    const stage = await this.prisma.pipelineStage.findUnique({ where: { id: stageId }, select: { id: true } });
    if (!stage) throw new NotFoundException("Etapa no encontrada");
    await this.assertFlow(input.flowId);
    const last = await this.prisma.stageAutomation.findFirst({ where: { stageId }, orderBy: { order: "desc" }, select: { order: true } });
    const a = await this.prisma.stageAutomation.create({
      data: {
        orgId: this.tenant.orgId(),
        stageId,
        trigger: input.trigger,
        flowId: input.flowId,
        delayMinutes: input.trigger === "no_reply" ? (input.delayMinutes ?? 1440) : input.trigger === "enters_stage" ? (input.delayMinutes ?? null) : null,
        conditions: (input.conditions ?? NO_CONDITIONS) as unknown as Prisma.InputJsonValue,
        token: input.trigger === "webhook" ? newToken() : null,
        enabled: input.enabled,
        order: (last?.order ?? -1) + 1,
      },
      include: STAGE_INCLUDE.automations.include,
    });
    this.changed();
    return this.toAutomationDto(a);
  }

  async updateStageAutomation(id: string, input: UpdateStageAutomationInput): Promise<StageAutomationDto> {
    const current = await this.prisma.stageAutomation.findUnique({ where: { id } });
    if (!current) throw new NotFoundException("Automatización no encontrada");
    if (input.flowId !== undefined) await this.assertFlow(input.flowId);
    const trigger = input.trigger ?? current.trigger;
    const a = await this.prisma.stageAutomation.update({
      where: { id },
      data: {
        ...(input.trigger !== undefined ? { trigger: input.trigger } : {}),
        ...(input.flowId !== undefined ? { flowId: input.flowId } : {}),
        ...(input.delayMinutes !== undefined ? { delayMinutes: input.delayMinutes } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.conditions !== undefined ? { conditions: input.conditions as unknown as Prisma.InputJsonValue } : {}),
        // La espera solo tiene sentido en «sin respuesta» y «entra a la etapa».
        ...(input.trigger !== undefined && input.trigger !== "no_reply" && input.trigger !== "enters_stage" ? { delayMinutes: null } : {}),
        ...(input.trigger === "enters_stage" && current.trigger === "no_reply" && input.delayMinutes === undefined ? { delayMinutes: null } : {}),
        // «Sin respuesta» necesita un plazo; «webhook» necesita su token (que se conserva si ya lo tenía).
        ...(trigger === "no_reply" && !(input.delayMinutes ?? current.delayMinutes) ? { delayMinutes: 1440 } : {}),
        ...(trigger === "webhook" && !current.token ? { token: newToken() } : {}),
      },
      include: STAGE_INCLUDE.automations.include,
    });
    this.changed();
    return this.toAutomationDto(a);
  }

  async deleteStageAutomation(id: string): Promise<{ ok: true }> {
    await this.prisma.stageAutomation.delete({ where: { id } }).catch(() => {
      throw new NotFoundException("Automatización no encontrada");
    });
    this.changed();
    return { ok: true };
  }

  private async assertFlow(flowId: string): Promise<void> {
    const flow = await this.prisma.flow.findUnique({ where: { id: flowId }, select: { id: true } });
    if (!flow) throw new BadRequestException("Ese flujo no existe");
  }

  /** El vendedor de la fuente con menos oportunidades abiertas en el embudo. */
  private async pickOwner(sourceId: string | null, pipelineId: string): Promise<string | null> {
    if (!sourceId) return null;
    const sellers = await this.prisma.userSource.findMany({
      where: { sourceId, user: { isActive: true } },
      select: { userId: true },
    });
    if (!sellers.length) return null;
    const ids = sellers.map((s) => s.userId);
    const counts = await this.prisma.deal.groupBy({
      by: ["ownerId"],
      where: { ownerId: { in: ids }, discardedAt: null, stage: { pipelineId } },
      _count: { _all: true },
    });
    return pickLeastLoaded(
      ids,
      new Map(counts.map((c) => [c.ownerId as string, c._count._all])),
    );
  }

  /**
   * Descarte automático: las oportunidades que siguen en la etapa de entrada
   * y cuyo contacto no ha escrito en `inboundDiscardDays` días. Corre para
   * todas las empresas, así que abre el contexto de cada una.
   */
  async sweep(): Promise<void> {
    let pipelines: {
      id: string;
      orgId: string;
      inboundStageId: string | null;
      inboundDiscardDays: number;
      stages: { id: string }[];
    }[];
    try {
      pipelines = await runUnscoped("barrido de entrantes", () =>
        this.prisma.pipeline.findMany({
          where: { inboundEnabled: true, inboundDiscardDays: { gt: 0 } },
          select: {
            id: true,
            orgId: true,
            inboundStageId: true,
            inboundDiscardDays: true,
            stages: { orderBy: { order: "asc" }, take: 1, select: { id: true } },
          },
        }),
      );
    } catch (e) {
      this.logger.warn(`Barrido de entrantes: no se pudieron leer los embudos (${(e as Error).message})`);
      return;
    }

    for (const p of pipelines) {
      const entryId = p.inboundStageId ?? p.stages[0]?.id;
      if (!entryId) continue;
      const cutoff = new Date(Date.now() - p.inboundDiscardDays * 86_400_000);
      try {
        const r = await runInOrg(p.orgId, () => runAsActor("system:auto-discard", () =>
          this.prisma.deal.updateMany({
            where: {
              stageId: entryId,
              discardedAt: null,
              createdAt: { lt: cutoff },
              OR: [
                { contact: { lastMessageAt: null } },
                { contact: { lastMessageAt: { lt: cutoff } } },
              ],
            },
            data: { discardedAt: new Date(), discardReason: "auto" },
          }),
        ));
        if (r.count) {
          this.logger.log(`Descartadas ${r.count} entrantes sin respuesta (embudo ${p.id})`);
          this.events.emit("pipeline.changed", { orgId: p.orgId, dealId: "" });
        }
      } catch (e) {
        this.logger.warn(`Barrido de entrantes en ${p.orgId}: ${(e as Error).message}`);
      }
    }
  }

  // ── Etapas (columnas) ───────────────────────────────────────
  async createStage(input: CreateStageInput): Promise<StageDto> {
    const pipelineId = input.pipelineId ?? (await this.defaultPipeline()).id;
    const pipeline = await this.prisma.pipeline.findUnique({ where: { id: pipelineId } });
    if (!pipeline) throw new NotFoundException("Embudo no encontrado");
    const last = await this.prisma.pipelineStage.findFirst({
      where: { pipelineId },
      orderBy: { order: "desc" },
    });
    const s = await this.prisma.pipelineStage.create({
      data: {
        orgId: this.tenant.orgId(),
        pipelineId,
        name: input.name,
        isWon: input.isWon,
        isLost: input.isLost,
        isQualified: input.isQualified,
        conversionEvents: input.conversionEvents ?? [],
        order: (last?.order ?? -1) + 1,
      },
      include: STAGE_INCLUDE,
    });
    this.changed();
    return this.toStageDto(s);
  }

  async updateStage(id: string, input: UpdateStageInput): Promise<StageDto> {
    // Si cambia el rol (y no se mandan los eventos a mano), el evento del rol viaja con él.
    const rolesTouched = input.isWon !== undefined || input.isLost !== undefined || input.isQualified !== undefined;
    const before =
      rolesTouched && input.conversionEvents === undefined
        ? await this.prisma.pipelineStage.findUnique({ where: { id }, select: { isWon: true, isQualified: true } })
        : null;
    let s = await this.prisma.pipelineStage
      .update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.isWon !== undefined ? { isWon: input.isWon } : {}),
          ...(input.isLost !== undefined ? { isLost: input.isLost } : {}),
          ...(input.isQualified !== undefined ? { isQualified: input.isQualified } : {}),
          ...(input.conversionEvents !== undefined ? { conversionEvents: input.conversionEvents } : {}),
          // Un rol por etapa: marcar uno desmarca los otros.
          ...(input.isWon ? { isLost: false, isQualified: false } : {}),
          ...(input.isLost ? { isWon: false, isQualified: false } : {}),
          ...(input.isQualified ? { isWon: false, isLost: false } : {}),
        },
        include: STAGE_INCLUDE,
      })
      .catch(() => {
        throw new NotFoundException("Etapa no encontrada");
      });
    if (before && (before.isWon !== s.isWon || before.isQualified !== s.isQualified)) {
      const siblings = await this.prisma.pipelineStage.findMany({
        where: { pipelineId: s.pipelineId },
        select: { id: true, order: true, isWon: true, isQualified: true, conversionEvents: true },
      });
      const moves = conversionsAfterRoleChange(
        siblings.map((x) => ({ ...x, conversionEvents: parseStageConversionEvents(x.conversionEvents) })),
        id,
        before,
      );
      if (moves.length) {
        await this.prisma.$transaction(async (tx) => {
          for (const m of moves) await tx.pipelineStage.update({ where: { id: m.id }, data: { conversionEvents: m.conversionEvents } });
        });
        s = await this.prisma.pipelineStage.findUniqueOrThrow({ where: { id }, include: STAGE_INCLUDE });
      }
    }
    this.changed();
    return this.toStageDto(s);
  }

  async deleteStage(id: string): Promise<{ ok: true }> {
    const count = await this.prisma.deal.count({ where: { stageId: id } });
    if (count > 0) {
      throw new BadRequestException(
        "La etapa tiene deals. Muévelos a otra etapa antes de borrarla.",
      );
    }
    const stage = await this.prisma.pipelineStage.findUnique({ where: { id } });
    if (!stage) throw new NotFoundException("Etapa no encontrada");
    await this.prisma.$transaction([
      // Si era la etapa de entrada, el embudo vuelve a usar la primera.
      this.prisma.pipeline.updateMany({
        where: { id: stage.pipelineId, inboundStageId: id },
        data: { inboundStageId: null },
      }),
      this.prisma.pipelineStage.delete({ where: { id } }),
    ]);
    this.changed();
    return { ok: true };
  }

  // Reordena dentro de un embudo: órdenes negativos temporales para no chocar
  // con el índice único.
  async reorderStages(input: ReorderStagesInput): Promise<{ ok: true }> {
    const stages = await this.prisma.pipelineStage.findMany({
      where: { id: { in: input.ids } },
      select: { pipelineId: true },
    });
    if (stages.length !== input.ids.length || new Set(stages.map((s) => s.pipelineId)).size !== 1) {
      throw new BadRequestException("Las etapas a reordenar deben ser del mismo embudo");
    }
    await this.prisma.$transaction([
      ...input.ids.map((id, i) =>
        this.prisma.pipelineStage.update({ where: { id }, data: { order: -(i + 1) } }),
      ),
      ...input.ids.map((id, i) =>
        this.prisma.pipelineStage.update({ where: { id }, data: { order: i } }),
      ),
    ]);
    this.changed();
    return { ok: true };
  }

  // ── Internos ────────────────────────────────────────────────
  private changed(dealId = ""): void {
    this.events.emit("pipeline.changed", { orgId: this.tenant.orgId(), dealId });
  }

  private async openCount(pipelineId: string): Promise<number> {
    return this.prisma.deal.count({ where: { stage: { pipelineId }, discardedAt: null } });
  }

  private toPipelineDto(
    p: {
      id: string;
      name: string;
      order: number;
      isDefault: boolean;
      inboundEnabled: boolean;
      inboundStageId: string | null;
      inboundDiscardDays: number;
      channels: { id: string }[];
      botId?: string | null;
      bot?: { id: string; name: string } | null;
      _count: { stages: number };
    },
    openDeals: number,
  ): PipelineSummaryDto {
    return {
      id: p.id,
      name: p.name,
      order: p.order,
      isDefault: p.isDefault,
      inboundEnabled: p.inboundEnabled,
      inboundStageId: p.inboundStageId,
      inboundDiscardDays: p.inboundDiscardDays,
      channelIds: p.channels.map((c) => c.id),
      botId: p.bot?.id ?? p.botId ?? null,
      botName: p.bot?.name ?? null,
      stageCount: p._count.stages,
      openDeals,
    };
  }

  private toStageDto(s: {
    id: string;
    pipelineId: string;
    name: string;
    order: number;
    isWon: boolean;
    isLost: boolean;
    isQualified?: boolean;
    conversionEvents?: unknown;
    automations?: AutomationRow[];
  }): StageDto {
    return {
      id: s.id,
      pipelineId: s.pipelineId,
      name: s.name,
      order: s.order,
      isWon: s.isWon,
      isLost: s.isLost,
      isQualified: s.isQualified ?? false,
      automations: (s.automations ?? []).map((a) => this.toAutomationDto(a)),
      conversionEvents: parseStageConversionEvents(s.conversionEvents),
    };
  }

  private toAutomationDto(a: AutomationRow): StageAutomationDto {
    const base = publicApiBase();
    return {
      id: a.id,
      stageId: a.stageId,
      trigger: a.trigger as StageAutomationDto["trigger"],
      flowId: a.flowId,
      flowName: a.flow.name,
      flowActive: a.flow.isActive,
      delayMinutes: a.delayMinutes,
      conditions: conditionsOf(a.conditions),
      webhookUrl: a.trigger === "webhook" && a.token && base ? `${base}/api/v1/hooks/stage/${a.token}` : null,
      enabled: a.enabled,
      order: a.order,
    };
  }

  private toDealDto(d: {
    id: string;
    title: string;
    value: unknown;
    currency: string;
    stageId: string;
    discardedAt: Date | null;
    discardReason: string | null;
    stageEnteredAt?: Date;
    lostReason?: string | null;
    fields?: unknown;
    origin?: unknown;
    createdAt: Date;
    stage: { pipelineId: string };
    contact: {
      id: string;
      name: string | null;
      phone: string;
      metadata?: unknown;
      source?: { id: string; name: string; color: string | null } | null;
      tags?: { tag: { name: string; color: string | null } }[];
      conversations?: {
        id: string;
        awaitingReply: boolean;
        lastMessageAt: Date | null;
        lastInboundAt?: Date | null;
        unreadCount: number;
      }[];
    };
    owner?: { id: string; name: string | null } | null;
  }): DealDto {
    const convo = d.contact.conversations?.[0] ?? null;
    return {
      id: d.id,
      title: d.title,
      value: d.value === null ? null : Number(d.value),
      currency: d.currency,
      stageId: d.stageId,
      pipelineId: d.stage.pipelineId,
      contact: {
        id: d.contact.id,
        name: d.contact.name,
        phone: d.contact.phone,
        fields: this.fieldsFrom(d.contact.metadata),
      },
      source: d.contact.source
        ? { id: d.contact.source.id, name: d.contact.source.name, color: d.contact.source.color }
        : null,
      owner: d.owner ? { id: d.owner.id, name: d.owner.name } : null,
      tags: (d.contact.tags ?? []).map((ct) => ({ name: ct.tag.name, color: ct.tag.color })),
      conversation: convo
        ? {
            id: convo.id,
            awaitingReply: convo.awaitingReply,
            lastMessageAt: convo.lastMessageAt ? convo.lastMessageAt.toISOString() : null,
            lastInboundAt: convo.lastInboundAt ? convo.lastInboundAt.toISOString() : null,
            unreadCount: convo.unreadCount,
          }
        : null,
      discardedAt: d.discardedAt ? d.discardedAt.toISOString() : null,
      discardReason: d.discardReason,
      stageEnteredAt: (d.stageEnteredAt ?? d.createdAt).toISOString(),
      lostReason: d.lostReason ?? null,
      fields: leadFieldsOf(d.fields),
      origin: parseLeadOrigin(d.origin),
      createdAt: d.createdAt.toISOString(),
    };
  }

  private fieldsFrom(metadata: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (metadata && typeof metadata === "object") {
      for (const [k, v] of Object.entries(metadata as Record<string, unknown>)) {
        if (v != null) out[k] = String(v);
      }
    }
    return out;
  }
}

/** Filtros guardados; lo irreconocible cuenta como «sin filtros». */
function conditionsOf(raw: unknown): StageAutomationConditions {
  const r = stageAutomationConditionsSchema.safeParse(raw ?? NO_CONDITIONS);
  return r.success ? r.data : NO_CONDITIONS;
}
