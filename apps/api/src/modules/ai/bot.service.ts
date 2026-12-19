import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type {
  BotAttends,
  BotChannelRef,
  BotDto,
  BotTargets,
  BusinessHours,
  CreateBotInput,
  EscalationRules,
  FollowUps,
  KeywordTrigger,
  UpdateBotInput,
} from "@crm/shared";
import { DEFAULT_FOLLOW_UPS, followUpsSchema, normalizeKeywordTrigger } from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { AgentActionsService } from "./agent-actions.service";
import { availableTools } from "./tools.registry";
import { recordPromptVersion } from "./prompt-versions";

const PRINCIPAL_STAYS =
  "Este es el agente principal: contesta en todo lo que no tiene un agente propio. Para cambiarlo, elige «Agente principal» en otro agente.";

/**
 * Lo que un agente tiene asignado, de lo que está en uso: números activos,
 * páginas activas con ese canal encendido, cuentas de TikTok activas y embudos.
 */
const ATTENDS_INCLUDE = {
  channels: { where: { isActive: true }, select: { id: true } },
  messengerPages: { where: { isActive: true, messengerEnabled: true }, select: { id: true } },
  instagramPages: { where: { isActive: true, instagramEnabled: true }, select: { id: true } },
  tiktokAccounts: { where: { isActive: true }, select: { id: true } },
  pipelines: { select: { id: true } },
} satisfies Prisma.AgentConfigInclude;

const BOT_REF = { select: { id: true, name: true } } as const;
const GONE = "Uno de los sitios elegidos ya no existe o está desconectado. Recarga la página y vuelve a intentarlo.";

