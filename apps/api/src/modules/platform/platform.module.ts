import { Module } from "@nestjs/common";
import { BillingModule } from "../billing/billing.module";
import { JwtModule } from "@nestjs/jwt";
import { AuthModule } from "../auth/auth.module";
import { PlatformAdminGuard } from "./platform-admin.guard";
import { PlatformController } from "./platform.controller";
import { PlatformService } from "./platform.service";
import { ImplementationsController } from "./implementations.controller";
import { ImplementationsService } from "./implementations.service";

@Module({
  // El secreto se pasa en cada firma/verificación, como en el resto de la API.
  // AuthModule: el enlace para que alguien de una empresa cambie su contraseña.
  imports: [JwtModule.register({}), AuthModule, BillingModule],
  controllers: [PlatformController, ImplementationsController],
  providers: [PlatformService, ImplementationsService, PlatformAdminGuard],
  // La landing de anuncios mete sus solicitudes en la empresa propia y su pestaña usa el guardia de la consola.
  exports: [ImplementationsService, PlatformAdminGuard],
})
export class PlatformModule {}
