-- El WhatsApp de quien da de alta la empresa, para escribirle y ayudarle a
-- empezar. Lo pide el alta; en los usuarios que ya existen (y en los que crea
-- un administrador) queda vacío. Solo añade una columna.

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "phone" TEXT;
