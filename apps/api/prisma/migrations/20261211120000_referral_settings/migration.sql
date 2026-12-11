-- Ajustes del programa de referidos: si está encendido y los dos importes.
-- Una sola fila con un JSON que valida la API (referralSettingsSchema); sin
-- fila, el programa está apagado y valen los importes de código. Tabla de la
-- plataforma, sin RLS, como implementation_pricing_settings; crm_app la lee y
-- escribe por los privilegios por defecto. Idempotente, como las demás.
CREATE TABLE IF NOT EXISTS "referral_settings" (
    "id" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "referral_settings_pkey" PRIMARY KEY ("id")
);
