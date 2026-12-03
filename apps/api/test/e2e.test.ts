/**
 * E2E (§16): conectar conta (simulador, OAuth real do app), importar vendas, selecionar envios, gerar
 * PDF, baixar, enviar via provedor mock, confirmar impressão e consultar histórico — tudo pela API,
 * com os mesmos serviços usados pelo worker. Também verifica que nenhum segredo aparece nos logs
 * (configuração de log de produção, nível trace).
 * Dados 100% fictícios (FakeMercadoLivre).
 */
import { processBatch } from "@adapter/expedition";
import { syncAccount } from "@adapter/mercadolivre";
import { FakeMercadoLivre } from "@adapter/mercadolivre/testing";
import { dispatchOutbox } from "@adapter/notifications";
import type { SyncAccountJob } from "@adapter/shared/queues";
import { LocalStorage } from "@adapter/storage";
import { createWhatsAppProvider, type MockWhatsAppProvider } from "@adapter/whatsapp";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_ORIGIN, PASSWORD, createTestApp, login, seedTenant, type TestContext } from "./helpers";

const ML_ENV = {
  ML_CLIENT_ID: "fixture-app",
  ML_CLIENT_SECRET: "fixture-client-secret-e2e",
  ML_REDIRECT_URI: `${APP_ORIGIN}/api/v1/oauth/mercadolivre/callback`,
  ML_API_URL: "https://api.fixture.test",
  ML_AUTH_URL: "https://auth.fixture.test/authorization",
  LOG_LEVEL: "trace",
};

const logs: string[] = [];
const jobs: SyncAccountJob[] = [];
const batchJobs: string[] = [];
let ctx: TestContext;
let fake: FakeMercadoLivre;
let whatsapp: MockWhatsAppProvider;

beforeAll(async () => {
  fake = new FakeMercadoLivre();
  whatsapp = createWhatsAppProvider({ NODE_ENV: "test", WHATSAPP_PROVIDER: "mock" }) as MockWhatsAppProvider;
  ctx = await createTestApp(ML_ENV, {
    mlFetch: fake.fetch,
    storage: new LocalStorage(mkdtempSync(join(tmpdir(), "as-e2e-"))),
    whatsapp,
    syncQueue: { add: async (_n, data, opts) => (jobs.push(data), { id: opts.jobId }), remove: async () => undefined },
    batchQueue: { add: async (_n, data) => void batchJobs.push(data.batchId) },
    logStream: { write: (msg) => void logs.push(msg) },
  });
});
afterAll(async () => {
  await ctx.close();
});

