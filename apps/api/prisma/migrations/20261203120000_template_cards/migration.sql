-- Carrusel en las plantillas de WhatsApp: las tarjetas (archivo, texto y
-- botones de cada una). null = plantilla normal. Solo añade una columna.

ALTER TABLE "templates" ADD COLUMN IF NOT EXISTS "cards" JSONB;
