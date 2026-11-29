import { Logger, Module } from "@nestjs/common";
import { FcmSender, NoPushSender, PUSH_SENDER, type PushSender } from "./fcm.sender";
import { pushConfig } from "./push.config";
import { PushController } from "./push.controller";
import { PushService } from "./push.service";

/**
 * Con qué se envían los avisos, según FCM_SERVICE_ACCOUNT.
 *
 * Sin la variable no hay avisos. Con una que no sirve, tampoco, y se dice en
 * el registro: los avisos nunca impiden que arranque el CRM.
 */
export function createPushSender(env: Record<string, string | undefined> = process.env): PushSender {
  const logger = new Logger("Push");
  try {
    const config = pushConfig(env);
    if (!config) return new NoPushSender("Falta FCM_SERVICE_ACCOUNT");
    logger.log(`Avisos al celular por Firebase, proyecto ${config.projectId}`);
    return new FcmSender(config);
  } catch (e) {
    const message = (e as Error).message;
    logger.error(`${message}\nNo se enviarán avisos al celular hasta que se corrija.`);
    return new NoPushSender(message);
  }
}

@Module({
  controllers: [PushController],
  providers: [PushService, { provide: PUSH_SENDER, useFactory: () => createPushSender() }],
  exports: [PushService],
})
export class PushModule {}
