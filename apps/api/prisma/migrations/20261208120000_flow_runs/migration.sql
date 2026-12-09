-- Registro de cada arranque de un flujo: quién entró, cómo terminó y dónde se
-- quedó. De aquí salen los números de cada flujo (entraron, terminaron…).
CREATE TABLE IF NOT EXISTS "flow_runs" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "flowId" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "origin" TEXT NOT NULL DEFAULT 'customer',
  "status" TEXT NOT NULL DEFAULT 'running',
  "lastNodeId" TEXT,
  "note" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "flow_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "flow_runs_orgId_flowId_startedAt_idx" ON "flow_runs"("orgId", "flowId", "startedAt");
CREATE INDEX IF NOT EXISTS "flow_runs_conversationId_idx" ON "flow_runs"("conversationId");

-- La sesión de cada conversación apunta al registro de su arranque actual.
ALTER TABLE "flow_sessions" ADD COLUMN IF NOT EXISTS "runId" TEXT;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'flow_runs_orgId_fkey') THEN
    ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_orgId_fkey"
      FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'flow_runs_flowId_fkey') THEN
    ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_flowId_fkey"
      FOREIGN KEY ("flowId") REFERENCES "flows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'flow_runs_conversationId_fkey') THEN
    ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_conversationId_fkey"
      FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Aislamiento por empresa, como el resto de tablas con orgId.
ALTER TABLE "flow_runs" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "flow_runs_tenant_isolation" ON "flow_runs";
CREATE POLICY "flow_runs_tenant_isolation" ON "flow_runs"
  USING (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true))
  WITH CHECK (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true));
