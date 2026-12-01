import { Global, Module } from "@nestjs/common";
import { BillingModule } from "../billing/billing.module";
import { MediaRetentionService } from "./media-retention.service";
import { PlansController } from "./plans.controller";
import { PlansService } from "./plans.service";

// Global: los límites se comprueban en WhatsApp, equipo, difusiones y claves
// de API; importarlo en cada módulo no aporta nada.
@Global()
@Module({
  imports: [BillingModule],
  controllers: [PlansController],
  providers: [PlansService, MediaRetentionService],
  exports: [PlansService],
})
export class PlansModule {}
