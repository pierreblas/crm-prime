import { flowTriggerConfigSchema, flowTriggerSchema, maskPhone, type FlowAdRef, type FlowRunDto, type FlowRunStatus, type FlowStats, type FlowTrigger, type FlowTriggerConfig } from "@crm/shared";
import { Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type {
  CreateFlowInput,
  FlowChannelRef,
  FlowDto,
  FlowEdge,
  FlowNode,
  FlowSummary,
  UpdateFlowInput,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";

@Injectable()
export class FlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
  ) {}

  async list(): Promise<{
    flows: FlowSummary[];
    channels: FlowChannelRef[];
    bots: { id: string; name: string }[];
    agents: { id: string; name: string | null; email: string }[];
  }> {
    const [rows, channels, bots, agents, grouped] = await Promise.all([
      this.prisma.flow.findMany({
        orderBy: { updatedAt: "desc" },
        include: { channel: true },
      }),
      this.prisma.whatsappConnection.findMany({
        where: { isActive: true },
        orderBy: { connectedAt: "desc" },
      }),
      this.prisma.agentConfig.findMany({
        where: { isActive: true },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
      this.prisma.user.findMany({
        where: { isActive: true },
        select: { id: true, name: true, email: true },
        orderBy: { name: "asc" },
      }),
      // Cómo terminaron los arranques de cada flujo en los últimos 7 días.
      this.prisma.flowRun.groupBy({
        by: ["flowId", "status"],
        where: { startedAt: { gte: new Date(Date.now() - 7 * 86_400_000) } },
        _count: { _all: true },
      }),
    ]);
    const stats = new Map<string, FlowStats>();
    for (const g of grouped) {
      const s = stats.get(g.flowId) ?? emptyStats();
      const n = g._count._all;
      s.started += n;
      if (g.status === "completed") s.completed += n;
      else if (g.status === "silent") s.silent += n;
      else if (g.status === "handed_off") s.handedOff += n;
      else if (g.status === "stopped") s.stopped += n;
      else s.waiting += n;
      stats.set(g.flowId, s);
    }
    return {
      flows: rows.map((f) => ({
        id: f.id,
        name: f.name,
        isActive: f.isActive,
        triggerTypes: parseTriggers(f.triggers).map((t) => t.type),
        channel: f.channel
          ? {
              id: f.channel.id,
              label: f.channel.label,
              displayPhoneNumber: f.channel.displayPhoneNumber,
            }
          : null,
        nodeCount: Array.isArray(f.nodes) ? (f.nodes as unknown[]).length : 0,
        updatedAt: f.updatedAt.toISOString(),
        stats: stats.get(f.id) ?? emptyStats(),
      })),
      channels: channels.map((c) => ({
        id: c.id,
        label: c.label,
        displayPhoneNumber: c.displayPhoneNumber,
      })),
      bots,
      agents,
    };
  }

  /**
   * Los anuncios de Meta que trajeron chats en los últimos 6 meses, del más
   * reciente al más antiguo: para elegir uno en la condición «El anuncio por
   * el que llegó» sin copiar ids.
   */
  async ads(): Promise<FlowAdRef[]> {
    const rows = await this.prisma.conversation.findMany({
      where: { referral: { not: Prisma.AnyNull }, createdAt: { gte: new Date(Date.now() - 183 * 86_400_000) } },
      orderBy: { createdAt: "desc" },
      take: 5000,
      select: { referral: true, createdAt: true },
    });
    const byId = new Map<string, FlowAdRef>();
    for (const row of rows) {
      const r = (row.referral ?? {}) as { sourceId?: string | null; headline?: string | null; body?: string | null };
      if (!r.sourceId) continue;
      const seen = byId.get(r.sourceId);
      if (seen) {
        seen.chats += 1;
        continue;
      }
      const headline = r.headline?.trim() || (r.body?.trim() ? r.body.trim().slice(0, 60) : `Anuncio ${r.sourceId}`);
      byId.set(r.sourceId, { id: r.sourceId, headline, chats: 1, lastAt: row.createdAt.toISOString() });
    }
    return [...byId.values()];
  }

  /** Los últimos arranques del flujo: quién entró, cómo terminó y dónde se quedó. */
  async runs(flowId: string, limit = 50): Promise<FlowRunDto[]> {
    const flow = await this.prisma.flow.findUnique({ where: { id: flowId }, select: { id: true } });
    if (!flow) throw new NotFoundException("Flujo no encontrado");
    const rows = await this.prisma.flowRun.findMany({
      where: { flowId },
      orderBy: { startedAt: "desc" },
      take: limit,
      include: { conversation: { select: { contact: { select: { name: true, phone: true } } } } },
    });
    return rows.map((r) => ({
      id: r.id,
      status: r.status as FlowRunStatus,
      origin: r.origin === "event" ? "event" : "customer",
      lastNodeId: r.lastNodeId,
      note: r.note,
      startedAt: r.startedAt.toISOString(),
      endedAt: r.endedAt ? r.endedAt.toISOString() : null,
      conversationId: r.conversationId,
      // El nombre, o el teléfono tapado: el registro lo ve quien edita flujos, no solo quien atiende el chat.
      contactName: r.conversation.contact.name?.trim() || maskPhone(r.conversation.contact.phone),
    }));
  }

  async getById(id: string): Promise<FlowDto> {
    const f = await this.prisma.flow.findUnique({
      where: { id },
      include: { channel: true },
    });
    if (!f) throw new NotFoundException("Flujo no encontrado");
    return this.toDto(f);
  }

  async create(input: CreateFlowInput): Promise<FlowDto> {
    const f = await this.prisma.flow.create({
      data: {
        orgId: this.tenant.orgId(),
        name: input.name,
        isActive: input.isActive,
        channelId: input.channelId,
        ...triggerColumns(input.triggers),
        nodes: input.nodes as unknown as Prisma.InputJsonValue,
        edges: input.edges as unknown as Prisma.InputJsonValue,
      },
      include: { channel: true },
    });
    return this.toDto(f);
  }

  async update(id: string, input: UpdateFlowInput): Promise<FlowDto> {
    const existing = await this.prisma.flow.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Flujo no encontrado");
    const f = await this.prisma.flow.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.channelId !== undefined ? { channelId: input.channelId } : {}),
        ...(input.triggers !== undefined ? triggerColumns(input.triggers) : {}),
        ...(input.nodes !== undefined
          ? { nodes: input.nodes as unknown as Prisma.InputJsonValue }
          : {}),
        ...(input.edges !== undefined
          ? { edges: input.edges as unknown as Prisma.InputJsonValue }
          : {}),
      },
      include: { channel: true },
    });
    return this.toDto(f);
  }

  async remove(id: string): Promise<{ ok: true }> {
    const f = await this.prisma.flow.findUnique({ where: { id } });
    if (!f) throw new NotFoundException("Flujo no encontrado");
    await this.prisma.flow.delete({ where: { id } });
    return { ok: true };
  }

  private toDto(f: {
    id: string;
    name: string;
    isActive: boolean;
    channelId: string | null;
    triggers: unknown;
    nodes: unknown;
    edges: unknown;
    createdAt: Date;
    updatedAt: Date;
    channel?: {
      id: string;
      label: string | null;
      displayPhoneNumber: string | null;
    } | null;
  }): FlowDto {
    return {
      id: f.id,
      name: f.name,
      isActive: f.isActive,
      channelId: f.channelId,
      channel: f.channel
        ? {
            id: f.channel.id,
            label: f.channel.label,
            displayPhoneNumber: f.channel.displayPhoneNumber,
          }
        : null,
      triggers: parseTriggers(f.triggers),
      nodes: (f.nodes as FlowNode[] | null) ?? [],
      edges: (f.edges as FlowEdge[] | null) ?? [],
      createdAt: f.createdAt.toISOString(),
      updatedAt: f.updatedAt.toISOString(),
    };
  }
}