@Injectable()
export class BotService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly actions: AgentActionsService,
  ) {}

  // ── Lectura ──────────────────────────────────────────────────
  async list(): Promise<{
    bots: BotDto[];
    availableTools: ReturnType<typeof availableTools>;
    channels: BotChannelRef[];
    targets: BotTargets;
  }> {
    // El contexto real (etiquetas, etapas, vendedores) decide qué acciones
    // se pueden ofrecer y cuáles hay que marcar como no disponibles.
    const [rows, channels, targets, toolContext] = await Promise.all([
      this.prisma.agentConfig.findMany({
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
        include: ATTENDS_INCLUDE,
      }),
      this.prisma.whatsappConnection.findMany({
        where: { isActive: true },
        orderBy: { connectedAt: "desc" },
      }),
      this.targets(),
      this.actions.loadContext(),
    ]);
    // Un solo groupBy para todos los bots, en vez de una consulta por bot.
    const since = new Date();
    since.setDate(1);
    since.setHours(0, 0, 0, 0);
    const usage = await this.prisma.aiRun.groupBy({
      by: ["agentConfigId"],
      where: { createdAt: { gte: since }, agentConfigId: { not: null } },
      _sum: { inputTokens: true, outputTokens: true },
    });
    const spent = new Map(
      usage.map((u) => [
        u.agentConfigId,
        (u._sum.inputTokens ?? 0) + (u._sum.outputTokens ?? 0),
      ]),
    );

    return {
      bots: rows.map((r) => this.toDto(r, spent.get(r.id) ?? 0)),
      availableTools: availableTools(toolContext),
      channels: channels.map((c) => ({
        id: c.id,
        label: c.label,
        displayPhoneNumber: c.displayPhoneNumber,
      })),
      targets,
    };
  }

  /**
   * Todos los sitios donde se puede poner un agente, con el que tienen hoy.
   * Solo lo que está en uso: un número desconectado o una página con el canal
   * apagado no se ofrecen (y conservan el agente que tuvieran).
   */
  async targets(): Promise<BotTargets> {
    const [numbers, pages, tiktok, pipelines] = await Promise.all([
      this.prisma.whatsappConnection.findMany({
        where: { isActive: true },
        orderBy: { connectedAt: "desc" },
        select: { id: true, label: true, displayPhoneNumber: true, bot: BOT_REF },
      }),
      this.prisma.metaPage.findMany({
        where: { isActive: true, OR: [{ messengerEnabled: true }, { instagramEnabled: true }] },
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          messengerEnabled: true,
          instagramEnabled: true,
          instagramUsername: true,
          messengerBot: BOT_REF,
          instagramBot: BOT_REF,
        },
      }),
      this.prisma.tikTokAccount.findMany({
        where: { isActive: true },
        orderBy: { connectedAt: "desc" },
        select: { id: true, username: true, displayName: true, bot: BOT_REF },
      }),
      this.prisma.pipeline.findMany({ orderBy: { order: "asc" }, select: { id: true, name: true, bot: BOT_REF } }),
    ]);
    return {
      whatsapp: numbers.map((n) => ({
        id: n.id,
        // Alias y número: con dos números, el alias solo no dice cuál es.
        name: n.label && n.displayPhoneNumber ? `${n.label} · ${n.displayPhoneNumber}` : (n.label ?? n.displayPhoneNumber ?? "Número de WhatsApp"),
        bot: n.bot ?? null,
      })),
      messenger: pages.filter((p) => p.messengerEnabled).map((p) => ({ id: p.id, name: p.name, bot: p.messengerBot ?? null })),
      instagram: pages
        .filter((p) => p.instagramEnabled)
        .map((p) => ({ id: p.id, name: p.instagramUsername ? `@${p.instagramUsername}` : p.name, bot: p.instagramBot ?? null })),
      tiktok: tiktok.map((t) => ({ id: t.id, name: t.username ? `@${t.username}` : (t.displayName ?? "Cuenta de TikTok"), bot: t.bot ?? null })),
      pipelines: pipelines.map((p) => ({ id: p.id, name: p.name, bot: p.bot ?? null })),
    };
  }

  async getById(id: string): Promise<BotDto> {
    const bot = await this.prisma.agentConfig.findUnique({
      where: { id },
      include: ATTENDS_INCLUDE,
    });
    if (!bot) throw new NotFoundException("Bot no encontrado");
    return this.toDto(bot);
  }

  /**
   * Bot que atiende un número de WhatsApp: el que tenga asignado (activo) o,
   * si no, el principal. Devuelve la fila cruda para uso interno (agente y
   * automatización). null si no hay ninguno activo.
   */
  /**
   * Quién atiende una conversación: el agente del embudo donde está su
   * oportunidad abierta; si no tiene, el del número; si no, el predeterminado.
   */
  async resolveForConversation(convo: { channelId: string | null; contactId: string; channelKind?: string; metaPageId?: string | null; tiktokAccountId?: string | null }) {
    const deal = await this.prisma.deal.findFirst({
      where: { contactId: convo.contactId, discardedAt: null },
      orderBy: { updatedAt: "desc" },
      select: { stage: { select: { pipeline: { select: { bot: true } } } } },
    });
    const own = deal?.stage.pipeline.bot;
    if (own?.isActive) return own;
    // TikTok: el agente elegido para la cuenta.
    if (convo.tiktokAccountId && convo.channelKind === "tiktok") {
      const acc = await this.prisma.tikTokAccount.findUnique({ where: { id: convo.tiktokAccountId }, select: { bot: true } });
      if (acc?.bot?.isActive) return acc.bot;
      return this.prisma.agentConfig.findFirst({ where: { isDefault: true, isActive: true } });
    }
    // Messenger / Instagram: el agente elegido para ese canal de la página.
    if (convo.metaPageId && convo.channelKind && convo.channelKind !== "whatsapp") {
      const page = await this.prisma.metaPage.findUnique({
        where: { id: convo.metaPageId },
        select: { messengerBot: true, instagramBot: true },
      });
      const bot = convo.channelKind === "instagram" ? page?.instagramBot : page?.messengerBot;
      if (bot?.isActive) return bot;
      return this.prisma.agentConfig.findFirst({ where: { isDefault: true, isActive: true } });
    }
    return this.resolveForChannel(convo.channelId);
  }

  async resolveForChannel(channelId: string | null) {
    if (channelId) {
      const channel = await this.prisma.whatsappConnection.findUnique({
        where: { id: channelId },
        select: { bot: true },
      });
      if (channel?.bot?.isActive) return channel.bot;
    }
    return this.prisma.agentConfig.findFirst({
      where: { isDefault: true, isActive: true },
    });
  }

  // ── Escritura ────────────────────────────────────────────────
  async create(input: CreateBotInput): Promise<BotDto> {
    // Antes de crear nada: que lo elegido en «Dónde contesta» exista.
    const attends = await this.checkedAttends(input.attends);
    const create = (isDefault: boolean) => this.prisma.agentConfig.create({
      data: {
        isDefault,
        orgId: this.tenant.orgId(),
        name: input.name,
        model: input.model,
        effort: input.effort,
        systemPrompt: input.systemPrompt,
        enabledTools: input.enabledTools,
        maxIterations: input.maxIterations,
        escalationRules: input.escalationRules as unknown as Prisma.InputJsonObject,
        monthlyTokenBudget: input.monthlyTokenBudget,
        isActive: input.isActive,
        autopilotByDefault: input.autopilotByDefault,
        replyDelaySec: input.replyDelaySec,
        splitReplies: input.splitReplies,
        welcomeEnabled: input.welcomeEnabled,
        welcomeMessage: input.welcomeMessage,
        businessHoursEnabled: input.businessHoursEnabled,
        businessHours: (input.businessHours ?? undefined) as Prisma.InputJsonValue,
        keywordTriggers: input.keywordTriggers as unknown as Prisma.InputJsonValue,
        followUps: input.followUps as unknown as Prisma.InputJsonValue,
      },
    });
    // «Agente principal»: entra como principal y releva al anterior.
    const bot = input.isDefault
      ? (await this.prisma.$transaction([this.dropPrincipal(null), create(true)]))[1]
      : await create(false);
    const ops = this.attendsOps(bot.id, attends);
    if (ops.length) await this.prisma.$transaction(ops);
    return this.getById(bot.id);
  }

  async update(id: string, input: UpdateBotInput): Promise<BotDto> {
    const existing = await this.prisma.agentConfig.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Bot no encontrado");
    // Sin principal, los números sin agente propio no los contestaría nadie.
    if (input.isDefault === false && existing.isDefault) {
      throw new BadRequestException(PRINCIPAL_STAYS);
    }
    const promote = input.isDefault === true && !existing.isDefault;
    const attends = await this.checkedAttends(input.attends);
    // Las instrucciones que se dejan atrás quedan guardadas: «Mejorar agente» las puede restaurar.
    if (input.systemPrompt !== undefined && input.systemPrompt !== existing.systemPrompt) {
      await recordPromptVersion(this.prisma, { orgId: existing.orgId, agentConfigId: id, systemPrompt: existing.systemPrompt, source: "manual" });
    }

    const update = () => this.prisma.agentConfig.update({
      where: { id },
      data: {
        ...(promote ? { isDefault: true } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.effort !== undefined ? { effort: input.effort } : {}),
        ...(input.systemPrompt !== undefined
          ? { systemPrompt: input.systemPrompt }
          : {}),
        ...(input.enabledTools !== undefined
          ? { enabledTools: input.enabledTools }
          : {}),
        ...(input.maxIterations !== undefined
          ? { maxIterations: input.maxIterations }
          : {}),
        ...(input.escalationRules !== undefined
          ? {
              escalationRules:
                input.escalationRules as unknown as Prisma.InputJsonObject,
            }
          : {}),
        ...(input.monthlyTokenBudget !== undefined
          ? { monthlyTokenBudget: input.monthlyTokenBudget }
          : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.autopilotByDefault !== undefined
          ? { autopilotByDefault: input.autopilotByDefault }
          : {}),
        ...(input.replyDelaySec !== undefined ? { replyDelaySec: input.replyDelaySec } : {}),
        ...(input.splitReplies !== undefined ? { splitReplies: input.splitReplies } : {}),
        ...(input.welcomeEnabled !== undefined
          ? { welcomeEnabled: input.welcomeEnabled }
          : {}),
        ...(input.welcomeMessage !== undefined
          ? { welcomeMessage: input.welcomeMessage }
          : {}),
        ...(input.businessHoursEnabled !== undefined
          ? { businessHoursEnabled: input.businessHoursEnabled }
          : {}),
        ...(input.businessHours !== undefined
          ? {
              businessHours: (input.businessHours ??
                undefined) as Prisma.InputJsonValue,
            }
          : {}),
        ...(input.keywordTriggers !== undefined
          ? {
              keywordTriggers:
                input.keywordTriggers as unknown as Prisma.InputJsonValue,
            }
          : {}),
        ...(input.followUps !== undefined
          ? { followUps: input.followUps as unknown as Prisma.InputJsonValue }
          : {}),
      },
    });
    // Todo junto: primero se le quita el puesto al principal anterior (la base
    // admite uno por empresa), luego el agente y, por último, dónde contesta.
    await this.prisma.$transaction([...(promote ? [this.dropPrincipal(id)] : []), update(), ...this.attendsOps(id, attends)]);
    return this.getById(id);
  }

  async remove(id: string): Promise<{ ok: true }> {
    const bot = await this.prisma.agentConfig.findUnique({ where: { id } });
    if (!bot) throw new NotFoundException("Bot no encontrado");
    if (bot.isDefault) {
      throw new BadRequestException(
        "No puedes eliminar el agente principal. Antes elige «Agente principal» en otro agente para que lo releve.",
      );
    }
    await this.prisma.agentConfig.delete({ where: { id } });
    return { ok: true };
  }

  /** El principal actual (salvo `keepId`) deja de serlo; conserva lo que tuviera asignado. */
  private dropPrincipal(keepId: string | null) {
    return this.prisma.agentConfig.updateMany({
      where: { isDefault: true, ...(keepId ? { id: { not: keepId } } : {}) },
      data: { isDefault: false },
    });
  }

  /**
   * «Dónde contesta», comprobado: sin repetidos y con cada sitio existente y
   * en uso (la empresa la acota la capa de datos). Lo que no llega, no se toca.
   */
  private async checkedAttends(input: Partial<BotAttends> | undefined): Promise<Partial<BotAttends>> {
    const out: Partial<BotAttends> = {};
    if (!input) return out;
    const check = async (ids: string[] | undefined, count: (ids: string[]) => Promise<number>) => {
      if (ids === undefined) return undefined;
      const unique = [...new Set(ids)];
      if (unique.length && (await count(unique)) !== unique.length) throw new BadRequestException(GONE);
      return unique;
    };
    const [whatsapp, messenger, instagram, tiktok, pipelines] = await Promise.all([
      check(input.whatsapp, (ids) => this.prisma.whatsappConnection.count({ where: { id: { in: ids }, isActive: true } })),
      check(input.messenger, (ids) => this.prisma.metaPage.count({ where: { id: { in: ids }, isActive: true, messengerEnabled: true } })),
      check(input.instagram, (ids) => this.prisma.metaPage.count({ where: { id: { in: ids }, isActive: true, instagramEnabled: true } })),
      check(input.tiktok, (ids) => this.prisma.tikTokAccount.count({ where: { id: { in: ids }, isActive: true } })),
      check(input.pipelines, (ids) => this.prisma.pipeline.count({ where: { id: { in: ids } } })),
    ]);
    if (whatsapp) out.whatsapp = whatsapp;
    if (messenger) out.messenger = messenger;
    if (instagram) out.instagram = instagram;
    if (tiktok) out.tiktok = tiktok;
    if (pipelines) out.pipelines = pipelines;
    return out;
  }

  /**
   * Deja al agente exactamente con lo elegido en cada tipo que llega: suelta
   * lo suyo que ya no viene y se queda con lo marcado (quitándoselo a quien lo
   * tuviera: un sitio tiene un solo agente). Solo toca lo que está en uso, así
   * un número desconectado conserva su agente para cuando vuelva.
   */
  private attendsOps(botId: string, a: Partial<BotAttends>): Prisma.PrismaPromise<unknown>[] {
    const ops: Prisma.PrismaPromise<unknown>[] = [];
    if (a.whatsapp) {
      ops.push(
        this.prisma.whatsappConnection.updateMany({ where: { botId, isActive: true, id: { notIn: a.whatsapp } }, data: { botId: null } }),
        this.prisma.whatsappConnection.updateMany({ where: { id: { in: a.whatsapp }, isActive: true }, data: { botId } }),
      );
    }
    if (a.messenger) {
      ops.push(
        this.prisma.metaPage.updateMany({
          where: { messengerBotId: botId, isActive: true, messengerEnabled: true, id: { notIn: a.messenger } },
          data: { messengerBotId: null },
        }),
        this.prisma.metaPage.updateMany({ where: { id: { in: a.messenger }, isActive: true, messengerEnabled: true }, data: { messengerBotId: botId } }),
      );
    }
    if (a.instagram) {
      ops.push(
        this.prisma.metaPage.updateMany({
          where: { instagramBotId: botId, isActive: true, instagramEnabled: true, id: { notIn: a.instagram } },
          data: { instagramBotId: null },
        }),
        this.prisma.metaPage.updateMany({ where: { id: { in: a.instagram }, isActive: true, instagramEnabled: true }, data: { instagramBotId: botId } }),
      );
    }
    if (a.tiktok) {
      ops.push(
        this.prisma.tikTokAccount.updateMany({ where: { botId, isActive: true, id: { notIn: a.tiktok } }, data: { botId: null } }),
        this.prisma.tikTokAccount.updateMany({ where: { id: { in: a.tiktok }, isActive: true }, data: { botId } }),
      );
    }
    if (a.pipelines) {
      ops.push(
        this.prisma.pipeline.updateMany({ where: { botId, id: { notIn: a.pipelines } }, data: { botId: null } }),
        this.prisma.pipeline.updateMany({ where: { id: { in: a.pipelines } }, data: { botId } }),
      );
    }
    return ops;
  }

  private toDto(c: {
    id: string;
    name: string;
    model: string;
    effort: string;
    systemPrompt: string;
    enabledTools: string[];
    maxIterations: number;
    escalationRules: unknown;
    monthlyTokenBudget: number;
    isDefault: boolean;
    isActive: boolean;
    autopilotByDefault: boolean;
    replyDelaySec: number;
    splitReplies?: boolean;
    welcomeEnabled: boolean;
    welcomeMessage: string | null;
    businessHoursEnabled: boolean;
    businessHours: unknown;
    keywordTriggers: unknown;
    followUps?: unknown;
    createdAt: Date;
    channels?: { id: string }[];
    messengerPages?: { id: string }[];
    instagramPages?: { id: string }[];
    tiktokAccounts?: { id: string }[];
    pipelines?: { id: string }[];
  },
    // Tokens gastados por este bot en el mes en curso.
    tokensThisMonth = 0,
  ): BotDto {
    return {
      id: c.id,
      name: c.name,
      model: c.model,
      effort: c.effort,
      systemPrompt: c.systemPrompt,
      enabledTools: c.enabledTools,
      maxIterations: c.maxIterations,
      escalationRules: (c.escalationRules as EscalationRules | null) ?? {},
      monthlyTokenBudget: c.monthlyTokenBudget,
      tokensThisMonth,
      isDefault: c.isDefault,
      isActive: c.isActive,
      attends: {
        whatsapp: (c.channels ?? []).map((x) => x.id),
        messenger: (c.messengerPages ?? []).map((x) => x.id),
        instagram: (c.instagramPages ?? []).map((x) => x.id),
        tiktok: (c.tiktokAccounts ?? []).map((x) => x.id),
        pipelines: (c.pipelines ?? []).map((x) => x.id),
      },
      autopilotByDefault: c.autopilotByDefault,
      replyDelaySec: c.replyDelaySec,
      splitReplies: c.splitReplies ?? false,
      welcomeEnabled: c.welcomeEnabled,
      welcomeMessage: c.welcomeMessage,
      businessHoursEnabled: c.businessHoursEnabled,
      businessHours: (c.businessHours as BusinessHours | null) ?? null,
      // Formatos anteriores de las versiones por palabra clave → condiciones.
      keywordTriggers: ((c.keywordTriggers as KeywordTrigger[] | null) ?? []).map(normalizeKeywordTrigger),
      followUps: toFollowUps(c.followUps),
      createdAt: c.createdAt.toISOString(),
    };
  }
}

/** Lo guardado como JSON; lo irreconocible vuelve apagado para no romper el editor. */
function toFollowUps(raw: unknown): FollowUps {
  // Sin la regla de las 24 h: lo guardado ya pasó por ella y, si cambia, el editor lo señala.
  const r = followUpsSchema.innerType().safeParse(raw ?? DEFAULT_FOLLOW_UPS);
  return r.success ? r.data : DEFAULT_FOLLOW_UPS;
}
