import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { BatchError, confirmPrint, createNormalBatch, createReprintBatch, retryBatch } from "../src/batches";
import { purgeExpiredFiles } from "../src/maintenance";
import { pageSizes } from "../src/pdf";
import { getDb, setupEnv, storage } from "./helpers";

afterAll(async () => {
  await getDb().$disconnect();
});

const key = () => randomUUID();
const labelCalls = (fake: { calls: { path: string; query: URLSearchParams }[] }) =>
  fake.calls.filter((c) => c.path === "/shipment_labels").map((c) => c.query.get("shipment_ids")!.split(",").length);

describe("reserva de envios em lotes", () => {
  it("reserva todos os elegíveis em ordem determinística; ignora Full e não liberados; idempotente", async () => {
    const env = await setupEnv();
    const a = await env.addShipment();
    const b = await env.addShipment();
    await env.addShipment({ applicable: false, fakeType: "fulfillment" });
    await env.addShipment({ state: "WAITING" });
    const k = key();
    const r1 = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: k });
    const r2 = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: k });
    expect(r1.created).toBe(true);
    expect(r2).toEqual({ batchId: r1.batchId, created: false });
    const items = await env.db.labelBatchItem.findMany({ where: { batchId: r1.batchId }, orderBy: { position: "asc" } });
    expect(items.map((i) => i.shipmentId)).toEqual([a.id, b.id]);
    expect(items.every((i) => i.reservationActive)).toBe(true);
    expect((await env.db.shipment.findUniqueOrThrow({ where: { id: a.id } })).labelState).toBe("RESERVED");
    const batch = await env.db.labelBatch.findUniqueOrThrow({ where: { id: r1.batchId } });
    expect(batch.number).toBe(1);
    // Envio já reservado não entra em outro lote normal.
    await expect(createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() })).rejects.toMatchObject({ code: "NOTHING_TO_BATCH" });
  });

  it("dois pedidos no mesmo envio geram uma única etiqueta/item", async () => {
    const env = await setupEnv();
    await env.addShipment({ orders: [[{ sku: "SKU-001", qty: 2 }], [{ sku: "SKU-002", qty: 1 }]] });
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    const items = await env.db.labelBatchItem.findMany({ where: { batchId } });
    expect(items).toHaveLength(1);
    expect((items[0]!.snapshot as { orders: unknown[] }).orders).toHaveLength(2);
  });

  it("criação concorrente não duplica envio em dois lotes", async () => {
    const env = await setupEnv();
    for (let i = 0; i < 5; i++) await env.addShipment();
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() })),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof BatchError)).toBe(true);
    const active = await env.db.labelBatchItem.groupBy({ by: ["shipmentId"], where: { tenantId: env.tenantId, reservationActive: true }, _count: true });
    expect(active.every((g) => g._count === 1)).toBe(true);
    expect(active).toHaveLength(5);
  });

  it("seleção explícita rejeita envio não elegível ou de outra organização", async () => {
    const env = await setupEnv();
    const other = await setupEnv();
    const ok = await env.addShipment();
    const full = await env.addShipment({ applicable: false, fakeType: "fulfillment" });
    const foreign = await other.addShipment();
    await expect(
      createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key(), shipmentIds: [ok.id, full.id, foreign.id] }),
    ).rejects.toMatchObject({ code: "NOT_ELIGIBLE", details: { shipmentIds: [full.id, foreign.id] } });
    expect(await env.db.labelBatch.count({ where: { tenantId: env.tenantId } })).toBe(0);
  });
});

