-- Etiqueta individual de cada envio do lote (arquivo privado), para montar o PDF unido,
-- refazer apenas pendentes no retry e reutilizar na reimpressão sem nova chamada à API.
ALTER TABLE "label_batch_items" ADD COLUMN "label_storage_key" TEXT;
ALTER TABLE "label_batch_items" ADD COLUMN "label_sha256" TEXT;
ALTER TABLE "label_batch_items" ADD COLUMN "label_pages" INTEGER;
ALTER TABLE "label_batch_items" ADD COLUMN "label_expires_at" TIMESTAMPTZ(3);

-- Número sequencial legível do lote por organização (nome de arquivo).
ALTER TABLE "label_batches" ADD COLUMN "number" INTEGER;
CREATE UNIQUE INDEX "label_batches_tenant_id_number_key" ON "label_batches" ("tenant_id", "number");
