import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { SystemMailer } from "../auth/system-mailer";
import { BillingModule } from "../billing/billing.module";
import { PlatformAdminGuard } from "../platform/platform-admin.guard";
import { PlatformReferralsController } from "./platform-referrals.controller";
import { ReferralsController } from "./referrals.controller";
import { ReferralsService } from "./referrals.service";

/**
 * Referidos: cada empresa recomienda Driony con su enlace; quien llega recibe
 * saldo de bienvenida y quien recomendó gana saldo por cada mes que su referido
 * paga. El saldo y el premio los lleva el cobro; este módulo guarda quién
 * recomendó a quién y lo enseña a la empresa y al operador.
 */
@Module({
  // JwtModule: el guardia de la consola (PlatformAdminGuard) se instancia aquí y lee el token.
  imports: [JwtModule.register({}), BillingModule],
  controllers: [ReferralsController, PlatformReferralsController],
  // SystemMailer: el correo del sistema, por el que salen las invitaciones de «Invitar».
  providers: [ReferralsService, PlatformAdminGuard, SystemMailer],
  exports: [ReferralsService],
})
export class ReferralsModule {}
