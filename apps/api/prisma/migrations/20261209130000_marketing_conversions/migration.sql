-- Publicidad: cuentas creadas y solicitudes de la landing de anuncios, con el
-- anuncio del que llegaron. Tabla de la plataforma (sin empresa ni RLS), como
-- las del cotizador; crm_app la lee y escribe por los privilegios por defecto.
CREATE TABLE IF NOT EXISTS "marketing_conversions" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "orgId" TEXT,
    "name" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "company" TEXT,
    "businessType" TEXT,
    "interest" TEXT,
    "preferredDate" TEXT,
    "preferredSlot" TEXT,
    "message" TEXT,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "utmContent" TEXT,
    "utmTerm" TEXT,
    "fbclid" TEXT,
    "landingPath" TEXT,
    "referrer" TEXT,
    "firstSeenAt" TIMESTAMP(3),
    "crmContactId" TEXT,
    "crmDealId" TEXT,
    "eventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "marketing_conversions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "marketing_conversions_createdAt_idx" ON "marketing_conversions"("createdAt");
CREATE INDEX IF NOT EXISTS "marketing_conversions_phone_createdAt_idx" ON "marketing_conversions"("phone", "createdAt");

DO $$ BEGIN
  ALTER TABLE "marketing_conversions" ADD CONSTRAINT "marketing_conversions_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
