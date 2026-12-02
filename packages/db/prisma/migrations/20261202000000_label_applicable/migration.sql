-- Envios cuja etiqueta não é impressa pelo vendedor (Full, modos sem etiqueta, já despachados)
-- ficam fora das contagens de etiquetas pendentes e da seleção de lotes.
ALTER TABLE "shipments" ADD COLUMN "label_applicable" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX "shipments_tenant_id_label_applicable_label_state_idx"
  ON "shipments" ("tenant_id", "label_applicable", "label_state");
