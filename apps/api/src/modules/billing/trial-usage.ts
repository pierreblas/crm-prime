import { PLANS, TRIAL_AI_TOKENS, TRIAL_PLAN, cheapestPlanFor, formatCents, formatTokens, planPriceCents, type PlanFeature, type PlanKey } from "@crm/shared";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import type { TrialEmailFacts } from "./billing-emails";

/**
 * Lo que una empresa hizo desde que se dio de alta, para los correos de la
 * prueba y para Consola › Pruebas. Son conteos de sus propios datos: nada se
 * estima salvo el plan que se le recomienda.
 *
 * Fuera del servicio de cobro porque lo leen dos sitios (el barrido, con la
 * empresa en contexto, y la consola, sin ninguna): por eso cada consulta lleva
 * la empresa explícita.
 */
export interface TrialUsage {
  /** Números de WhatsApp activos, y cuántos de ellos en coexistencia. */
  numbers: number;
  coexistence: number;
  /** Páginas de Meta (Messenger e Instagram) y cuentas de TikTok activas. */
  otherChannels: number;
  users: number;
  contacts: number;
  /** Oportunidades abiertas: ni ganadas, ni perdidas, ni descartadas. */
  openDeals: number;
  /** Contactos con algún mensaje este mes, difusiones aparte. */
  activeContacts: number;
  /** Desde el alta: chats que entraron, los que atendió el agente de IA, sus respuestas y oportunidades creadas. */
  chats: number;
  aiChats: number;
  aiReplies: number;
  deals: number;
  /** Tokens de la IA de Driony: desde el alta y en el mes en curso (UTC). */
  aiTokensSince: number;
  aiTokensMonth: number;
  campaigns: number;
  apiKeys: number;
  /** Usa su propia clave de IA: no gasta el cupo del plan. */
  ownKey: boolean;
}

type Db = Pick<PrismaService, "$queryRaw">;

export async function readTrialUsage(prisma: Db, orgId: string, since: Date): Promise<TrialUsage> {
  const [r] = await prisma.$queryRaw<Array<Record<string, bigint | number | boolean | null>>>`
    SELECT
      (SELECT count(*) FROM whatsapp_connections w WHERE w."orgId" = ${orgId} AND w."isActive")                          AS numbers,
      (SELECT count(*) FROM whatsapp_connections w WHERE w."orgId" = ${orgId} AND w."isActive" AND w.mode = 'coexistence') AS coexistence,
      (SELECT count(*) FROM meta_pages p WHERE p."orgId" = ${orgId} AND p."isActive")
        + (SELECT count(*) FROM tiktok_accounts t WHERE t."orgId" = ${orgId} AND t."isActive")                           AS other_channels,
      (SELECT count(*) FROM users u WHERE u."orgId" = ${orgId} AND u."isActive")                                         AS users,
      (SELECT count(*) FROM contacts c WHERE c."orgId" = ${orgId})                                                       AS contacts,
      (SELECT count(*) FROM deals d JOIN pipeline_stages s ON s.id = d."stageId"
        WHERE d."orgId" = ${orgId} AND d."discardedAt" IS NULL AND NOT s."isWon" AND NOT s."isLost")                     AS open_deals,
      (SELECT count(DISTINCT c."contactId") FROM messages m JOIN conversations c ON c.id = m."conversationId"
        WHERE m."orgId" = ${orgId} AND m."campaignId" IS NULL AND m."createdAt" >= date_trunc('month', now()))            AS active_contacts,
      (SELECT count(*) FROM conversations c WHERE c."orgId" = ${orgId} AND c."createdAt" >= ${since})                    AS chats,
      (SELECT count(DISTINCT m."conversationId") FROM messages m
        WHERE m."orgId" = ${orgId} AND m.author = 'AI' AND m.direction = 'OUTBOUND' AND m."createdAt" >= ${since})       AS ai_chats,
      (SELECT count(*) FROM messages m
        WHERE m."orgId" = ${orgId} AND m.author = 'AI' AND m.direction = 'OUTBOUND' AND m."createdAt" >= ${since})       AS ai_replies,
      (SELECT count(*) FROM deals d WHERE d."orgId" = ${orgId} AND d."createdAt" >= ${since})                            AS deals,
      (SELECT coalesce(sum("inputTokens" + "outputTokens"), 0) FROM ai_usage
        WHERE "orgId" = ${orgId} AND source = 'platform' AND "createdAt" >= ${since})                                    AS ai_tokens_since,
      (SELECT coalesce(sum("inputTokens" + "outputTokens"), 0) FROM ai_usage
        WHERE "orgId" = ${orgId} AND source = 'platform' AND "createdAt" >= date_trunc('month', now() AT TIME ZONE 'UTC')) AS ai_tokens_month,
      (SELECT count(*) FROM campaigns c JOIN templates t ON t.id = c."templateId" WHERE t."orgId" = ${orgId})            AS campaigns,
      (SELECT count(*) FROM api_keys k WHERE k."orgId" = ${orgId} AND k."revokedAt" IS NULL)                             AS api_keys,
      EXISTS (SELECT 1 FROM ai_settings a WHERE a."orgId" = ${orgId}
        AND (a."openaiKeyEnc" IS NOT NULL OR a."anthropicKeyEnc" IS NOT NULL))                                           AS own_key
  `;
  const n = (v: unknown) => Number(v ?? 0);
  return {
    numbers: n(r?.numbers),
    coexistence: n(r?.coexistence),
    otherChannels: n(r?.other_channels),
    users: n(r?.users),
    contacts: n(r?.contacts),
    openDeals: n(r?.open_deals),
    activeContacts: n(r?.active_contacts),
    chats: n(r?.chats),
    aiChats: n(r?.ai_chats),
    aiReplies: n(r?.ai_replies),
    deals: n(r?.deals),
    aiTokensSince: n(r?.ai_tokens_since),
    aiTokensMonth: n(r?.ai_tokens_month),
    campaigns: n(r?.campaigns),
    apiKeys: n(r?.api_keys),
    ownKey: r?.own_key === true,
  };
}

