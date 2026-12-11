-- Referidos: el código de cada empresa, quién recomendó a quién y el saldo que
-- se descuenta de los pagos de plan. Idempotente, como las demás.

-- El código del enlace de cada empresa.
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "referralCode" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "organizations_referralCode_key" ON "organizations"("referralCode");

-- Cada pago guarda su precio antes del saldo y el saldo usado; "amountCents"
-- sigue siendo lo que se cobra en la pasarela. Un pago cubierto entero con
-- saldo tiene de medio «credit».
ALTER TABLE "billing_payments" ADD COLUMN IF NOT EXISTS "listCents" INTEGER;
ALTER TABLE "billing_payments" ADD COLUMN IF NOT EXISTS "creditCents" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "billing_payments" DROP CONSTRAINT IF EXISTS "billing_payments_method_check";
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_method_check" CHECK ("method" IN ('auto', 'checkout', 'credit'));
DO $$ BEGIN
  ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_credit_check" CHECK ("creditCents" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Quién recomendó a quién. Tabla de la plataforma (une dos empresas, sin RLS),
-- como marketing_conversions; crm_app la lee y escribe por los privilegios por defecto.
CREATE TABLE IF NOT EXISTS "referrals" (
    "id" TEXT NOT NULL,
    "referrerOrgId" TEXT NOT NULL,
    "referredOrgId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "byOperator" TEXT,
    "firstPaidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "referrals_not_self_check" CHECK ("referrerOrgId" <> "referredOrgId")
);
CREATE UNIQUE INDEX IF NOT EXISTS "referrals_referredOrgId_key" ON "referrals"("referredOrgId");
CREATE INDEX IF NOT EXISTS "referrals_referrerOrgId_createdAt_idx" ON "referrals"("referrerOrgId", "createdAt");

DO $$ BEGIN
  ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrerOrgId_fkey"
    FOREIGN KEY ("referrerOrgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referredOrgId_fkey"
    FOREIGN KEY ("referredOrgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Los movimientos del saldo de cada empresa (centavos con signo; el saldo es la suma).
CREATE TABLE IF NOT EXISTS "billing_credits" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "cents" INTEGER NOT NULL,
    "referralId" TEXT,
    "paymentId" TEXT,
    "note" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "billing_credits_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billing_credits_kind_check" CHECK ("kind" IN ('welcome', 'reward', 'applied', 'returned', 'adjust')),
    CONSTRAINT "billing_credits_cents_check" CHECK ("cents" <> 0)
);
-- Un mismo premio, un mismo uso o una misma devolución no existen dos veces.
CREATE UNIQUE INDEX IF NOT EXISTS "billing_credits_kind_paymentId_key" ON "billing_credits"("kind", "paymentId");
CREATE INDEX IF NOT EXISTS "billing_credits_orgId_createdAt_idx" ON "billing_credits"("orgId", "createdAt");
-- La bienvenida, una por empresa (Prisma no expresa índices parciales).
CREATE UNIQUE INDEX IF NOT EXISTS "billing_credits_welcome_once" ON "billing_credits"("orgId") WHERE "kind" = 'welcome';

DO $$ BEGIN
  ALTER TABLE "billing_credits" ADD CONSTRAINT "billing_credits_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Aislamiento por empresa, como el resto de tablas con orgId.
ALTER TABLE "billing_credits" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "billing_credits_tenant_isolation" ON "billing_credits";
CREATE POLICY "billing_credits_tenant_isolation" ON "billing_credits"
  USING (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true))
  WITH CHECK (current_setting('app.current_org', true) = '*' OR "orgId" = current_setting('app.current_org', true));

-- La solicitud de la landing de alguien que llegó recomendado.
ALTER TABLE "marketing_conversions" ADD COLUMN IF NOT EXISTS "referralCode" TEXT;
ALTER TABLE "marketing_conversions" ADD COLUMN IF NOT EXISTS "referrerOrgId" TEXT;