describe("E2E: da conexão ao histórico", () => {
  it("conecta, importa, gera lote, baixa, envia, confirma impressão e consulta histórico sem vazar segredos", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);

    // Vendas fictícias no simulador: pack com 2 pedidos no mesmo envio, envio simples e um Full.
    // Segundos atrás: com 1 hora, o teste falhava entre 0h e 1h (as vendas caíam em "ontem").
    const at = new Date(Date.now() - 5_000).toISOString();
    fake.addShipment("41000000001");
    fake.addShipment("41000000002");
    fake.addShipment("41000000003", { type: "fulfillment" });
    fake.addOrder({ id: "2000000001", packId: "3000000001", shipmentId: "41000000001", lastUpdated: at, total: "39.80", items: [{ itemId: "MLB100", sku: "SKU-E2E-1", title: "Suporte articulado", qty: 2, price: "19.90" }] });
    fake.addOrder({ id: "2000000002", packId: "3000000001", shipmentId: "41000000001", lastUpdated: at, total: "15.00", items: [{ itemId: "MLB200", variationId: "9", sku: null, title: "Cabo", qty: 1, price: "15.00" }] });
    fake.addOrder({ id: "2000000003", shipmentId: "41000000002", lastUpdated: at, total: "19.90", items: [{ itemId: "MLB100", sku: "SKU-E2E-1", title: "Suporte articulado", qty: 1, price: "19.90" }] });
    fake.addOrder({ id: "2000000004", shipmentId: "41000000003", lastUpdated: at, total: "50.00", items: [{ itemId: "MLB300", sku: "SKU-FULL", title: "Produto Full", qty: 1, price: "50.00" }] });

    // 1. Conectar conta via OAuth (state + PKCE) e importar.
    const connect = await owner.request({ method: "POST", url: "/api/v1/accounts/mercadolivre/connect" });
    const state = new URL(connect.json().authorizationUrl).searchParams.get("state")!;
    const cb = await ctx.app.inject({ method: "GET", url: `/api/v1/oauth/mercadolivre/callback?code=fixture-code&state=${state}`, headers: { cookie: owner.cookie } });
    expect(new URL(String(cb.headers.location)).searchParams.get("resultado")).toBe("conectada");
    const job = jobs.at(-1)!;
    const sync = await syncAccount({ db: ctx.db, api: ctx.app.ml!.api, tokens: ctx.app.ml!.tokens, workerId: "e2e" }, job);
    expect(sync.result).toBe("SUCCEEDED");

    const orders = (await owner.request({ method: "GET", url: "/api/v1/orders" })).json().items;
    expect(orders).toHaveLength(4);
    const summary = (await owner.request({ method: "GET", url: `/api/v1/shipments/summary?accountId=${job.accountId}` })).json();
    expect(summary).toMatchObject({ eligible: 2, notApplicable: 1 });
    const dash = (await owner.request({ method: "GET", url: "/api/v1/dashboard/summary" })).json();
    expect(dash.sales).toMatchObject({ orders: 4, units: 5, fullOrders: 1 });
    expect(dash.lastSyncAt).not.toBeNull();

    // 2. Selecionar envios e gerar lote (idempotente) → processamento pelo serviço do worker.
    const eligible = (await owner.request({ method: "GET", url: "/api/v1/shipments?labelState=ELIGIBLE" })).json().items.map((s: { id: string }) => s.id);
    expect(eligible).toHaveLength(2);
    const key = randomUUID();
    const created = await owner.request({ method: "POST", url: "/api/v1/batches", headers: { "idempotency-key": key }, payload: { accountId: job.accountId, shipmentIds: eligible } });
    expect(created.statusCode).toBe(202);
    const { batchId } = created.json();
    const again = await owner.request({ method: "POST", url: "/api/v1/batches", headers: { "idempotency-key": key }, payload: { accountId: job.accountId, shipmentIds: eligible } });
    expect(again.json()).toMatchObject({ batchId, created: false });
    await processBatch({ db: ctx.db, storage: ctx.app.storage, api: ctx.app.ml!.api, tokens: ctx.app.ml!.tokens, workerId: "e2e" }, { tenantId: t.tenantId, batchId });

    const batch = (await owner.request({ method: "GET", url: `/api/v1/batches/${batchId}` })).json();
    expect(batch.status).toBe("READY");
    expect(batch.items).toHaveLength(2);
    const pdf = batch.files.find((f: { kind: string }) => f.kind === "LABELS_PDF");
    const csv = batch.files.find((f: { kind: string }) => f.kind === "PICKING_CSV");

    // 3. Baixar etiquetas (PDF íntegro) e lista de separação (agrupada por SKU).
    const dlPdf = await owner.request({ method: "GET", url: `/api/v1/files/${pdf.id}/download` });
    expect(dlPdf.statusCode).toBe(200);
    expect(dlPdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    const dlCsv = (await owner.request({ method: "GET", url: `/api/v1/files/${csv.id}/download` })).body;
    expect(dlCsv).toContain("SKU-E2E-1;Suporte articulado;;MLB100;3;");
    expect(dlCsv).not.toContain("SKU-FULL");

    // 4. Enviar via provedor mock para destinatário verificado com permissão de etiquetas.
    const recipient = (await owner.request({ method: "POST", url: "/api/v1/recipients", payload: { name: "Expedição E2E", phone: "(11) 98765-4321", canReceiveLabels: true } })).json();
    await owner.request({ method: "POST", url: `/api/v1/recipients/${recipient.id}/verify`, payload: { consentNote: "Responsável autorizou por escrito (teste E2E)" } });
    const send = await owner.request({ method: "POST", url: `/api/v1/batches/${batchId}/send`, payload: {} });
    expect(send.statusCode).toBe(202);
    expect(send.json().messages).toBe(3); // resumo + separação + etiquetas
    const dispatched = await dispatchOutbox({ db: ctx.db, storage: ctx.app.storage, provider: whatsapp });
    expect(dispatched.sent).toBe(3);
    expect(whatsapp.sent.map((m) => m.to)).toEqual(Array(3).fill("+5511987654321"));
    // Repetir o envio não duplica mensagens.
    expect((await owner.request({ method: "POST", url: `/api/v1/batches/${batchId}/send`, payload: {} })).json().created).toBe(0);

    // 5. Confirmar impressão.
    const confirm = await owner.request({ method: "POST", url: `/api/v1/batches/${batchId}/confirm-print`, payload: {} });
    expect(confirm.json()).toEqual({ confirmed: 2 });

    // 6. Histórico: entregas, lotes, relatório e auditoria.
    const deliveries = (await owner.request({ method: "GET", url: "/api/v1/deliveries" })).json().items;
    expect(deliveries.filter((d: { status: string }) => d.status === "SENT")).toHaveLength(3);
    const batches = (await owner.request({ method: "GET", url: "/api/v1/batches" })).json().items;
    expect(batches[0]).toMatchObject({ id: batchId, status: "READY" });
    const report = (await owner.request({ method: "GET", url: "/api/v1/reports/sales" })).json();
    expect(report.labels).toMatchObject({ printConfirmed: 2, notApplicable: 1, available: 0 });
    const actions = new Set((await owner.request({ method: "GET", url: "/api/v1/audit?limit=100" })).json().items.map((a: { action: string }) => a.action));
    for (const a of ["auth.login", "account.connect_started", "batch.create", "file.download", "recipient.verify", "batch.send_whatsapp", "batch.confirm_print"]) {
      expect(actions, a).toContain(a);
    }

    // 7. Nenhum segredo nos logs (nível trace, configuração de produção).
    const text = logs.join("");
    expect(logs.length).toBeGreaterThan(20);
    const sessionToken = owner.cookie.split("=")[1]!;
    const secrets = {
      password: PASSWORD,
      sessionToken,
      csrf: owner.csrf,
      accessToken: fake.accessToken,
      refreshToken: fake.refreshToken,
      clientSecret: ML_ENV.ML_CLIENT_SECRET,
      oauthState: state,
      sessionSecret: ctx.app.config.env.SESSION_SECRET,
      encryptionKey: ctx.app.config.env.TOKEN_ENCRYPTION_KEY.split(":")[1]!,
      phone: "987654321",
    };
    for (const [name, value] of Object.entries(secrets)) {
      expect(text.includes(value), `segredo "${name}" apareceu nos logs`).toBe(false);
    }
  });
});
