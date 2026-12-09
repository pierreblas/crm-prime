import { ONBOARDING_STEP_KEYS, effectivePlan, type OnboardingStep, type OnboardingStepKey } from "@crm/shared";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import { AiSettingsService } from "../ai/ai-settings.service";
import { PROMPT_POR_DEFECTO } from "../organizations/default-prompt";

/**
 * Los primeros pasos de UNA empresa, deducidos de sus datos.
 *
 * Está fuera del servicio porque lo piden dos sitios: la propia empresa (su
 * lista de primeros pasos) y la consola de plataforma, que mira en qué paso se
 * quedó cada una para poder ayudarla. La consola lee todas las empresas a la
 * vez, sin ninguna en contexto: por eso cada consulta lleva la empresa
 * explícita y no depende de la que haya en la petición.
 */

type Db = Pick<PrismaService, "whatsappConnection" | "aiSetting" | "agentConfig" | "product" | "knowledgeDoc" | "conversation" | "user" | "organization">;

export type DetectedSteps = Record<OnboardingStepKey, { done: boolean; count: number | null }>;

/** Comprueba cada paso contra los datos de esa empresa. Todo en paralelo: son conteos. */
export async function detectOnboardingSteps(prisma: Db, orgId: string): Promise<DetectedSteps> {
  const [whatsapp, aiSetting, agents, products, knowledge, conversations, users] = await Promise.all([
    prisma.whatsappConnection.count({ where: { orgId, isActive: true } }),
    prisma.aiSetting.findFirst({ where: { orgId }, select: { openaiKeyEnc: true, anthropicKeyEnc: true } }),
    prisma.agentConfig.findMany({
      where: { orgId },
      select: { systemPrompt: true, isDefault: true, welcomeEnabled: true, name: true },
    }),
    prisma.product.count({ where: { orgId } }),
    prisma.knowledgeDoc.count({ where: { orgId } }),
    prisma.conversation.count({ where: { orgId } }),
    prisma.user.count({ where: { orgId, isActive: true } }),
  ]);

  // El agente nace con un prompt genérico: cuenta como personalizado si lo
  // cambiaron, si activaron el saludo o si crearon otro bot.
  const agentCustomized = agents.some(
    (a) => !a.isDefault || a.systemPrompt.trim() !== PROMPT_POR_DEFECTO || a.welcomeEnabled,
  );

  // Con key propia, con las de la plataforma prestadas, o con la IA
  // incluida en su plan, la IA responde sin que la empresa haga nada.
  const aiReady =
    !!aiSetting?.openaiKeyEnc ||
    !!aiSetting?.anthropicKeyEnc ||
    AiSettingsService.platformKeysShared() ||
    (AiSettingsService.includedEnabled() && (await planHasIncludedAi(prisma, orgId)));

  return {
    whatsapp: { done: whatsapp > 0, count: whatsapp },
    ai: { done: aiReady, count: null },
    agent: { done: agentCustomized, count: null },
    products: { done: products > 0, count: products },
    knowledge: { done: knowledge > 0, count: knowledge },
    try_agent: { done: false, count: null }, // lo marca el simulador (markDone)
    first_chat: { done: conversations > 0, count: conversations },
    team: { done: users > 1, count: users },
  };
}

async function planHasIncludedAi(prisma: Db, orgId: string): Promise<boolean> {
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { plan: true, trialEndsAt: true },
  });
  return (effectivePlan(org?.plan, org?.trialEndsAt).aiTokens ?? 0) > 0;
}

/**
 * Lo detectado más lo guardado (omitidos y marcados por el sistema): el estado
 * de cada paso y cuántos van. `done` cuenta hechos y omitidos, como la barra
 * de progreso de la empresa.
 */
export function onboardingProgress(
  state: { skipped?: string[] | null; done?: string[] | null } | null | undefined,
  detected: DetectedSteps,
): { steps: OnboardingStep[]; done: number; total: number } {
  const skipped = new Set(state?.skipped ?? []);
  const manual = new Set(state?.done ?? []);
  const steps: OnboardingStep[] = ONBOARDING_STEP_KEYS.map((key) => {
    const d = detected[key];
    const done = d.done || manual.has(key);
    return { key, status: done ? "done" : skipped.has(key) ? "skipped" : "pending", count: d.count };
  });
  return { steps, done: steps.filter((s) => s.status !== "pending").length, total: steps.length };
}
