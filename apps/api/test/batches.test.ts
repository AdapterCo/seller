import { processBatch } from "@adapter/expedition";
import { storeTokens } from "@adapter/mercadolivre";
import { FakeMercadoLivre } from "@adapter/mercadolivre/testing";
import { LocalStorage } from "@adapter/storage";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_ORIGIN, addUser, createTestApp, login, seedTenant, type Client, type TestContext } from "./helpers";

const ML_ENV = {
  ML_CLIENT_ID: "fixture-app",
  ML_CLIENT_SECRET: "fixture-secret",
  ML_REDIRECT_URI: `${APP_ORIGIN}/api/v1/oauth/mercadolivre/callback`,
  ML_API_URL: "https://api.fixture.test",
};

let ctx: TestContext;
let fake: FakeMercadoLivre;
const enqueued: string[] = [];
let seq = 0;

beforeAll(async () => {
  fake = new FakeMercadoLivre();
  ctx = await createTestApp(ML_ENV, {
    mlFetch: fake.fetch,
    storage: new LocalStorage(mkdtempSync(join(tmpdir(), "as-api-files-"))),
    batchQueue: { add: async (_n, data) => void enqueued.push(data.batchId) },
  });
});
afterAll(async () => {
  await ctx.close();
});

async function setup() {
  const t = await seedTenant(ctx.db);
  const account = await ctx.db.marketplaceAccount.create({ data: { tenantId: t.tenantId, provider: "MERCADOLIVRE", sellerId: fake.sellerId, nickname: "Loja Fixture" } });
  await storeTokens(ctx.db, ctx.app.config.keyRing, account.id, {
    accessToken: fake.accessToken,
    refreshToken: fake.refreshToken,
    expiresAt: new Date(Date.now() + 3600_000),
    scope: null,
    userId: fake.sellerId,
  });
  const shipments = [];
  for (let i = 0; i < 2; i++) {
    const ext = String(50_000_000_000 + ++seq);
    const s = await ctx.db.shipment.create({
      data: { tenantId: t.tenantId, accountId: account.id, externalId: ext, status: "ready_to_ship", substatus: "ready_to_print", logisticType: "drop_off", mode: "me2", labelState: "ELIGIBLE" },
    });
    const o = await ctx.db.order.create({
      data: {
        tenantId: t.tenantId,
        accountId: account.id,
        externalId: String(60_000_000_000 + seq),
        status: "paid",
        currency: "BRL",
        totalAmount: "10.00",
        dateCreated: new Date(),
        items: { create: { lineKey: "MLB1|-", itemId: "MLB1", sku: "SKU-001", title: "Suporte", quantity: 2, unitPrice: "5.00" } },
      },
    });
    await ctx.db.orderShipment.create({ data: { tenantId: t.tenantId, orderId: o.id, shipmentId: s.id } });
    fake.addShipment(ext);
    shipments.push(s);
  }
  const owner = await login(ctx.app, t.owner.email);
  return { t, account, shipments, owner };
}

const runWorker = (tenantId: string, batchId: string) =>
  processBatch({ db: ctx.db, storage: ctx.app.storage, api: ctx.app.ml!.api, tokens: ctx.app.ml!.tokens, workerId: "test" }, { tenantId, batchId });

const createBatch = (c: Client, accountId: string, key = randomUUID(), body: object = {}) =>
  c.request({ method: "POST", url: "/api/v1/batches", headers: { "idempotency-key": key }, payload: { accountId, ...body } });

