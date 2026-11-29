-- Avisos al celular (la app de Driony).
--
-- La tabla "devices" existe desde el principio y nadie la usaba: ahora guarda
-- el celular de cada persona. Faltaban tres datos:
--
--   users."pushPrefs"     qué avisos quiere cada persona (null = los de por defecto)
--   devices.locale        el idioma del celular, para escribir el aviso en él
--   devices."sessionId"   la sesión con la que se apuntó el celular. Un aviso
--                         lleva el nombre del cliente y lo que escribió: si esa
--                         sesión se cierra (desde el celular, desde «Sesiones»
--                         o porque caducó), el celular deja de recibirlos.
--
-- Idempotente y solo añade. "devices" no lleva orgId ni RLS, igual que
-- "sessions": cuelga del usuario y siempre se consulta por él.

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "pushPrefs" JSONB;
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "locale" TEXT;
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "sessionId" TEXT;

CREATE INDEX IF NOT EXISTS "devices_sessionId_idx" ON "devices"("sessionId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_sessionId_fkey') THEN
    ALTER TABLE "devices"
      ADD CONSTRAINT "devices_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
