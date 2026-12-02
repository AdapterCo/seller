import { afterAll, describe, expect, it } from "vitest";
import { queueBatchDelivery } from "../src/messages";
import { dispatchOutbox, enqueueMessage, recoverStuckMessages, resolveDelivery } from "../src/outbox";
import { addRecipient, getDb, readyBatch, ScriptedProvider, storage } from "./helpers";

afterAll(async () => {
  await getDb().$disconnect();
});

describe("envio de lote pelo WhatsApp", () => {
  it("etiquetas só para quem tem permissão; resumo do snapshot real; sem duplicar ao repetir", async () => {
    const { env, batchId } = await readyBatch();
    const ops = await addRecipient(env.db, env.tenantId, { labels: true });
    const manager = await addRecipient(env.db, env.tenantId, { labels: false });
    await addRecipient(env.db, env.tenantId, { labels: true, verified: false });

    const first = await queueBatchDelivery(env.db, { tenantId: env.tenantId, batchId });
    const again = await queueBatchDelivery(env.db, { tenantId: env.tenantId, batchId });
    expect(first.created).toBe(5); // ops: resumo+etiquetas+separação; gerente: resumo+separação
    expect(again.created).toBe(0);

    const msgs = await env.db.outboxMessage.findMany({ where: { batchId } });
    const kinds = (id: string) => msgs.filter((m) => m.recipientId === id).map((m) => m.kind).sort();
    expect(kinds(ops.id)).toEqual(["LABELS", "PICKING", "SUMMARY"]);
    expect(kinds(manager.id)).toEqual(["PICKING", "SUMMARY"]);
    const summary = msgs.find((m) => m.recipientId === ops.id && m.kind === "SUMMARY")!.payload as { text: string };
    expect(summary.text).toMatch(/^📦 CENTRAL DE EXPEDIÇÃO — Loja Ação/);
    expect(summary.text).toContain("Pedidos confirmados: 2 | Unidades: 3");
    expect(summary.text).toContain("2x SKU-001 — Suporte preto");
    expect(summary.text).toContain("Arquivos: etiquetas_");

    const provider = new ScriptedProvider();
    const res = await dispatchOutbox({ db: env.db, storage, provider });
    expect(res.sent).toBeGreaterThanOrEqual(5);
    const docs = provider.calls.filter((c) => c.type === "document" && c.fileName?.startsWith("etiquetas_"));
    expect(docs.map((d) => d.to)).toEqual([ops.phoneE164]);
    const sent = await env.db.outboxMessage.findMany({ where: { batchId } });
    expect(sent.every((m) => m.status === "SENT" && m.providerMessageId)).toBe(true);
    expect(await env.db.deliveryAttempt.count({ where: { outbox: { batchId } } })).toBe(5);
  });

  it("destinatário de outra organização ou não verificado é recusado", async () => {
    const { env, batchId } = await readyBatch();
    const other = await readyBatch();
    const foreign = await addRecipient(other.env.db, other.env.tenantId, { labels: true });
    const pending = await addRecipient(env.db, env.tenantId, { verified: false });
    await expect(queueBatchDelivery(env.db, { tenantId: env.tenantId, batchId, recipientIds: [foreign.id, pending.id] })).rejects.toMatchObject({
      code: "NOT_ELIGIBLE",
      details: { recipientIds: [foreign.id, pending.id] },
    });
    await expect(queueBatchDelivery(other.env.db, { tenantId: other.env.tenantId, batchId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lote com envio cancelado após geração exige revisão", async () => {
    const { env, batchId } = await readyBatch();
    await addRecipient(env.db, env.tenantId);
    const item = await env.db.labelBatchItem.findFirstOrThrow({ where: { batchId } });
    await env.db.labelBatchItem.update({ where: { id: item.id }, data: { status: "INVALIDATED", errorCode: "CANCELLED_AFTER_BATCH" } });
    await expect(queueBatchDelivery(env.db, { tenantId: env.tenantId, batchId })).rejects.toMatchObject({ code: "REVIEW_REQUIRED" });
    expect((await queueBatchDelivery(env.db, { tenantId: env.tenantId, batchId, acknowledgeReview: true })).created).toBeGreaterThan(0);
  });
});

describe("outbox: retries, UNKNOWN e permissões", () => {
  async function oneMessage() {
    const { env } = await readyBatch();
    const r = await addRecipient(env.db, env.tenantId, { labels: true });
    const m = await enqueueMessage(env.db, { tenantId: env.tenantId, recipientId: r.id, kind: "SUMMARY", idempotencyKey: `t:${r.id}`, payload: { type: "text", text: "olá" } });
    return { env, r, id: m.id, key: `t:${r.id}` };
  }

  it("falha transitória agenda nova tentativa; depois envia; idempotência na fila", async () => {
    const { env, r, id, key } = await oneMessage();
    expect((await enqueueMessage(env.db, { tenantId: env.tenantId, recipientId: r.id, kind: "SUMMARY", idempotencyKey: `t:${r.id}`, payload: { type: "text", text: "olá" } })).created).toBe(false);
    const provider = new ScriptedProvider();
    provider.scripts.set(key, ["retryable"]);
    await dispatchOutbox({ db: env.db, storage, provider });
    let m = await env.db.outboxMessage.findUniqueOrThrow({ where: { id } });
    expect(m).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(m.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    await dispatchOutbox({ db: env.db, storage, provider, now: () => new Date(Date.now() + 3600_000) });
    m = await env.db.outboxMessage.findUniqueOrThrow({ where: { id } });
    expect(m).toMatchObject({ status: "SENT", attempts: 2 });
  });

  it("tentativas esgotadas → FAILED; erro permanente → FAILED sem retry", async () => {
    const { env, id, key } = await oneMessage();
    await env.db.outboxMessage.update({ where: { id }, data: { maxAttempts: 1 } });
    const provider = new ScriptedProvider();
    provider.scripts.set(key, ["retryable"]);
    await dispatchOutbox({ db: env.db, storage, provider });
    expect((await env.db.outboxMessage.findUniqueOrThrow({ where: { id } })).status).toBe("FAILED");

    const b = await oneMessage();
    const p2 = new ScriptedProvider();
    p2.scripts.set(b.key, ["permanent"]);
    await dispatchOutbox({ db: b.env.db, storage, provider: p2 });
    expect(await b.env.db.outboxMessage.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: "FAILED", attempts: 1 });
  });

  it("timeout ambíguo com provedor sem idempotência vira UNKNOWN e não é reenviado sozinho", async () => {
    const { env, id, key } = await oneMessage();
    const provider = new ScriptedProvider();
    provider.scripts.set(key, ["ambiguous"]);
    await dispatchOutbox({ db: env.db, storage, provider });
    expect((await env.db.outboxMessage.findUniqueOrThrow({ where: { id } })).status).toBe("UNKNOWN");
    await dispatchOutbox({ db: env.db, storage, provider, now: () => new Date(Date.now() + 86400_000) });
    expect(provider.callsFor(key)).toBe(1);
    await resolveDelivery(env.db, env.tenantId, id, "resend");
    await dispatchOutbox({ db: env.db, storage, provider });
    expect((await env.db.outboxMessage.findUniqueOrThrow({ where: { id } })).status).toBe("SENT");
  });

  it("envio interrompido (lease expirado) vira UNKNOWN", async () => {
    const { env, id } = await oneMessage();
    await env.db.outboxMessage.update({ where: { id }, data: { status: "SENDING", lockedUntil: new Date(Date.now() - 1000), attempts: 1 } });
    expect(await recoverStuckMessages(env.db)).toBeGreaterThanOrEqual(1);
    expect((await env.db.outboxMessage.findUniqueOrThrow({ where: { id } })).status).toBe("UNKNOWN");
  });

  it("permissão revogada antes do envio cancela; provedor desabilitado mantém pendente", async () => {
    const { env, r, id } = await oneMessage();
    const off = new ScriptedProvider();
    off.enabled = false;
    const res = await dispatchOutbox({ db: env.db, storage, provider: off });
    expect(res.skippedProviderDisabled).toBe(true);
    expect(await env.db.outboxMessage.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "PENDING", attempts: 0 });

    await env.db.recipient.update({ where: { id: r.id }, data: { status: "DISABLED" } });
    await dispatchOutbox({ db: env.db, storage, provider: new ScriptedProvider() });
    expect((await env.db.outboxMessage.findUniqueOrThrow({ where: { id } })).status).toBe("CANCELLED");
  });

  it("workers concorrentes não enviam a mesma mensagem duas vezes", async () => {
    const { env } = await oneMessage();
    const provider = new ScriptedProvider();
    await Promise.all([dispatchOutbox({ db: env.db, storage, provider }), dispatchOutbox({ db: env.db, storage, provider }), dispatchOutbox({ db: env.db, storage, provider })]);
    const keys = provider.calls.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

it("tenantId limita o despacho à organização da conexão", async () => {
  const a = await readyBatch();
  const b = await readyBatch();
  for (const x of [a, b]) {
    const r = await addRecipient(x.env.db, x.env.tenantId);
    await queueBatchDelivery(x.env.db, { tenantId: x.env.tenantId, batchId: x.batchId, recipientIds: [r.id] });
  }
  const res = await dispatchOutbox({ db: a.env.db, storage, provider: new ScriptedProvider(), tenantId: a.env.tenantId });
  expect(res.sent).toBe(2);
  const left = (tenantId: string) => a.env.db.outboxMessage.count({ where: { tenantId, status: "PENDING" } });
  expect([await left(a.env.tenantId), await left(b.env.tenantId)]).toEqual([0, 2]);
});
