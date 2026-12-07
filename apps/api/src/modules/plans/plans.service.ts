import { ForbiddenException, Inject, Injectable, Optional } from "@nestjs/common";
import {
  FEATURE_LABELS,
  PLAN_KEYS,
  PLANS,
  SELF_HOSTED_PLAN,
  TRIAL_PLAN,
  effectivePlan,
  inTrial,
  planFor,
  planWithFeature,
  trialDaysLeft,
  type MyPlanDto,
  type PlanDef,
  type PlanFeature,
  type PlanLimit,
} from "@crm/shared";
import { env } from "../../common/utils/env";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { tenancyMode } from "../../infra/tenant/tenant.context";
import { AiPacksService } from "../ai/ai-packs.service";
import { BillingService } from "../billing/billing.service";

/**
 * El plan de la empresa en curso y lo que permite.
 *
 * Los límites se comprueban al AÑADIR (otro número, otro usuario), nunca sobre
 * lo que ya existe: bajar de plan no desconecta nada ni echa a nadie. Las
 * características (coexistencia, difusiones, API) se comprueban al usarlas.
 *
 * Contactos y oportunidades son límites blandos: quien escribe por WhatsApp
 * entra siempre (sería absurdo no atender a un cliente nuevo); lo que se frena
 * al llegar al tope es crear o importar a mano y la API pública.
 *
 * Durante la prueba del alta (ver TRIAL_DAYS) una empresa en Gratis cuenta
 * como Pro (con la IA de la prueba, TRIAL_AI_TOKENS); al terminar
 * vuelve a Gratis sin tocar nada.
 *
 * En instalación propia no hay planes: todo pasa.
 */