/**
 * La lista de disparadores y, en las columnas antiguas, el primero (o
 * «manual» si no hay ninguno): así una versión anterior de la API seguiría
 * entendiendo el flujo.
 */
function triggerColumns(triggers: FlowTrigger[]) {
  const first = triggers[0];
  return {
    triggers: triggers as unknown as Prisma.InputJsonValue,
    triggerType: first?.type ?? "manual",
    triggerKeywords: first?.keywords ?? [],
    triggerConfig: (first?.config ?? {}) as unknown as Prisma.InputJsonValue,
  };
}

/** Lo guardado puede venir de antes de que existieran filtros: siempre completo. */
export function parseTriggerConfig(raw: unknown): FlowTriggerConfig {
  const r = flowTriggerConfigSchema.safeParse(raw ?? {});
  return r.success ? r.data : flowTriggerConfigSchema.parse({});
}

/** Los disparadores guardados, completos; uno que no se entienda se descarta. */
export function parseTriggers(raw: unknown): FlowTrigger[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((t) => {
    const r = flowTriggerSchema.safeParse(t);
    return r.success ? [r.data] : [];
  });
}

function emptyStats(): FlowStats {
  return { started: 0, completed: 0, silent: 0, handedOff: 0, waiting: 0, stopped: 0 };
}
