import { Injectable } from "@nestjs/common";
import { type OnboardingDto, type OnboardingStepKey, type TourKey } from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { detectOnboardingSteps, onboardingProgress } from "./onboarding-steps";

/**
 * Primeros pasos: qué le falta a la empresa para estar operativa.
 *
 * Cada paso se comprueba contra los datos reales en el momento de pedirlo,
 * así que no hay nada que "sincronizar": cargar un producto marca el paso
 * aunque se haya hecho por CSV o por la API pública. Lo único que se guarda
 * es lo que no se deduce: omitidos, marcados por el sistema y "ocultar".
 */
@Injectable()
export class OnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
  ) {}

  async status(userId: string): Promise<OnboardingDto> {
    const orgId = this.tenant.orgId();
    const [org, state, user, detected] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({
        where: { id: orgId },
        select: { createdAt: true },
      }),
      this.prisma.onboardingState.findUnique({ where: { orgId } }),
      this.prisma.user.findUnique({ where: { id: userId }, select: { toursSeen: true } }),
      detectOnboardingSteps(this.prisma, orgId),
    ]);

    const { steps, done } = onboardingProgress(state, detected);

    // Al completarse por primera vez se deja constancia (para saber cuánto
    // tardó la empresa en estar lista); se guarda sin bloquear la respuesta.
    let completedAt = state?.completedAt ?? null;
    if (done === steps.length && !completedAt) {
      completedAt = new Date();
      void this.prisma.onboardingState.upsert({
        where: { orgId },
        update: { completedAt },
        create: { orgId, completedAt },
      });
    }

    return {
      steps,
      done,
      total: steps.length,
      completedAt: completedAt?.toISOString() ?? null,
      dismissedAt: state?.dismissedAt?.toISOString() ?? null,
      orgCreatedAt: org.createdAt.toISOString(),
      setupCompletedAt: state?.setupCompletedAt?.toISOString() ?? null,
      toursSeen: user?.toursSeen ?? [],
    };
  }

  async skip(key: OnboardingStepKey, skipped: boolean): Promise<void> {
    const orgId = this.tenant.orgId();
    const state = await this.prisma.onboardingState.findUnique({ where: { orgId } });
    const list = new Set(state?.skipped ?? []);
    if (skipped) list.add(key);
    else list.delete(key);
    await this.prisma.onboardingState.upsert({
      where: { orgId },
      update: { skipped: [...list] },
      create: { orgId, skipped: [...list] },
    });
  }

  /**
   * Marca un paso que no se deduce de los datos. Lo llaman otros módulos
   * (el simulador del agente); es idempotente y nunca falla hacia fuera.
   */
  async markDone(key: OnboardingStepKey): Promise<void> {
    try {
      const orgId = this.tenant.orgId();
      const state = await this.prisma.onboardingState.findUnique({ where: { orgId } });
      if (state?.done.includes(key)) return;
      await this.prisma.onboardingState.upsert({
        where: { orgId },
        update: { done: [...(state?.done ?? []), key] },
        create: { orgId, done: [key] },
      });
    } catch {
      // Un fallo aquí no puede romper la acción que lo disparó.
    }
  }

  async dismiss(dismissed: boolean): Promise<void> {
    const orgId = this.tenant.orgId();
    const dismissedAt = dismissed ? new Date() : null;
    await this.prisma.onboardingState.upsert({
      where: { orgId },
      update: { dismissedAt },
      create: { orgId, dismissedAt },
    });
  }

  async tourSeen(userId: string, key: TourKey): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { toursSeen: true } });
    if (!user || user.toursSeen.includes(key)) return;
    await this.prisma.user.update({
      where: { id: userId },
      data: { toursSeen: [...user.toursSeen, key] },
    });
  }
}