describe("lotes de etiquetas via API", () => {
  it("fluxo: criar (202, idempotente) → processar → detalhar → baixar PDF/CSV → confirmar impressão", async () => {
    const { t, account, owner } = await setup();
    const key = randomUUID();
    const res = await createBatch(owner, account.id, key);
    expect(res.statusCode).toBe(202);
    const { batchId, created, queued } = res.json();
    expect(created).toBe(true);
    expect(queued).toBe(true);
    expect(enqueued).toContain(batchId);
    expect((await createBatch(owner, account.id, key)).json()).toMatchObject({ batchId, created: false });

    expect(await runWorker(t.tenantId, batchId)).toMatchObject({ status: "READY", generated: 2 });

    const detail = (await owner.request({ method: "GET", url: `/api/v1/batches/${batchId}` })).json();
    expect(detail).toMatchObject({ status: "READY", number: 1, counts: { generated: 2, failed: 0 } });
    expect(detail.items.map((i: { pageStart: number }) => i.pageStart)).toEqual([1, 2]);
    const pdfFile = detail.files.find((f: { kind: string }) => f.kind === "LABELS_PDF");
    const csvFile = detail.files.find((f: { kind: string }) => f.kind === "PICKING_CSV");

    const dl = await owner.request({ method: "GET", url: `/api/v1/files/${pdfFile.id}/download` });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-type"]).toBe("application/pdf");
    expect(dl.headers["cache-control"]).toBe("no-store");
    expect(String(dl.headers["content-disposition"])).toContain(`filename="${pdfFile.fileName}"`);
    expect(dl.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    const csv = await owner.request({ method: "GET", url: `/api/v1/files/${csvFile.id}/download` });
    expect(csv.body).toContain("SKU-001");
    expect(await ctx.db.auditLog.count({ where: { tenantId: t.tenantId, action: "file.download" } })).toBe(2);

    const picking = (await owner.request({ method: "GET", url: `/api/v1/batches/${batchId}/picking` })).json();
    expect(picking).toMatchObject({ totalUnits: 4, totalShipments: 2, totalOrders: 2 });
    expect(picking.lines).toHaveLength(1);
    expect(picking.lines[0]).toMatchObject({ sku: "SKU-001", units: 4 });
    expect(picking.lines[0].shipments).toHaveLength(2);

    const list = async (qs: string) => (await owner.request({ method: "GET", url: `/api/v1/batches?${qs}` })).json().items;
    expect((await list("from=2020-01-01&to=2020-01-02")).length).toBe(0);
    expect((await list("from=2020-01-01&to=2999-01-01"))[0]).toMatchObject({ id: batchId, origin: "MANUAL" });

    const confirm = await owner.request({ method: "POST", url: `/api/v1/batches/${batchId}/confirm-print`, payload: {} });
    expect(confirm.json()).toEqual({ confirmed: 2 });
    const summary = (await owner.request({ method: "GET", url: `/api/v1/shipments/summary?accountId=${account.id}` })).json();
    expect(summary).toMatchObject({ generated: 2, printConfirmed: 2, eligible: 0, batchesToday: 1 });
  });

  it("envios com produtos, busca e vários estados; detalhe do pedido", async () => {
    const { t, shipments, owner } = await setup();
    const other = await setup();
    const get = async (url: string) => (await owner.request({ method: "GET", url: `/api/v1${url}` })).json();
    const all = await get("/shipments?labelState=ELIGIBLE,WAITING&q=sku-001");
    expect(all.items).toHaveLength(2);
    expect(all.items[0]).toMatchObject({ units: 2, products: [{ sku: "SKU-001", title: "Suporte", quantity: 2 }] });
    expect((await get(`/shipments?q=${shipments[0]!.externalId}`)).items).toHaveLength(1);
    expect((await get("/shipments?q=%25")).items).toHaveLength(0);
    expect((await owner.request({ method: "GET", url: "/api/v1/shipments?labelState=ERRADO" })).statusCode).toBe(400);

    const order = await ctx.db.order.findFirstOrThrow({ where: { tenantId: t.tenantId } });
    expect(await get(`/orders/${order.id}`)).toMatchObject({ externalId: order.externalId, accountName: "Loja Fixture", batches: [] });
    expect((await get("/orders?logistic=seller")).items).toHaveLength(2);
    expect((await get("/orders?logistic=full")).items).toHaveLength(0);
    const foreign = await ctx.db.order.findFirstOrThrow({ where: { tenantId: other.t.tenantId } });
    expect((await owner.request({ method: "GET", url: `/api/v1/orders/${foreign.id}` })).statusCode).toBe(404);
  });

  it("exige Idempotency-Key, reprint com motivo e permissões por papel", async () => {
    const { t, account, owner } = await setup();
    expect((await owner.request({ method: "POST", url: "/api/v1/batches", payload: { accountId: account.id } })).statusCode).toBe(400);
    const { batchId } = (await createBatch(owner, account.id)).json();
    await runWorker(t.tenantId, batchId);

    const viewer = await login(ctx.app, (await addUser(ctx.db, t.tenantId, "VIEWER")).email);
    const operator = await login(ctx.app, (await addUser(ctx.db, t.tenantId, "OPERATOR")).email);
    const detail = (await viewer.request({ method: "GET", url: `/api/v1/batches/${batchId}` })).json();
    const labels = detail.files.find((f: { kind: string }) => f.kind === "LABELS_PDF");
    const picking = detail.files.find((f: { kind: string }) => f.kind === "PICKING_PDF");
    expect(labels.canDownload).toBe(false);
    expect((await viewer.request({ method: "GET", url: `/api/v1/files/${labels.id}/download` })).statusCode).toBe(403);
    expect((await viewer.request({ method: "GET", url: `/api/v1/files/${picking.id}/download` })).statusCode).toBe(200);
    expect((await createBatch(viewer, account.id)).statusCode).toBe(403);

    const noReason = await operator.request({ method: "POST", url: `/api/v1/batches/${batchId}/reprint`, headers: { "idempotency-key": randomUUID() }, payload: { reason: "x" } });
    expect(noReason.statusCode).toBe(400);
    const reprint = await operator.request({
      method: "POST",
      url: `/api/v1/batches/${batchId}/reprint`,
      headers: { "idempotency-key": randomUUID() },
      payload: { reason: "Etiqueta danificada na impressão" },
    });
    expect(reprint.statusCode).toBe(202);
    const audit = await ctx.db.auditLog.findFirstOrThrow({ where: { tenantId: t.tenantId, action: "batch.reprint" } });
    expect(audit.metadata).toMatchObject({ reason: "Etiqueta danificada na impressão", sourceBatchId: batchId });
    void owner;
  });

  it("isolamento: lotes e arquivos de outra organização respondem 404", async () => {
    const a = await setup();
    const b = await setup();
    const { batchId } = (await createBatch(b.owner, b.account.id)).json();
    await runWorker(b.t.tenantId, batchId);
    const fileB = await ctx.db.fileArtifact.findFirstOrThrow({ where: { batchId } });
    expect((await a.owner.request({ method: "GET", url: `/api/v1/batches/${batchId}` })).statusCode).toBe(404);
    expect((await a.owner.request({ method: "GET", url: `/api/v1/files/${fileB.id}/download` })).statusCode).toBe(404);
    expect((await a.owner.request({ method: "POST", url: `/api/v1/batches/${batchId}/confirm-print`, payload: {} })).statusCode).toBe(404);
    expect(
      (await a.owner.request({ method: "POST", url: `/api/v1/batches/${batchId}/reprint`, headers: { "idempotency-key": randomUUID() }, payload: { reason: "tentativa cruzada" } })).statusCode,
    ).toBe(404);
    expect((await createBatch(a.owner, b.account.id)).statusCode).toBe(404);
    expect((await createBatch(a.owner, a.account.id, randomUUID(), { shipmentIds: [b.shipments[0]!.id] })).statusCode).toBe(409);
    const listA = (await a.owner.request({ method: "GET", url: "/api/v1/batches" })).json();
    expect(listA.items.some((x: { id: string }) => x.id === batchId)).toBe(false);
  });

  it("arquivo expirado responde 410", async () => {
    const { t, account, owner } = await setup();
    const { batchId } = (await createBatch(owner, account.id)).json();
    await runWorker(t.tenantId, batchId);
    const file = await ctx.db.fileArtifact.findFirstOrThrow({ where: { batchId, kind: "PICKING_PDF" } });
    await ctx.db.fileArtifact.update({ where: { id: file.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await owner.request({ method: "GET", url: `/api/v1/files/${file.id}/download` })).statusCode).toBe(410);
  });
});
