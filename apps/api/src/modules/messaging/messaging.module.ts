import { Module } from "@nestjs/common";
import { MediaController } from "./media.controller";
import { MessagingService } from "./messaging.service";
import { MetaMessagingClient } from "./meta-messaging.client";
import { TikTokClient } from "./tiktok.client";
import { SupportBridge } from "../support/support-bridge";
import { MessagingController } from "./messaging.controller";
import { WhatsappProviderModule } from "../whatsapp/whatsapp-provider.module";
import { CampaignsModule } from "../campaigns/campaigns.module";

@Module({
  imports: [WhatsappProviderModule, CampaignsModule],
  controllers: [MediaController, MessagingController],
  providers: [MessagingService, MetaMessagingClient, TikTokClient, SupportBridge],
  exports: [MessagingService, MetaMessagingClient, TikTokClient, SupportBridge],
})
export class MessagingModule {}
