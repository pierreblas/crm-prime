import { Module } from "@nestjs/common";
import { BillingController } from "./billing.controller";
import { BillingPublicController } from "./billing-public.controller";
import { BillingRenewalsService } from "./billing-renewals.service";
import { BillingService } from "./billing.service";
import { SystemMailer } from "../auth/system-mailer";
import { BILLING_GATEWAY, createGateway } from "./gateway";

/**
 * Cobro de los planes y de los tokens extra con una pasarela de pagos (hoy
 * Flow). La pasarela se elige con BILLING_GATEWAY; sin configurar, el módulo
 * queda inerte y Ajustes › Plan sigue como antes.
 */
@Module({
  controllers: [BillingController, BillingPublicController],
  providers: [{ provide: BILLING_GATEWAY, useFactory: createGateway }, SystemMailer, BillingService, BillingRenewalsService],
  exports: [BillingService],
})
export class BillingModule {}
