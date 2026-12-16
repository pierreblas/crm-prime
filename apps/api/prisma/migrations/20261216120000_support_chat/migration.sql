-- Chat de soporte de la app: el hilo de cada persona con el equipo de Driony y
-- sus mensajes (de la empresa del cliente, con RLS), y qué cuenta lo atiende
-- (de la plataforma, sin RLS, como referral_settings). Idempotente, como las demás.
CREATE TABLE IF NOT EXISTS "support_threads" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "supportOrgId" TEXT,
    "contactId" TEXT,
    "lastReadAt" TIMESTAMP(3),
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "support_threads_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "support_threads_userId_key" ON "support_threads"("userId");
CREATE INDEX IF NOT EXISTS "support_threads_orgId_lastMessageAt_idx" ON "support_threads"("orgId", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "support_threads_supportOrgId_contactId_idx" ON "support_threads"("supportOrgId", "contactId");

CREATE TABLE IF NOT EXISTS "support_messages" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "supportMessageId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "support_messages_supportMessageId_key" ON "support_messages"("supportMessageId");
CREATE INDEX IF NOT EXISTS "support_messages_threadId_createdAt_idx" ON "support_messages"("threadId", "createdAt");
CREATE INDEX IF NOT EXISTS "support_messages_orgId_createdAt_idx" ON "support_messages"("orgId", "createdAt");
CREATE INDEX IF NOT EXISTS "support_messages_status_createdAt_idx" ON "support_messages"("status", "createdAt");

DO $$ BEGIN
  ALTER TABLE "support_threads" ADD CONSTRAINT "support_threads_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "support_threads" ADD CONSTRAINT "support_threads_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "support_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Aislamiento por empresa, como el resto de tablas con orgId.
ALTER TABLE "support_threads" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "support_threads_tenant_isolation" ON "support_threads";
CREATE POLICY "support_threads_tenant_isolation" ON "support_threads"
  USING (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true))
  WITH CHECK (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true));
ALTER TABLE "support_messages" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "support_messages_tenant_isolation" ON "support_messages";
CREATE POLICY "support_messages_tenant_isolation" ON "support_messages"
  USING (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true))
  WITH CHECK (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true));

CREATE TABLE IF NOT EXISTS "support_settings" (
    "id" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "support_settings_pkey" PRIMARY KEY ("id")
);

-- Opiniones: lo que les respondimos por el chat de soporte.
ALTER TABLE "feedback" ADD COLUMN IF NOT EXISTS "reply" TEXT;
ALTER TABLE "feedback" ADD COLUMN IF NOT EXISTS "repliedAt" TIMESTAMP(3);