describe("geração de etiquetas e PDF", () => {
  it("modo individual: PDF íntegro 10x15, manifesto completo, separação e estados", async () => {
    const env = await setupEnv();
    for (let i = 0; i < 3; i++) await env.addShipment({ orders: [[{ sku: `SKU-00${i}`, qty: i + 1 }]] });
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    const out = await env.process(batchId);
    expect(out).toMatchObject({ result: "DONE", status: "READY", generated: 3, failed: 0, files: 3 });
    expect(labelCalls(env.fake)).toEqual([1, 1, 1]);

    const files = await env.db.fileArtifact.findMany({ where: { batchId }, orderBy: { kind: "asc" } });
    expect(files.map((f) => f.kind).sort()).toEqual(["LABELS_PDF", "PICKING_CSV", "PICKING_PDF"]);
    const labels = files.find((f) => f.kind === "LABELS_PDF")!;
    expect(labels.fileName).toMatch(/^etiquetas_loja-acao_\d{4}-\d{2}-\d{2}_lote1\.pdf$/);
    const bytes = await storage.read(labels.storageKey);
    expect(labels.pages).toBe(3);
    expect(labels.bytes).toBe(bytes.length);
    const sizes = await pageSizes(bytes);
    expect(sizes.every((s) => Math.abs(s.width - 283.46) < 0.01 && Math.abs(s.height - 425.2) < 0.01)).toBe(true);

    const items = await env.db.labelBatchItem.findMany({ where: { batchId }, orderBy: { position: "asc" } });
    expect(items.map((i) => [i.status, i.pageStart, i.pageCount])).toEqual([["GENERATED", 1, 1], ["GENERATED", 2, 1], ["GENERATED", 3, 1]]);
    const states = await env.db.shipment.findMany({ where: { id: { in: items.map((i) => i.shipmentId) } } });
    expect(states.every((s) => s.labelState === "GENERATED" && s.printStatus === "NOT_CONFIRMED")).toBe(true);
    const csv = (await storage.read(files.find((f) => f.kind === "PICKING_CSV")!.storageKey)).toString("utf8");
    expect(csv).toContain("TOTAL;;;;6;");
  });

  it("modo em blocos: 120 envios em chamadas 50/50/20 com associação 1 página por envio", async () => {
    const env = await setupEnv();
    for (let i = 0; i < 120; i++) await env.addShipment();
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    const out = await env.process(batchId, { fetchMode: "chunk", chunkSize: 50 });
    expect(out).toMatchObject({ status: "READY", generated: 120 });
    expect(labelCalls(env.fake)).toEqual([50, 50, 20]);
    const pdf = await env.db.fileArtifact.findFirstOrThrow({ where: { batchId, kind: "LABELS_PDF" } });
    expect(pdf.pages).toBe(120);
    const items = await env.db.labelBatchItem.findMany({ where: { batchId }, orderBy: { position: "asc" } });
    expect(items.map((i) => i.pageStart)).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
  }, 120_000);

  it("modo em blocos com páginas extras (nota fiscal) cai para download individual rastreável", async () => {
    const env = await setupEnv();
    for (let i = 0; i < 3; i++) await env.addShipment();
    env.fake.labelExtraPage = true;
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    const out = await env.process(batchId, { fetchMode: "chunk" });
    expect(out).toMatchObject({ status: "READY", generated: 3 });
    expect(labelCalls(env.fake)).toEqual([3, 1, 1, 1]);
    const items = await env.db.labelBatchItem.findMany({ where: { batchId }, orderBy: { position: "asc" } });
    expect(items.map((i) => [i.pageStart, i.pageCount])).toEqual([[1, 2], [3, 2], [5, 2]]);
  });

  it("falha parcial: lote PARTIAL preserva sucessos; retry refaz só o pendente sem duplicar", async () => {
    const env = await setupEnv();
    const s = [await env.addShipment(), await env.addShipment(), await env.addShipment()];
    env.fake.labelFailIds.add(s[1]!.externalId);
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    const first = await env.process(batchId);
    expect(first).toMatchObject({ status: "PARTIAL", generated: 2, failed: 1 });
    const failedItem = await env.db.labelBatchItem.findFirstOrThrow({ where: { batchId, status: "FAILED" } });
    expect(failedItem.shipmentId).toBe(s[1]!.id);
    expect(failedItem.reservationActive).toBe(true);
    expect((await env.db.shipment.findUniqueOrThrow({ where: { id: s[1]!.id } })).labelState).toBe("FAILED");
    const firstPdf = await env.db.fileArtifact.findFirstOrThrow({ where: { batchId, kind: "LABELS_PDF", deletedAt: null } });
    expect(firstPdf.pages).toBe(2);

    env.fake.labelFailIds.clear();
    env.fake.calls.length = 0;
    await retryBatch(env.db, env.tenantId, batchId);
    const second = await env.process(batchId);
    expect(second).toMatchObject({ status: "READY", generated: 3, failed: 0 });
    expect(env.fake.calls.filter((c) => c.path === "/shipment_labels").map((c) => c.query.get("shipment_ids"))).toEqual([s[1]!.externalId]);
    const live = await env.db.fileArtifact.findMany({ where: { batchId, kind: "LABELS_PDF", deletedAt: null } });
    expect(live).toHaveLength(1);
    expect(live[0]!.pages).toBe(3);
    expect(await storage.size(firstPdf.storageKey)).toBeNull();
    await expect(retryBatch(env.db, env.tenantId, batchId)).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("revalida antes de gerar: envio cancelado na API é invalidado e libera a reserva", async () => {
    const env = await setupEnv();
    const ok = await env.addShipment();
    const cancelled = await env.addShipment();
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    env.fake.addShipment(cancelled.externalId, { status: "cancelled", substatus: null });
    const out = await env.process(batchId);
    expect(out).toMatchObject({ status: "READY", generated: 1, invalidated: 1 });
    const item = await env.db.labelBatchItem.findFirstOrThrow({ where: { batchId, shipmentId: cancelled.id } });
    expect(item).toMatchObject({ status: "INVALIDATED", reservationActive: false });
    expect(labelCalls(env.fake)).toEqual([1]);
    void ok;
  });

  it("lease impede processamento simultâneo do mesmo lote", async () => {
    const env = await setupEnv();
    await env.addShipment();
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    env.fake.latencyMs = 50;
    const [a, b] = await Promise.all([env.process(batchId, {}, "w1"), env.process(batchId, {}, "w2")]);
    expect([a.result, b.result].sort()).toEqual(["DONE", "SKIPPED_LOCKED"]);
  });

  it("reimpressão reutiliza etiqueta armazenada, não reserva e não altera o lote original", async () => {
    const env = await setupEnv();
    await env.addShipment();
    await env.addShipment();
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    await env.process(batchId);
    env.fake.calls.length = 0;
    const user = await env.db.user.create({ data: { email: `r-${randomUUID()}@example.test`, name: "R", passwordHash: "x" } });
    const reprint = await createReprintBatch(env.db, { tenantId: env.tenantId, sourceBatchId: batchId, reason: "Impressora atolou", userId: user.id, idempotencyKey: key() });
    const out = await env.process(reprint.batchId);
    expect(out).toMatchObject({ status: "READY", generated: 2 });
    expect(env.fake.calls.filter((c) => c.path === "/shipment_labels")).toHaveLength(0);
    const rb = await env.db.labelBatch.findUniqueOrThrow({ where: { id: reprint.batchId }, include: { items: true } });
    expect(rb).toMatchObject({ kind: "REPRINT", reprintOfId: batchId, reprintReason: "Impressora atolou" });
    expect(rb.items.every((i) => !i.reservationActive)).toBe(true);
    const pdf = await env.db.fileArtifact.findFirstOrThrow({ where: { batchId: reprint.batchId, kind: "PICKING_PDF" } });
    expect(pdf.fileName).toContain("lote2");
  });

  it("confirmação manual de impressão marca somente envios com etiqueta gerada", async () => {
    const env = await setupEnv();
    const s = await env.addShipment();
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    await env.process(batchId);
    const user = await env.db.user.create({ data: { email: `c-${randomUUID()}@example.test`, name: "C", passwordHash: "x" } });
    expect(await confirmPrint(env.db, env.tenantId, batchId, user.id)).toBe(1);
    expect(await env.db.shipment.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ printStatus: "CONFIRMED", printConfirmedById: user.id });
    const other = await setupEnv();
    await expect(confirmPrint(env.db, other.tenantId, batchId, user.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("retenção remove arquivos expirados do storage e mantém metadados", async () => {
    const env = await setupEnv();
    await env.addShipment();
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    await env.process(batchId, { retentionDays: 0 });
    const files = await env.db.fileArtifact.findMany({ where: { batchId } });
    const item = await env.db.labelBatchItem.findFirstOrThrow({ where: { batchId } });
    const res = await purgeExpiredFiles(env.db, storage, new Date(Date.now() + 1000));
    expect(res.files).toBeGreaterThanOrEqual(3);
    for (const f of files) {
      expect(await storage.size(f.storageKey)).toBeNull();
      expect((await env.db.fileArtifact.findUniqueOrThrow({ where: { id: f.id } })).deletedAt).not.toBeNull();
    }
    expect(await storage.size(item.labelStorageKey!)).toBeNull();
    expect((await env.db.labelBatchItem.findUniqueOrThrow({ where: { id: item.id } })).labelStorageKey).toBeNull();
  });
});

describe("etiqueta corrompida vinda da API", () => {
  it("marca somente o item como falho (INVALID_PDF) sem derrubar o lote", async () => {
    const env = await setupEnv();
    const bad = await env.addShipment();
    await env.addShipment();
    env.fake.labelOverride.set(bad.externalId, Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 9 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF"));
    const { batchId } = await createNormalBatch(env.db, { tenantId: env.tenantId, accountId: env.accountId, userId: null, idempotencyKey: key() });
    const out = await env.process(batchId);
    expect(out).toMatchObject({ status: "PARTIAL", generated: 1, failed: 1 });
    expect(await env.db.labelBatchItem.findFirstOrThrow({ where: { batchId, shipmentId: bad.id } })).toMatchObject({ status: "FAILED", errorCode: "INVALID_PDF" });
  });
});
