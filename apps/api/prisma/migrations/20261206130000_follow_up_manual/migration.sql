-- Seguimiento activado a mano desde el chat: corre aunque lo lleve una persona,
-- hasta que alguien lo cancele. Solo añade una columna.

ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "followUpManual" BOOLEAN NOT NULL DEFAULT false;
