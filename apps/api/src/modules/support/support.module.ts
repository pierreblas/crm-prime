import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { MessagingModule } from "../messaging/messaging.module";
import { PlatformAdminGuard } from "../platform/platform-admin.guard";
import { SupportController } from "./support.controller";
import { PlatformSupportController } from "./platform-support.controller";
import { SupportService } from "./support.service";
import { SupportSettingsService } from "./support-settings.service";

/** Chat de soporte de la app. SupportBridge (las respuestas) vive en MessagingModule. */
@Module({
  imports: [MessagingModule, JwtModule.register({})],
  controllers: [SupportController, PlatformSupportController],
  providers: [SupportService, SupportSettingsService, PlatformAdminGuard],
})
export class SupportModule {}
