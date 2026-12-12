-- Reintentos automáticos de las conversiones de Meta: cuántos envíos fallidos
-- lleva cada evento. Con 5 deja de reintentarse solo y queda en «Falló».
ALTER TABLE "conversion_events" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;

-- Lo que ya había fallado antes de existir los reintentos no se reenvía solo:
-- puede ser de hace semanas y Meta lo contaría con la fecha de hoy.
UPDATE "conversion_events" SET "attempts" = 5 WHERE "status" = 'failed';

-- El barrido de reintentos busca por estado y antigüedad.
CREATE INDEX "conversion_events_status_updatedAt_idx" ON "conversion_events"("status", "updatedAt");
