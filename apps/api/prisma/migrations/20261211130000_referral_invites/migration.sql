-- «Invitar»: las invitaciones por correo del programa de referidos. A quién
-- escribió cada empresa y cuándo: de aquí salen el cupo del día, el «ya la
-- invitaste» y lo que ve el operador. Idempotente, como las demás.
CREATE TABLE IF NOT EXISTS "referral_invites" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "sentById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "referral_invites_pkey" PRIMARY KEY ("id")
);
-- Una empresa invita a una misma dirección una sola vez.
CREATE UNIQUE INDEX IF NOT EXISTS "referral_invites_orgId_email_key" ON "referral_invites"("orgId", "email");
CREATE INDEX IF NOT EXISTS "referral_invites_orgId_createdAt_idx" ON "referral_invites"("orgId", "createdAt");
-- El tope de toda la plataforma por hora se cuenta por fecha, sin empresa.
CREATE INDEX IF NOT EXISTS "referral_invites_createdAt_idx" ON "referral_invites"("createdAt");

DO $$ BEGIN
  ALTER TABLE "referral_invites" ADD CONSTRAINT "referral_invites_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Aislamiento por empresa, como el resto de tablas con orgId.
ALTER TABLE "referral_invites" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "referral_invites_tenant_isolation" ON "referral_invites";
CREATE POLICY "referral_invites_tenant_isolation" ON "referral_invites"
  USING (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true))
  WITH CHECK (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true));
