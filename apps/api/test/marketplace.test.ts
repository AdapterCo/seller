import { FakeMercadoLivre } from "@adapter/mercadolivre/testing";
import type { SyncAccountJob } from "@adapter/shared/queues";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SyncQueue } from "../src/marketplace/ml";
import { APP_ORIGIN, addUser, createTestApp, login, seedTenant, type Client, type TestContext } from "./helpers";

const ML_ENV = {
  ML_CLIENT_ID: "fixture-app",
  ML_CLIENT_SECRET: "fixture-secret",
  ML_REDIRECT_URI: `${APP_ORIGIN}/api/v1/oauth/mercadolivre/callback`,
  ML_API_URL: "https://api.fixture.test",
  ML_AUTH_URL: "https://auth.fixture.test/authorization",
};

class FakeQueue implements SyncQueue {
  jobs: { name: string; data: SyncAccountJob; jobId: string }[] = [];
  removed: string[] = [];
  async add(name: string, data: SyncAccountJob, opts: { jobId: string }) {
    this.jobs.push({ name, data, jobId: opts.jobId });
    return { id: opts.jobId };
  }
  async remove(jobId: string) {
    this.removed.push(jobId);
  }
}

let ctx: TestContext;
let fake: FakeMercadoLivre;
let queue: FakeQueue;

beforeAll(async () => {
  fake = new FakeMercadoLivre();
  queue = new FakeQueue();
  ctx = await createTestApp(ML_ENV, { mlFetch: fake.fetch, syncQueue: queue });
});
afterAll(async () => {
  await ctx.close();
});

async function startConnect(client: Client) {
  const res = await client.request({ method: "POST", url: "/api/v1/accounts/mercadolivre/connect" });
  expect(res.statusCode).toBe(200);
  const url = new URL(res.json().authorizationUrl);
  return { url, state: url.searchParams.get("state")! };
}

const callback = (client: { cookie: string } | null, query: string) =>
  ctx.app.inject({ method: "GET", url: `/api/v1/oauth/mercadolivre/callback?${query}`, headers: client ? { cookie: client.cookie } : {} });

const resultOf = (res: { headers: Record<string, unknown> }) => new URL(String(res.headers.location)).searchParams.get("resultado");

