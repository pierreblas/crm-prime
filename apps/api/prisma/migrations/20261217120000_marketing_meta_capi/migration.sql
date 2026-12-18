-- API de conversiones de Meta: cómo terminó el aviso desde el servidor de cada
-- cuenta creada y cada solicitud de la landing (sent | failed | skipped).
ALTER TABLE "marketing_conversions" ADD COLUMN IF NOT EXISTS "metaStatus" TEXT;
ALTER TABLE "marketing_conversions" ADD COLUMN IF NOT EXISTS "metaError" TEXT;
ALTER TABLE "marketing_conversions" ADD COLUMN IF NOT EXISTS "metaAt" TIMESTAMP(3);
