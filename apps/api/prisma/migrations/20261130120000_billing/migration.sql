-- Cobro de los planes y de los tokens extra con una pasarela de pagos (hoy Flow).
--
-- Cuatro tablas por empresa: el cliente en la pasarela (con la marca y los 4
-- últimos dígitos de la tarjeta, nunca el número), la suscripción, cada pago y
-- la bitácora. Organization.plan y planExpiresAt siguen siendo lo que lee el
-- resto de la app: el cobro los escribe al confirmarse un pago.
--
-- Idempotente y solo añade. Ninguna empresa existente recibe una suscripción:
-- las llevadas a mano desde la consola siguen igual.

CREATE TABLE IF NOT EXISTS "billing_customers" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "gateway" TEXT NOT NULL,
  "gatewayCustomerId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "cardBrand" TEXT,
  "cardLast4" TEXT,
  "cardSavedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_customers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "billing_customers_orgId_gateway_key" ON "billing_customers"("orgId", "gateway");

CREATE TABLE IF NOT EXISTS "billing_subscriptions" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "gateway" TEXT NOT NULL,
  "plan" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "periodEnd" TIMESTAMP(3) NOT NULL,
  "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
  "pendingPlan" TEXT,
  "pendingPeriod" TEXT,
  "graceEndsAt" TIMESTAMP(3),
  "nextAttemptAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastFailure" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_subscriptions_status_check" CHECK ("status" IN ('active', 'past_due', 'ended')),
  CONSTRAINT "billing_subscriptions_period_check" CHECK ("period" IN ('month', 'half', 'year')),
  CONSTRAINT "billing_subscriptions_plan_check" CHECK ("plan" IN ('starter', 'pro', 'business'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "billing_subscriptions_orgId_key" ON "billing_subscriptions"("orgId");
CREATE INDEX IF NOT EXISTS "billing_subscriptions_status_periodEnd_idx" ON "billing_subscriptions"("status", "periodEnd");
CREATE INDEX IF NOT EXISTS "billing_subscriptions_nextAttemptAt_idx" ON "billing_subscriptions"("nextAttemptAt");

CREATE TABLE IF NOT EXISTS "billing_payments" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "gateway" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "plan" TEXT,
  "period" TEXT,
  "pack" TEXT,
  "amountCents" INTEGER NOT NULL,
  "currency" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "method" TEXT NOT NULL,
  "gatewayToken" TEXT,
  "gatewayOrder" TEXT,
  "mediaLabel" TEXT,
  "failureReason" TEXT,
  "coversFrom" TIMESTAMP(3),
  "coversTo" TIMESTAMP(3),
  "createdBy" TEXT,
  "paidAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_payments_amount_check" CHECK ("amountCents" >= 0),
  CONSTRAINT "billing_payments_status_check" CHECK ("status" IN ('pending', 'paid', 'failed', 'canceled', 'expired')),
  CONSTRAINT "billing_payments_kind_check" CHECK ("kind" IN ('plan', 'pack')),
  CONSTRAINT "billing_payments_reason_check" CHECK ("reason" IN ('first', 'renewal', 'upgrade', 'pack')),
  CONSTRAINT "billing_payments_method_check" CHECK ("method" IN ('auto', 'checkout'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "billing_payments_gateway_gatewayToken_key" ON "billing_payments"("gateway", "gatewayToken");
CREATE INDEX IF NOT EXISTS "billing_payments_orgId_createdAt_idx" ON "billing_payments"("orgId", "createdAt");
CREATE INDEX IF NOT EXISTS "billing_payments_status_createdAt_idx" ON "billing_payments"("status", "createdAt");

CREATE TABLE IF NOT EXISTS "billing_events" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "paymentId" TEXT,
  "dedupeKey" TEXT,
  "details" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "billing_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "billing_events_orgId_dedupeKey_key" ON "billing_events"("orgId", "dedupeKey");
CREATE INDEX IF NOT EXISTS "billing_events_orgId_createdAt_idx" ON "billing_events"("orgId", "createdAt");

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['billing_customers', 'billing_subscriptions', 'billing_payments', 'billing_events'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t || '_orgId_fkey') THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE',
        t, t || '_orgId_fkey'
      );
    END IF;
  END LOOP;
END $$;

-- Aislamiento por empresa, como el resto de tablas con orgId.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['billing_customers', 'billing_subscriptions', 'billing_payments', 'billing_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (current_setting(''app.current_org'', true) = ''*'' OR "orgId" = current_setting(''app.current_org'', true)) WITH CHECK (current_setting(''app.current_org'', true) = ''*'' OR "orgId" = current_setting(''app.current_org'', true))',
      t || '_tenant_isolation', t
    );
  END LOOP;
END $$;