const DAY_MS = 86_400_000;
const num = (v: number) => v.toLocaleString("es");

/** El día del calendario de un instante en una zona: para saber si dos caen el mismo día. */
function dayKey(d: Date, timeZone: string): string {
  try {
    return d.toLocaleDateString("en-CA", { timeZone });
  } catch {
    return d.toLocaleDateString("en-CA", { timeZone: "UTC" });
  }
}

export interface TrialFactsContext {
  /** Desde cuándo se cuenta (el alta de la empresa) y cuándo termina la prueba. */
  since: Date;
  endsAt: Date;
  now: Date;
  /** El servidor presta la IA de Driony (AI_INCLUDED): sin ella no hay cupo que nombrar. */
  aiIncluded: boolean;
  currency: string;
  timeZone: string;
}

/**
 * Lo que cambia para ESTA empresa al pasar a Gratis. Solo lo que el plan aplica
 * de verdad: los límites se miran al añadir, así que lo que ya tiene se queda.
 */
export function freePlanChanges(u: TrialUsage, aiIncluded: boolean): string[] {
  const free = PLANS.free;
  const trial = PLANS[TRIAL_PLAN];
  const out: string[] = [];
  if (aiIncluded && !u.ownKey && free.aiTokens !== null) {
    out.push(`La IA incluida baja de ${formatTokens(TRIAL_AI_TOKENS)} a ${formatTokens(free.aiTokens)} de tokens al mes.`);
  }
  if (trial.features.broadcasts && !free.features.broadcasts) out.push("Las difusiones con plantillas dejan de estar disponibles.");
  const { users, numbers, contacts } = free.limits;
  if (users !== null && u.users > users) {
    out.push(`Tu equipo tiene ${num(u.users)} personas y Gratis admite ${num(users)}: nadie pierde su acceso, pero no podrás sumar más.`);
  }
  if (numbers !== null && u.numbers > numbers) {
    out.push(`Tienes ${num(u.numbers)} números de WhatsApp y Gratis admite ${num(numbers)}: los que ya tienes se quedan, pero no podrás añadir otro.`);
  }
  if (contacts !== null && u.contacts > contacts) {
    out.push(`Tienes ${num(u.contacts)} contactos y Gratis admite ${num(contacts)}: quien te escriba entra igual, pero no podrás crear ni importar más a mano.`);
  }
  return out;
}

/** Los datos de una empresa, convertidos en lo que dicen sus correos de la prueba. */
export function trialEmailFacts(u: TrialUsage, ctx: TrialFactsContext): TrialEmailFacts {
  const stage = u.chats > 0 ? "used" : u.numbers + u.otherChannels > 0 ? "no_chats" : "no_channel";
  const quota = ctx.aiIncluded && !u.ownKey;
  const free = PLANS.free.aiTokens;

  // El plan que se recomienda: en el que cabe lo que ya tiene, lo que ya usa y
  // la IA que gastaría en un mes al ritmo que lleva.
  let fit: TrialEmailFacts["fit"] = null;
  if (stage === "used") {
    const days = Math.max(1, (ctx.now.getTime() - ctx.since.getTime()) / DAY_MS);
    const features: PlanFeature[] = [];
    if (u.coexistence > 0) features.push("coexistence");
    if (u.campaigns > 0) features.push("broadcasts");
    if (u.apiKeys > 0) features.push("api");
    const plan = cheapestPlanFor({
      numbers: u.numbers,
      users: u.users,
      contacts: u.contacts,
      deals: u.openDeals,
      activeContacts: u.activeContacts,
      aiTokens: quota ? Math.round((u.aiTokensSince / days) * 30) : null,
      features,
    });
    if (plan) fit = { key: plan.key, name: plan.name, price: `${formatCents(planPriceCents(plan.key as PlanKey, "month"), ctx.currency)} al mes` };
  }

  // El cupo de Gratis ya está gastado este mes: al terminar la prueba el agente
  // deja de tomar chats nuevos. Solo si la prueba termina en este mismo mes
  // (el cupo vuelve a empezar el día 1, UTC).
  const sameMonth = ctx.endsAt.getUTCFullYear() === ctx.now.getUTCFullYear() && ctx.endsAt.getUTCMonth() === ctx.now.getUTCMonth();
  const aiOver =
    stage === "used" && quota && free !== null && sameMonth && u.aiTokensMonth >= free
      ? {
          used: formatTokens(u.aiTokensMonth),
          free: formatTokens(free),
          until: new Date(Date.UTC(ctx.now.getUTCFullYear(), ctx.now.getUTCMonth() + 1, 1)).toLocaleDateString("es", { day: "numeric", month: "long", timeZone: "UTC" }),
        }
      : null;

  return {
    stage,
    chats: u.chats,
    aiChats: u.aiChats,
    aiReplies: u.aiReplies,
    deals: u.deals,
    fit,
    changes: stage === "used" ? freePlanChanges(u, ctx.aiIncluded) : [],
    aiOver,
    when: dayKey(ctx.endsAt, ctx.timeZone) === dayKey(ctx.now, ctx.timeZone) ? "hoy" : "mañana",
  };
}
