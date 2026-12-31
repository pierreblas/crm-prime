-- Códigos de referido a elección («PIERRE» en vez de «K7M2QXA»), para decirlos
-- en un video. Una empresa puede cambiar el suyo y los anteriores siguen
-- valiendo, así que hace falta guardar todos los que ha tenido: el de ahora
-- sigue en organizations."referralCode" y aquí están el de ahora y los viejos.
-- La clave es el código: no puede ser de dos empresas ni volver a repartirse.
-- El operador puede retirar uno desde la consola ("retiredAt"): deja de llevar
-- a nadie y nadie puede elegirlo, pero la fila se queda.
-- Tabla de la plataforma, sin aislamiento por empresa (como "referrals"):
-- quien llega con un código todavía no es de ninguna. Idempotente, como las demás.
CREATE TABLE IF NOT EXISTS "referral_codes" (
    "code" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "custom" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" TIMESTAMP(3),
    "retiredBy" TEXT,
    CONSTRAINT "referral_codes_pkey" PRIMARY KEY ("code")
);
-- Por si la tabla ya existía de una versión anterior de esta migración, sin estas dos columnas.
ALTER TABLE "referral_codes" ADD COLUMN IF NOT EXISTS "retiredAt" TIMESTAMP(3);
ALTER TABLE "referral_codes" ADD COLUMN IF NOT EXISTS "retiredBy" TEXT;
CREATE INDEX IF NOT EXISTS "referral_codes_ownerId_idx" ON "referral_codes"("ownerId");

DO $$ BEGIN
  ALTER TABLE "referral_codes" ADD CONSTRAINT "referral_codes_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Los códigos que ya tenían las empresas entran tal cual: sus enlaces siguen valiendo.
INSERT INTO "referral_codes" ("code", "ownerId", "custom", "createdAt")
SELECT o."referralCode", o."id", false, CURRENT_TIMESTAMP
FROM "organizations" o
WHERE o."referralCode" IS NOT NULL
ON CONFLICT ("code") DO NOTHING;