describe("conexão OAuth Mercado Livre", () => {
  it("fluxo completo: state + PKCE, tokens cifrados, conta criada e sincronização enfileirada", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const { url, state } = await startConnect(owner);
    expect(url.origin + url.pathname).toBe("https://auth.fixture.test/authorization");
    expect(url.searchParams.get("redirect_uri")).toBe(ML_ENV.ML_REDIRECT_URI);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const stored = await ctx.db.oAuthState.findFirstOrThrow({ where: { tenantId: t.tenantId } });
    expect(stored.stateHash).not.toBe(state);

    const res = await callback(owner, `code=fixture-code&state=${state}`);
    expect(res.statusCode).toBe(303);
    expect(resultOf(res)).toBe("conectada");
    expect(res.headers["cache-control"]).toBe("no-store");

    const token = fake.calls.findLast((c) => c.path === "/oauth/token");
    expect(token).toBeTruthy();
    const account = await ctx.db.marketplaceAccount.findFirstOrThrow({ where: { tenantId: t.tenantId } });
    expect(account).toMatchObject({ sellerId: fake.sellerId, nickname: "LOJA_FICTICIA", status: "ACTIVE" });
    expect(account.accessTokenEnc).not.toContain("APP_USR");
    expect(queue.jobs.at(-1)).toMatchObject({ data: { tenantId: t.tenantId, accountId: account.id, kind: "AUTO" } });

    const list = await owner.request({ method: "GET", url: "/api/v1/accounts" });
    expect(list.json().items).toHaveLength(1);
    expect(list.body).not.toMatch(/APP_USR|TG-|Enc/);

    // state de uso único
    const again = await callback(owner, `code=fixture-code&state=${state}`);
    expect(resultOf(again)).toBe("estado_invalido");
  });

  it("rejeita state de outra sessão, expirado, ausente ou sem sessão", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const other = await login(ctx.app, t.owner.email); // outra sessão do mesmo usuário
    const { state } = await startConnect(owner);
    expect(resultOf(await callback(other, `code=fixture-code&state=${state}`))).toBe("estado_invalido");
    expect(resultOf(await callback(null, `code=fixture-code&state=${state}`))).toBe("sessao_expirada");
    expect(resultOf(await callback(owner, `code=fixture-code`))).toBe("estado_invalido");

    const s2 = await startConnect(owner);
    await ctx.db.oAuthState.updateMany({ where: { tenantId: t.tenantId, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(resultOf(await callback(owner, `code=fixture-code&state=${s2.state}`))).toBe("estado_invalido");
    expect(await ctx.db.marketplaceAccount.count({ where: { tenantId: t.tenantId } })).toBe(0);
  });

  it("usuário que nega a autorização e código inválido", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const a = await startConnect(owner);
    expect(resultOf(await callback(owner, `error=access_denied&state=${a.state}`))).toBe("autorizacao_negada");
    const b = await startConnect(owner);
    expect(resultOf(await callback(owner, `code=codigo-errado&state=${b.state}`))).toBe("codigo_invalido");
  });

  it("reconexão reativa conta que exigia nova autorização", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const first = await startConnect(owner);
    await callback(owner, `code=fixture-code&state=${first.state}`);
    await ctx.db.marketplaceAccount.updateMany({ where: { tenantId: t.tenantId }, data: { status: "RECONNECT_REQUIRED" } });
    const second = await startConnect(owner);
    const res = await callback(owner, `code=fixture-code&state=${second.state}`);
    expect(resultOf(res)).toBe("reconectada");
    const accounts = await ctx.db.marketplaceAccount.findMany({ where: { tenantId: t.tenantId } });
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.status).toBe("ACTIVE");
  });

  it("somente OWNER conecta contas; OPERATOR sincroniza; VIEWER apenas consulta", async () => {
    const t = await seedTenant(ctx.db);
    const operator = await login(ctx.app, (await addUser(ctx.db, t.tenantId, "OPERATOR")).email);
    const viewer = await login(ctx.app, (await addUser(ctx.db, t.tenantId, "VIEWER")).email);
    expect((await operator.request({ method: "POST", url: "/api/v1/accounts/mercadolivre/connect" })).statusCode).toBe(403);
    expect((await viewer.request({ method: "POST", url: "/api/v1/accounts/mercadolivre/connect" })).statusCode).toBe(403);
    expect((await viewer.request({ method: "GET", url: "/api/v1/accounts" })).statusCode).toBe(200);

    const account = await ctx.db.marketplaceAccount.create({ data: { tenantId: t.tenantId, provider: "MERCADOLIVRE", sellerId: "999" } });
    expect((await viewer.request({ method: "POST", url: `/api/v1/accounts/${account.id}/sync`, payload: {} })).statusCode).toBe(403);
    const sync = await operator.request({ method: "POST", url: `/api/v1/accounts/${account.id}/sync`, payload: { kind: "RECONCILE" } });
    expect(sync.statusCode).toBe(202);
    expect(sync.json().jobId).toBe(`sync-reconcile-${account.id}`);
  });
});

