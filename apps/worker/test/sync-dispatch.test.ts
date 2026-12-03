import { createPrisma, type Db } from "@adapter/db";
import { MlApi, MlHttpClient, TokenService } from "@adapter/mercadolivre";
import { FakeMercadoLivre } from "@adapter/mercadolivre/testing";
import { parseKeyRing } from "@adapter/shared/crypto";
import type { SyncAccountJob } from "@adapter/shared/queues";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { dispatchSync, runSyncJob, type JobQueue } from "../src/processors/sync";

let db: Db;
beforeAll(() => {
  db = createPrisma({ connectionString: inject("databaseUrl"), maxConnections: 4 });
});
afterAll(async () => {
  await db.$disconnect();
});

describe("despacho de sincronização", () => {
  it("enfileira uma vez por conta ativa, com organização correta e jobId determinístico", async () => {
    const t1 = await db.tenant.create({ data: { name: "A", slug: `a-${randomUUID()}` } });
    const t2 = await db.tenant.create({ data: { name: "B", slug: `b-${randomUUID()}` } });
    const active1 = await db.marketplaceAccount.create({ data: { tenantId: t1.id, provider: "MERCADOLIVRE", sellerId: "1" } });
    const active2 = await db.marketplaceAccount.create({ data: { tenantId: t2.id, provider: "MERCADOLIVRE", sellerId: "2" } });
    await db.marketplaceAccount.create({ data: { tenantId: t2.id, provider: "MERCADOLIVRE", sellerId: "3", status: "RECONNECT_REQUIRED" } });
    await db.marketplaceAccount.create({ data: { tenantId: t2.id, provider: "MERCADOLIVRE", sellerId: "4", status: "DISCONNECTED" } });

    const added: { data: SyncAccountJob; jobId: string }[] = [];
    const queue: JobQueue = { add: async (_n, data, opts) => void added.push({ data, jobId: opts.jobId }) };
    await dispatchSync(db, queue, "AUTO");
    const mine = added.filter((j) => [active1.id, active2.id].includes(j.data.accountId));
    expect(mine).toEqual(
      expect.arrayContaining([
        { data: { tenantId: t1.id, accountId: active1.id, kind: "AUTO" }, jobId: `sync-auto-${active1.id}` },
        { data: { tenantId: t2.id, accountId: active2.id, kind: "AUTO" }, jobId: `sync-auto-${active2.id}` },
      ]),
    );
    expect(added.some((j) => j.data.tenantId === t2.id && j.data.accountId !== active2.id)).toBe(false);
  });

  it("respeita o intervalo da organização; a reconciliação não espera", async () => {
    const now = Date.now();
    const mk = async (settings: object, secondsAgo: number) => {
      const t = await db.tenant.create({ data: { name: "I", slug: `i-${randomUUID()}`, settings } });
      const acc = await db.marketplaceAccount.create({ data: { tenantId: t.id, provider: "MERCADOLIVRE", sellerId: randomUUID() } });
      await db.syncState.create({ data: { tenantId: t.id, accountId: acc.id, lastAttemptAt: new Date(now - secondsAgo * 1000) } });
      return acc.id;
    };
    const slow = await mk({ pollIntervalSeconds: 600 }, 300);
    const slowDue = await mk({ pollIntervalSeconds: 600 }, 598);
    const fallback = await mk({ pollIntervalSeconds: "inválido" }, 58);
    const fallbackDue = await mk({}, 118);
    const run = async (kind: "AUTO" | "RECONCILE") => {
      const ids: string[] = [];
      await dispatchSync(db, { add: async (_n, data) => void ids.push(data.accountId) }, kind, 120, now);
      return [slow, slowDue, fallback, fallbackDue].filter((id) => ids.includes(id));
    };
    expect(await run("AUTO")).toEqual([slowDue, fallbackDue]);
    expect(await run("RECONCILE")).toEqual([slow, slowDue, fallback, fallbackDue]);
  });

  it("falha transitória lança para o BullMQ refazer; conta inativa encerra sem retry", async () => {
    const fake = new FakeMercadoLivre();
    const ring = parseKeyRing(`v1:${randomBytes(32).toString("base64")}`);
    const http = new MlHttpClient({ baseUrl: "https://api.fixture.test", fetchImpl: fake.fetch, sleep: async () => {} });
    const tokens = new TokenService(db, ring, http, {
      clientId: "x",
      clientSecret: "y",
      redirectUri: "https://x.test/cb",
      authUrl: "https://auth.fixture.test",
      usePkce: true,
    });
    const deps = { db, api: new MlApi(http), tokens, workerId: "w" };
    const tenant = await db.tenant.create({ data: { name: "C", slug: `c-${randomUUID()}` } });
    const acc = await db.marketplaceAccount.create({ data: { tenantId: tenant.id, provider: "MERCADOLIVRE", sellerId: fake.sellerId } });
    const { storeTokens } = await import("@adapter/mercadolivre");
    await storeTokens(db, ring, acc.id, {
      accessToken: fake.accessToken,
      refreshToken: fake.refreshToken,
      expiresAt: new Date(Date.now() + 3600_000),
      scope: null,
      userId: fake.sellerId,
    });

    fake.failNext(/orders\/search/, { status: 503, times: 4 });
    await expect(runSyncJob(deps, { tenantId: tenant.id, accountId: acc.id, kind: "AUTO" })).rejects.toThrow(/nova tentativa/);
    expect((await runSyncJob(deps, { tenantId: tenant.id, accountId: acc.id, kind: "AUTO" })).result).toBe("SUCCEEDED");

    await db.marketplaceAccount.update({ where: { id: acc.id }, data: { status: "RECONNECT_REQUIRED" } });
    expect(await runSyncJob(deps, { tenantId: tenant.id, accountId: acc.id, kind: "AUTO" })).toMatchObject({ result: "ACCOUNT_INACTIVE" });
  });
});

describe("recuperação de lotes", () => {
  it("reenfileira lotes pendentes sem job e com lease expirado; ignora lotes em andamento", async () => {
    const { recoverBatches } = await import("../src/processors/batches");
    const tenant = await db.tenant.create({ data: { name: "R", slug: `r-${randomUUID()}` } });
    const acc = await db.marketplaceAccount.create({ data: { tenantId: tenant.id, provider: "MERCADOLIVRE", sellerId: "R1" } });
    const old = new Date(Date.now() - 5 * 60_000);
    const mk = (status: "PENDING" | "PROCESSING" | "READY", leaseExpiresAt: Date | null) =>
      db.labelBatch.create({ data: { tenantId: tenant.id, accountId: acc.id, status, idempotencyKey: randomUUID(), leaseExpiresAt, updatedAt: old } });
    const pending = await mk("PENDING", null);
    const abandoned = await mk("PROCESSING", new Date(Date.now() - 1000));
    await mk("PROCESSING", new Date(Date.now() + 60_000));
    await mk("READY", null);
    const jobs: string[] = [];
    await recoverBatches(db, { add: async (_n, data, opts) => void jobs.push(`${data.batchId}:${opts.jobId}`) });
    const mine = jobs.filter((j) => j.startsWith(pending.id) || j.startsWith(abandoned.id));
    expect(mine.sort()).toEqual([`${abandoned.id}:batch-${abandoned.id}`, `${pending.id}:batch-${pending.id}`].sort());
    expect(jobs.filter((j) => !mine.includes(j)).every((j) => !j.includes(tenant.id))).toBe(true);
  });
});
