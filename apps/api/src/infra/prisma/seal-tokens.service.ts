import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { runUnscoped } from "../tenant/tenant.context";
import { PrismaService } from "./prisma.service";
import { convertStoredTokens } from "./sealed-tokens";

/**
 * Al arrancar, cifra los accesos de Meta que se guardaron en claro antes de
 * que existiera el cifrado. La primera vez los convierte; después no encuentra
 * ninguno. Si falla, la API arranca igual: lo que está en claro se sigue leyendo.
 */
@Injectable()
export class SealTokensService implements OnModuleInit {
  private readonly logger = new Logger("Accesos");

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    try {
      const report = await runUnscoped("cifrar los accesos de Meta guardados en claro", () => convertStoredTokens(this.prisma, "seal"));
      for (const r of report) {
        if (r.changed) this.logger.log(`Cifrados ${r.changed} accesos de ${r.label}`);
        if (r.unreadable) this.logger.error(`${r.unreadable} accesos de ${r.label} no se pueden abrir con el secreto de este servidor: hay que reconectarlos`);
      }
    } catch (e) {
      this.logger.error(`No se pudieron cifrar los accesos guardados: ${(e as Error).message}`);
    }
  }
}
