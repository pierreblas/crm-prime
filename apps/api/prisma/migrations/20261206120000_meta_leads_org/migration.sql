-- Los leads de formularios de Meta pasan a llevar su empresa.
--
-- Hasta ahora `meta_leads` solo sabía de quién era por su página
-- (`meta_pages.orgId`): sin columna propia no entraba en el filtro por empresa
-- ni tenía política de RLS, y la bandeja de leads (que se consulta sin pasar
-- por la página) enseñaba los de todas las empresas. Un administrador podía
-- además reprocesar, convertir o borrar el lead de otra con solo su id.
--
-- Idempotente.

ALTER TABLE "meta_leads" ADD COLUMN IF NOT EXISTS "orgId" TEXT;

-- Lo que sigue recorre todas las empresas (las políticas dejan pasar '*').
SELECT set_config('app.current_org', '*', true);

-- Cada lead toma la empresa de su página (la clave foránea garantiza que existe).
UPDATE "meta_leads" l SET "orgId" = p."orgId"
FROM "meta_pages" p
WHERE p."pageId" = l."pageId" AND l."orgId" IS NULL;

ALTER TABLE "meta_leads" ALTER COLUMN "orgId" SET NOT NULL;

CREATE INDEX IF NOT EXISTS "meta_leads_orgId_idx" ON "meta_leads"("orgId");

DO $$ BEGIN
  ALTER TABLE "meta_leads" ADD CONSTRAINT "meta_leads_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Aislamiento por empresa, como el resto de tablas con orgId.
ALTER TABLE "meta_leads" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "meta_leads_tenant_isolation" ON "meta_leads";
CREATE POLICY "meta_leads_tenant_isolation" ON "meta_leads"
  USING (
    current_setting('app.current_org', true) = '*'
    OR "orgId" = current_setting('app.current_org', true)
  )
  WITH CHECK (
    current_setting('app.current_org', true) = '*'
    OR "orgId" = current_setting('app.current_org', true)
  );
