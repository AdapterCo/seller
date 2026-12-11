-- Aceite dos termos no cadastro de empresas. Só acrescenta colunas opcionais.
ALTER TABLE "users" ADD COLUMN "terms_version" TEXT,
ADD COLUMN "terms_accepted_at" TIMESTAMPTZ(3);
