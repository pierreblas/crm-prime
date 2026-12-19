-- «Dónde contesta» del agente: el agente de cada número de WhatsApp pasa a
-- guardarse en el número, igual que ya se hace con las páginas (Messenger e
-- Instagram), las cuentas de TikTok y los embudos. Así un agente puede atender
-- varios números.
--
-- Solo añade y copia. `agent_configs.channelId` (el formato anterior: un número
-- por agente) se deja en la base sin uso, para que la versión anterior del
-- código siga arrancando si hubiera que volver atrás. Se borra más adelante.

-- Las políticas por empresa no deben filtrar la copia.
SELECT set_config('app.current_org', '*', true);

ALTER TABLE "whatsapp_connections" ADD COLUMN IF NOT EXISTS "botId" TEXT;

-- Lo que ya estaba configurado: cada número conserva su agente.
UPDATE "whatsapp_connections" w
   SET "botId" = a."id"
  FROM "agent_configs" a
 WHERE a."channelId" = w."id"
   AND a."orgId" = w."orgId"
   AND w."botId" IS NULL;

CREATE INDEX IF NOT EXISTS "whatsapp_connections_botId_idx" ON "whatsapp_connections"("botId");

DO $$
BEGIN
  ALTER TABLE "whatsapp_connections"
    ADD CONSTRAINT "whatsapp_connections_botId_fkey"
    FOREIGN KEY ("botId") REFERENCES "agent_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON COLUMN "agent_configs"."channelId" IS
  'Sin uso desde 20261219120000_channel_bot: el agente de cada número está en whatsapp_connections.botId.';
