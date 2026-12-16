import { BadRequestException, Injectable } from "@nestjs/common";
import { supportSettingsSchema, type SupportSettings } from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { runUnscoped } from "../../infra/tenant/tenant.context";

export const SUPPORT_SETTINGS_ID = "default";
/** Cuánto se recuerda qué cuenta atiende (la consola lo cambia muy de vez en cuando). */
const CACHE_MS = 30_000;

/** La cuenta que atiende el soporte, ya resuelta. */
export interface SupportDesk {
  orgId: string;
  slug: string;
  name: string;
}

/**
 * Qué cuenta de empresa atiende el chat de soporte (en Driony, `drionycrm`).
 * Se elige en la consola; sin elegir, los mensajes de los clientes se guardan
 * y se entregan cuando se elija.
 */
@Injectable()
export class SupportSettingsService {
  private cache: { at: number; desk: SupportDesk | null } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async read(): Promise<SupportSettings> {
    const row = await runUnscoped("soporte: ajustes de la plataforma", () =>
      this.prisma.supportSettings.findUnique({ where: { id: SUPPORT_SETTINGS_ID } }),
    );
    const parsed = supportSettingsSchema.safeParse(row?.settings ?? {});
    return parsed.success ? parsed.data : { orgSlug: null };
  }

  /** La cuenta que atiende, o null si no hay ninguna elegida (o ya no existe). */
  async desk(): Promise<SupportDesk | null> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.desk;
    const { orgSlug } = await this.read();
    const org = orgSlug
      ? await runUnscoped("soporte: la cuenta que atiende", () =>
          this.prisma.organization.findUnique({ where: { slug: orgSlug }, select: { id: true, slug: true, name: true } }),
        )
      : null;
    const desk = org ? { orgId: org.id, slug: org.slug, name: org.name } : null;
    this.cache = { at: Date.now(), desk };
    return desk;
  }

  async save(input: SupportSettings, by: string): Promise<SupportDesk | null> {
    if (input.orgSlug) {
      const org = await runUnscoped("soporte: comprobar la cuenta elegida", () =>
        this.prisma.organization.findUnique({ where: { slug: input.orgSlug! }, select: { id: true } }),
      );
      if (!org) throw new BadRequestException(`No hay ninguna cuenta con el subdominio «${input.orgSlug}».`);
    }
    await runUnscoped("soporte: guardar ajustes", () =>
      this.prisma.supportSettings.upsert({
        where: { id: SUPPORT_SETTINGS_ID },
        create: { id: SUPPORT_SETTINGS_ID, settings: input, updatedBy: by },
        update: { settings: input, updatedBy: by },
      }),
    );
    this.cache = null;
    return this.desk();
  }
}
