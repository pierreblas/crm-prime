-- Consola › Correos: los avisos por correo de todas las empresas, del más nuevo
-- al más viejo. Hasta ahora la bitácora del cobro solo se leía por empresa.
-- Idempotente, como las demás.
CREATE INDEX IF NOT EXISTS "billing_events_kind_createdAt_idx" ON "billing_events"("kind", "createdAt");
