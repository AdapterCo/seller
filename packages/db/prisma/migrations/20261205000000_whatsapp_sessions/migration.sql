-- Conexão do WhatsApp (Baileys): uma por organização. QR e chaves sempre cifrados.
CREATE TYPE "WhatsAppSessionStatus" AS ENUM ('DISCONNECTED', 'CONNECTING', 'QR', 'CONNECTED');

CREATE TABLE "whatsapp_sessions" (
    "tenant_id" UUID NOT NULL,
    "wanted" BOOLEAN NOT NULL DEFAULT false,
    "status" "WhatsAppSessionStatus" NOT NULL DEFAULT 'DISCONNECTED',
    "phone" TEXT,
    "qr_enc" TEXT,
    "qr_expires_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "connected_at" TIMESTAMPTZ(3),
    "locked_by" TEXT,
    "locked_until" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "whatsapp_sessions_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT "whatsapp_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "whatsapp_auth_keys" (
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "value_enc" TEXT NOT NULL,
    CONSTRAINT "whatsapp_auth_keys_pkey" PRIMARY KEY ("tenant_id", "key"),
    CONSTRAINT "whatsapp_auth_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
