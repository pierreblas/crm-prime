-- Borradores de respuesta que deja un asistente de IA (servidor MCP) en un chat
-- para que una persona los revise y los envíe. No son mensajes: el cliente
-- nunca los ve. Uno por chat. Solo añade.

CREATE TABLE IF NOT EXISTS "reply_drafts" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "by" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reply_drafts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "reply_drafts_conversationId_key" ON "reply_drafts"("conversationId");
CREATE INDEX IF NOT EXISTS "reply_drafts_orgId_idx" ON "reply_drafts"("orgId");

DO $$
BEGIN
  ALTER TABLE "reply_drafts"
    ADD CONSTRAINT "reply_drafts_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "reply_drafts"
    ADD CONSTRAINT "reply_drafts_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Aislamiento por empresa, como el resto de tablas con orgId.
ALTER TABLE "reply_drafts" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "reply_drafts_tenant_isolation" ON "reply_drafts";
CREATE POLICY "reply_drafts_tenant_isolation" ON "reply_drafts"
  USING (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true))
  WITH CHECK (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true));
