import type { Db } from "@adapter/db";
import { createNormalBatch } from "@adapter/expedition";
import { WhatsAppError, type SendResult, type WhatsAppProvider } from "@adapter/whatsapp";
import { randomUUID } from "node:crypto";
import { setupEnv } from "../../expedition/test/helpers";

export { getDb, setupEnv, storage } from "../../expedition/test/helpers";

let phoneSeq = 0;
export async function addRecipient(db: Db, tenantId: string, opts: { labels?: boolean; reports?: boolean; verified?: boolean } = {}) {
  return db.recipient.create({
    data: {
      tenantId,
      name: `Dest ${++phoneSeq}`,
      phoneE164: `+55119${String(10000000 + phoneSeq).slice(-8)}`,
      canReceiveLabels: opts.labels ?? false,
      canReceiveReports: opts.reports ?? true,
      status: opts.verified === false ? "PENDING_VERIFICATION" : "VERIFIED",
      verifiedAt: opts.verified === false ? null : new Date(),
    },
  });
}

/** Provedor de teste com comportamento roteirizado por chamada. */
export class ScriptedProvider implements WhatsAppProvider {
  readonly name = "scripted";
  enabled = true;
  readonly disabledReason = null;
  supportsIdempotency = false;
  maxDocumentBytes = 10 * 1024 * 1024;
  readonly calls: { type: string; to: string; key: string; fileName?: string; text?: string }[] = [];
  /** Roteiro por chave idempotente (o despacho é global: outras mensagens seguem normais). */
  readonly scripts = new Map<string, ("ok" | "retryable" | "permanent" | "ambiguous")[]>();
  callsFor(key: string) {
    return this.calls.filter((c) => c.key === key).length;
  }

  private next(key: string): SendResult {
    const step = this.scripts.get(key)?.shift() ?? "ok";
    if (step === "ok") return { providerMessageId: `p-${randomUUID()}`, status: "accepted", providerStatus: "accepted" };
    throw new WhatsAppError(step, `FIXTURE_${step.toUpperCase()}`, "falha simulada");
  }
  async sendText(i: { to: string; text: string; idempotencyKey: string }) {
    this.calls.push({ type: "text", to: i.to, key: i.idempotencyKey, text: i.text });
    return this.next(i.idempotencyKey);
  }
  async sendDocument(i: { to: string; fileName: string; idempotencyKey: string }) {
    this.calls.push({ type: "document", to: i.to, key: i.idempotencyKey, fileName: i.fileName });
    return this.next(i.idempotencyKey);
  }
  async healthCheck() {
    return { ok: true, detail: "fixture" };
  }
}

/** Organização com lote pronto (2 envios) via simulador. */
export async function readyBatch() {
  const env = await setupEnv();
  await env.addShipment({ orders: [[{ sku: "SKU-001", title: "Suporte preto", qty: 2 }]] });
  await env.addShipment({ orders: [[{ sku: "SKU-002", title: "Suporte branco", qty: 1 }]] });
  const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: randomUUID() });
  await env.process(batchId);
  return { env, batchId };
}
