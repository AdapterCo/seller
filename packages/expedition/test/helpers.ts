import { createPrisma, type Db } from "@adapter/db";
import { MlApi, MlHttpClient, storeTokens, TokenService } from "@adapter/mercadolivre";
import { FakeMercadoLivre } from "@adapter/mercadolivre/testing";
import { parseKeyRing } from "@adapter/shared/crypto";
import { LocalStorage } from "@adapter/storage";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inject } from "vitest";
import { processBatch, type GenerateConfig } from "../src/generate";

let db: Db | undefined;
export const getDb = () => (db ??= createPrisma({ connectionString: inject("databaseUrl"), maxConnections: 10 }));
export const storage = new LocalStorage(mkdtempSync(join(tmpdir(), "as-exp-")));
const ring = parseKeyRing(`v1:${randomBytes(32).toString("base64")}`);
let seq = 0;

/** Ambiente fictício: organização, conta conectada ao simulador e helpers de envios elegíveis. */
export async function setupEnv() {
  const db = getDb();
  const fake = new FakeMercadoLivre();
  fake.sellerId = String(200000000 + Math.floor(Math.random() * 1e8));
  const tenant = await db.tenant.create({ data: { name: "Loja Fixture", slug: `exp-${randomUUID()}` } });
  const account = await db.marketplaceAccount.create({ data: { tenantId: tenant.id, provider: "MERCADOLIVRE", sellerId: fake.sellerId, nickname: "Loja Ação" } });
  await storeTokens(db, ring, account.id, { accessToken: fake.accessToken, refreshToken: fake.refreshToken, expiresAt: new Date(Date.now() + 3600_000), scope: null, userId: fake.sellerId });
  const http = new MlHttpClient({ baseUrl: "https://api.fixture.test", fetchImpl: fake.fetch, sleep: async () => {} });
  const tokens = new TokenService(db, ring, http, { clientId: "x", clientSecret: "y", redirectUri: "https://x.test/cb", authUrl: "https://a.test", usePkce: true });
  const api = new MlApi(http);

  /** Cria envio elegível com 1+ pedidos (pack) e itens; espelha no simulador como ready_to_print. */
  async function addShipment(opts: { orders?: { sku?: string | null; itemId?: string; variationId?: string | null; title?: string; qty?: number; variationLabel?: string | null }[][]; state?: "ELIGIBLE" | "WAITING"; applicable?: boolean; fakeType?: string } = {}) {
    const shipmentExt = String(30_000_000_000 + ++seq);
    const shipment = await db.shipment.create({
      data: {
        tenantId: tenant.id,
        accountId: account.id,
        externalId: shipmentExt,
        status: "ready_to_ship",
        substatus: "ready_to_print",
        logisticType: opts.fakeType ?? "drop_off",
        mode: "me2",
        labelApplicable: opts.applicable ?? true,
        labelState: opts.state ?? "ELIGIBLE",
        dateCreated: new Date(Date.now() - 3600_000 + seq),
      },
    });
    for (const orderItems of opts.orders ?? [[{ sku: "SKU-001", qty: 1 }]]) {
      const order = await db.order.create({
        data: {
          tenantId: tenant.id,
          accountId: account.id,
          externalId: String(40_000_000_000 + ++seq),
          status: "paid",
          currency: "BRL",
          totalAmount: "10.00",
          dateCreated: new Date(),
          items: {
            create: orderItems.map((i, idx) => ({
              lineKey: `${i.itemId ?? `MLB${i.sku ?? "X"}`}|${i.variationId ?? "-"}#${idx}`,
              itemId: i.itemId ?? `MLB${i.sku ?? "X"}`,
              variationId: i.variationId ?? null,
              sku: i.sku === undefined ? "SKU-001" : i.sku,
              title: i.title ?? `Produto ${i.sku ?? i.itemId}`,
              variationLabel: i.variationLabel ?? null,
              quantity: i.qty ?? 1,
              unitPrice: "10.00",
            })),
          },
        },
      });
      await db.orderShipment.create({ data: { tenantId: tenant.id, orderId: order.id, shipmentId: shipment.id } });
      fake.addOrder({ id: order.externalId, shipmentId: shipmentExt, lastUpdated: new Date().toISOString(), items: [{ itemId: "MLB1", qty: 1, price: "10" }] });
    }
    fake.addShipment(shipmentExt, { type: opts.fakeType ?? "drop_off" });
    return shipment;
  }

  const process = (batchId: string, config: Partial<GenerateConfig> = {}, workerId = "w1") =>
    processBatch({ db, storage, api, tokens, workerId, config: { timeZone: "America/Sao_Paulo", ...config } }, { tenantId: tenant.id, batchId });

  return { db, fake, tenantId: tenant.id, accountId: account.id, addShipment, process };
}
