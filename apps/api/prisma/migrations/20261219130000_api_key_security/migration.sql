-- Servidor MCP más seguro: caducidad opcional de las claves de API y registro
-- de lo que hace cada clave por MCP. Solo añade.

-- Hasta cuándo vale una clave. Las que ya existen no caducan (NULL).
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3);

-- Qué herramienta llamó cada clave, si cambió algo y cómo salió. `detail` es un
-- resumen de con qué se llamó (ids, filtros): nunca el texto de un chat.
CREATE TABLE IF NOT EXISTS "api_key_activity" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "apiKeyId" TEXT NOT NULL,
    "via" TEXT NOT NULL DEFAULT 'mcp',
    "tool" TEXT NOT NULL,
    "write" BOOLEAN NOT NULL DEFAULT false,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "detail" TEXT,
    "client" TEXT,
    "ms" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_key_activity_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "api_key_activity_apiKeyId_createdAt_idx" ON "api_key_activity"("apiKeyId", "createdAt");
CREATE INDEX IF NOT EXISTS "api_key_activity_orgId_createdAt_idx" ON "api_key_activity"("orgId", "createdAt");

DO $$
BEGIN
  ALTER TABLE "api_key_activity"
    ADD CONSTRAINT "api_key_activity_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "api_key_activity"
    ADD CONSTRAINT "api_key_activity_apiKeyId_fkey"
    FOREIGN KEY ("apiKeyId") REFERENCES "api_keys"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Aislamiento por empresa, como el resto de tablas con orgId.
ALTER TABLE "api_key_activity" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "api_key_activity_tenant_isolation" ON "api_key_activity";
CREATE POLICY "api_key_activity_tenant_isolation" ON "api_key_activity"
  USING (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true))
  WITH CHECK (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true));