@Injectable()
export class PlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly packs: AiPacksService,
    @Optional() @Inject(BillingService) private readonly billing: BillingService | null = null,
  ) {}

  get saas(): boolean {
    return tenancyMode === "multi";
  }

  async current(): Promise<PlanDef> {
    if (!this.saas) return SELF_HOSTED_PLAN;
    const org = await this.org();
    return effectivePlan(org?.plan, org?.trialEndsAt);
  }

  private org() {
    return this.prisma.organization.findUnique({
      where: { id: this.tenant.orgId() },
      select: { plan: true, trialEndsAt: true },
    });
  }

  async usage(): Promise<{
    numbers: number;
    users: number;
    contacts: number;
    deals: number;
    activeContacts: number;
    aiTokens: number;
    aiOwnTokens: number;
  }> {
    const orgId = this.tenant.orgId();
    const [numbers, users, contacts, deals, active, ai, own] = await Promise.all([
      this.prisma.whatsappConnection.count({ where: { isActive: true } }),
      this.prisma.user.count({ where: { isActive: true } }),
      this.prisma.contact.count(),
      // Abiertas: ni ganadas, ni perdidas, ni descartadas.
      this.prisma.deal.count({ where: { discardedAt: null, stage: { isWon: false, isLost: false } } }),
      // Activos este mes: con algún mensaje enviado o recibido, difusiones aparte.
      this.prisma.$queryRaw<Array<{ count: bigint | number }>>`
        SELECT count(DISTINCT c."contactId") AS count
        FROM messages m JOIN conversations c ON c.id = m."conversationId"
        WHERE m."orgId" = ${orgId} AND m."campaignId" IS NULL AND m."createdAt" >= date_trunc('month', now())
      `,
      // Tokens gastados este mes con la IA de Driony (el cupo del plan).
      this.prisma.$queryRaw<Array<{ count: bigint | number }>>`
        SELECT coalesce(sum("inputTokens" + "outputTokens"), 0) AS count FROM ai_usage
        WHERE "orgId" = ${orgId} AND source = 'platform'
          AND "createdAt" >= date_trunc('month', now() AT TIME ZONE 'UTC')
      `,
      // Y con la clave propia de la empresa (o la del servidor): no tienen cupo, pero se enseñan.
      this.prisma.$queryRaw<Array<{ count: bigint | number }>>`
        SELECT coalesce(sum("inputTokens" + "outputTokens"), 0) AS count FROM ai_usage
        WHERE "orgId" = ${orgId} AND source = 'own'
          AND "createdAt" >= date_trunc('month', now() AT TIME ZONE 'UTC')
      `,
    ]);
    return {
      numbers,
      users,
      contacts,
      deals,
      activeContacts: Number(active[0]?.count ?? 0),
      aiTokens: Number(ai[0]?.count ?? 0),
      aiOwnTokens: Number(own[0]?.count ?? 0),
    };
  }

  /** El cobro (tarjeta, pagos) solo lo ve un administrador. */
  async mine(role?: string): Promise<MyPlanDto> {
    const [org, usage, aiPacks, billing] = await Promise.all([
      this.saas ? this.org() : null,
      this.usage(),
      this.saas ? this.packs.active(this.tenant.orgId()) : [],
      this.saas && role === "ADMIN" && this.billing?.enabled() ? this.billing.state() : null,
    ]);
    const plan = this.saas ? effectivePlan(org?.plan, org?.trialEndsAt) : SELF_HOSTED_PLAN;
    // La prueba solo se enseña mientras la empresa siga en Gratis: si ya pasó
    // a un plan de pago, la prueba es historia.
    const trial =
      this.saas && org?.trialEndsAt && planFor(org.plan).key === "free"
        ? {
            active: inTrial(org.plan, org.trialEndsAt),
            endsAt: org.trialEndsAt.toISOString(),
            daysLeft: trialDaysLeft(org.trialEndsAt),
            planName: PLANS[TRIAL_PLAN].name,
          }
        : null;
    return {
      saas: this.saas,
      plan,
      usage,
      plans: this.saas ? PLAN_KEYS.map((k) => PLANS[k]) : [],
      contactEmail: env("NEXT_PUBLIC_CONTACT_EMAIL") ?? env("CONTACT_EMAIL") ?? null,
      trial,
      aiPacks,
      billing,
    };
  }

  /** La característica está en el plan, o 403 con qué plan la incluye. */
  async assertFeature(feature: PlanFeature): Promise<void> {
    const plan = await this.current();
    if (plan.features[feature]) return;
    const needed = planWithFeature(feature);
    throw new ForbiddenException(
      `${FEATURE_LABELS[feature]} no está en tu plan ${plan.name}` +
        (needed ? `: está disponible a partir del plan ${needed.name}` : "") +
        ". Puedes cambiarlo desde Ajustes › Plan.",
    );
  }

  /** Cabe uno más, o 403 con el límite del plan. */
  async assertCanAdd(kind: PlanLimit): Promise<void> {
    const plan = await this.current();
    const limit = plan.limits[kind];
    if (limit === null) return;
    const used = (await this.usage())[kind];
    if (used < limit) return;
    const n = limit.toLocaleString("es");
    // Si ningún plan público da más (Empresa al tope), lo que queda es uno a medida.
    const bigger = PLAN_KEYS.some((k) => {
      const other = PLANS[k].limits[kind];
      return other === null || other > limit;
    });
    const email = env("NEXT_PUBLIC_CONTACT_EMAIL") ?? env("CONTACT_EMAIL");
    const grow = bigger ? "cambia de plan desde Ajustes › Plan" : `escríbenos${email ? ` a ${email}` : ""} y armamos un plan a medida`;
    const msg: Record<PlanLimit, string> = {
      numbers: `Tu plan ${plan.name} admite ${limit} ${limit === 1 ? "número de WhatsApp" : "números de WhatsApp"}. Para añadir más, ${grow}.`,
      users: `Tu plan ${plan.name} admite ${limit} ${limit === 1 ? "usuario" : "usuarios"}. Para añadir más, ${grow}.`,
      contacts: `Tu plan ${plan.name} admite ${n} contactos. Los que te escriben por WhatsApp entran igual; para crear o importar más a mano, ${grow}.`,
      deals: `Tu plan ${plan.name} admite ${n} oportunidades abiertas. Las que entran por WhatsApp se crean igual; para añadir más a mano, cierra o descarta algunas, o ${grow}.`,
      // Orientativo: nunca se llama con este tipo, pero el mapa tiene que estar completo.
      activeContacts: `Tu plan ${plan.name} está pensado para ${n} contactos activos al mes.`,
    };
    throw new ForbiddenException(msg[kind]);
  }
}
