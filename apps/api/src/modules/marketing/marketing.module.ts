import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { LeadsModule } from "../leads/leads.module";
import { PlatformModule } from "../platform/platform.module";
import { ReferralsModule } from "../referrals/referrals.module";
import { MarketingController } from "./marketing.controller";
import { MarketingService } from "./marketing.service";
import { MetaCapi } from "./meta-capi";

/**
 * Publicidad de Driony: la landing de anuncios, la tabla de conversiones y su
 * aviso a la API de conversiones de Meta (MetaCapi). El alta no importa este
 * módulo (cerraría un círculo con AuthModule): avisa con el evento
 * organization.registered.
 */
@Module({
  // JwtModule: el guardia de la consola (PlatformAdminGuard) se instancia aquí y lee el token.
  imports: [JwtModule.register({}), LeadsModule, PlatformModule, ReferralsModule],
  controllers: [MarketingController],
  providers: [MarketingService, MetaCapi],
})
export class MarketingModule {}
