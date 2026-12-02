-- Agendamentos: ocorrências só contam a partir da ativação (evita "perdidas" retroativas).
ALTER TABLE "schedules" ADD COLUMN "active_since" TIMESTAMPTZ(3);

-- Outbox: lease do envio em andamento e provedor usado.
ALTER TABLE "outbox_messages" ADD COLUMN "locked_until" TIMESTAMPTZ(3);
ALTER TABLE "outbox_messages" ADD COLUMN "provider" TEXT;
CREATE INDEX "outbox_messages_status_locked_until_idx" ON "outbox_messages" ("status", "locked_until");

-- Destinatários: quem atestou a verificação/consentimento.
ALTER TABLE "recipients" ADD COLUMN "verified_by_id" UUID;