describe("contas e vendas: isolamento e desconexão", () => {
  it("IDs de outra organização retornam 404 em sincronizar, desconectar e filtros", async () => {
    const a = await seedTenant(ctx.db);
    const b = await seedTenant(ctx.db);
    const ownerA = await login(ctx.app, a.owner.email);
    const accB = await ctx.db.marketplaceAccount.create({ data: { tenantId: b.tenantId, provider: "MERCADOLIVRE", sellerId: "B-1" } });
    expect((await ownerA.request({ method: "POST", url: `/api/v1/accounts/${accB.id}/sync`, payload: {} })).statusCode).toBe(404);
    expect((await ownerA.request({ method: "DELETE", url: `/api/v1/accounts/${accB.id}` })).statusCode).toBe(404);
    expect((await ownerA.request({ method: "GET", url: `/api/v1/orders?accountId=${accB.id}` })).statusCode).toBe(404);
    expect((await ownerA.request({ method: "GET", url: `/api/v1/shipments?accountId=${accB.id}` })).statusCode).toBe(404);
    expect((await ctx.db.marketplaceAccount.findUniqueOrThrow({ where: { id: accB.id } })).status).toBe("ACTIVE");
  });

  it("desconectar descarta tokens, remove jobs e bloqueia nova sincronização", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const { state } = await startConnect(owner);
    await callback(owner, `code=fixture-code&state=${state}`);
    const account = await ctx.db.marketplaceAccount.findFirstOrThrow({ where: { tenantId: t.tenantId } });
    const del = await owner.request({ method: "DELETE", url: `/api/v1/accounts/${account.id}` });
    expect(del.statusCode).toBe(204);
    const after = await ctx.db.marketplaceAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(after).toMatchObject({ status: "DISCONNECTED", accessTokenEnc: null, refreshTokenEnc: null });
    expect(queue.removed).toEqual(expect.arrayContaining([`sync-auto-${account.id}`, `sync-reconcile-${account.id}`]));
    expect((await owner.request({ method: "POST", url: `/api/v1/accounts/${account.id}/sync`, payload: {} })).statusCode).toBe(409);
  });

  it("lista vendas com período no fuso da organização, busca por SKU e valores decimais", async () => {
    const t = await seedTenant(ctx.db);
    const other = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const acc = await ctx.db.marketplaceAccount.create({ data: { tenantId: t.tenantId, provider: "MERCADOLIVRE", sellerId: "S-1" } });
    const accOther = await ctx.db.marketplaceAccount.create({ data: { tenantId: other.tenantId, provider: "MERCADOLIVRE", sellerId: "S-2" } });
    const mk = (tenantId: string, accountId: string, externalId: string, dateCreated: string, sku: string) =>
      ctx.db.order.create({
        data: {
          tenantId,
          accountId,
          externalId,
          status: "paid",
          currency: "BRL",
          totalAmount: "29.90",
          dateCreated: new Date(dateCreated),
          items: { create: { lineKey: `${sku}|-`, itemId: "MLB1", sku, title: "Suporte", quantity: 3, unitPrice: "9.97" } },
        },
      });
    // 01/12 00:30 em São Paulo = 03:30 UTC; 30/11 23:30 local = 02:30 UTC do dia 01.
    await mk(t.tenantId, acc.id, "1001", "2026-12-01T03:30:00Z", "SKU-001");
    await mk(t.tenantId, acc.id, "1002", "2026-12-01T02:30:00Z", "SKU-002");
    await mk(other.tenantId, accOther.id, "1003", "2026-12-01T12:00:00Z", "SKU-001");

    const day = await owner.request({ method: "GET", url: "/api/v1/orders?from=2026-12-01&to=2026-12-01" });
    expect(day.json().items.map((o: { externalId: string }) => o.externalId)).toEqual(["1001"]);
    expect(day.json().items[0]).toMatchObject({ totalAmount: "29.90", items: [{ quantity: 3, unitPrice: "9.97" }] });

    const bySku = await owner.request({ method: "GET", url: "/api/v1/orders?q=sku-002" });
    expect(bySku.json().items.map((o: { externalId: string }) => o.externalId)).toEqual(["1002"]);

    const all = await owner.request({ method: "GET", url: "/api/v1/orders" });
    expect(all.json().items).toHaveLength(2);
    expect((await owner.request({ method: "GET", url: "/api/v1/orders?from=2026-13-01" })).statusCode).toBe(400);
  });

  it("sem credenciais do Mercado Livre a conexão responde 503 explicando a pendência", async () => {
    const bare = await createTestApp();
    try {
      const t = await seedTenant(bare.db);
      const owner = await login(bare.app, t.owner.email);
      const res = await owner.request({ method: "POST", url: "/api/v1/accounts/mercadolivre/connect" });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.message).toContain("não configurada");
      const list = await owner.request({ method: "GET", url: "/api/v1/accounts" });
      expect(list.json().integrationConfigured).toBe(false);
    } finally {
      await bare.close();
    }
  });
});
