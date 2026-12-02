import { afterAll, describe, expect, it } from "vitest";
import { AccountUnavailableError, ReconnectRequiredError } from "../src/tokens";
import { ago, getDb, setupAccount } from "./helpers";

afterAll(async () => {
  await getDb().$disconnect();
});

describe("tokens OAuth", () => {
  it("persiste tokens cifrados (nunca em claro)", async () => {
    const env = await setupAccount();
    const acc = await env.db.marketplaceAccount.findUniqueOrThrow({ where: { id: env.accountId } });
    expect(acc.accessTokenEnc).not.toContain("APP_USR");
    expect(acc.refreshTokenEnc).not.toContain("TG-");
    expect(await env.tokens.getAccessToken(env.tenantId, env.accountId)).toBe(env.fake.accessToken);
  });

  it("renovação concorrente chama o refresh uma única vez e grava o par rotacionado", async () => {
    const env = await setupAccount({ expiresInMs: 60_000 });
    env.fake.refreshDelayMs = 150;
    const tokens = await Promise.all(Array.from({ length: 5 }, () => env.tokens.getAccessToken(env.tenantId, env.accountId)));
    expect(env.fake.refreshCount).toBe(1);
    expect(new Set(tokens)).toEqual(new Set(["APP_USR-fixture-2"]));
    const acc = await env.db.marketplaceAccount.findUniqueOrThrow({ where: { id: env.accountId } });
    expect(acc.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 5 * 3600_000);
    // Próxima renovação usa o refresh token rotacionado.
    await env.db.marketplaceAccount.update({ where: { id: env.accountId }, data: { tokenExpiresAt: new Date() } });
    expect(await env.tokens.getAccessToken(env.tenantId, env.accountId)).toBe("APP_USR-fixture-3");
  });

  it("token de outra organização não é fornecido", async () => {
    const a = await setupAccount();
    const b = await setupAccount();
    await expect(a.tokens.getAccessToken(b.tenantId, a.accountId)).rejects.toBeInstanceOf(AccountUnavailableError);
  });

  it("invalid_grant marca reconexão necessária, audita e interrompe retries", async () => {
    const env = await setupAccount({ expiresInMs: 1000 });
    env.fake.revoked = true;
    await expect(env.tokens.getAccessToken(env.tenantId, env.accountId)).rejects.toBeInstanceOf(ReconnectRequiredError);
    const acc = await env.db.marketplaceAccount.findUniqueOrThrow({ where: { id: env.accountId } });
    expect(acc.status).toBe("RECONNECT_REQUIRED");
    expect(await env.db.auditLog.count({ where: { action: "account.reconnect_required", targetId: env.accountId } })).toBe(1);

    const calls = env.fake.count(/oauth\/token/);
    await expect(env.tokens.getAccessToken(env.tenantId, env.accountId)).rejects.toBeInstanceOf(AccountUnavailableError);
    expect(env.fake.count(/oauth\/token/)).toBe(calls);
    expect(await env.sync()).toMatchObject({ result: "ACCOUNT_INACTIVE", status: "RECONNECT_REQUIRED" });
  });

  it("401 durante a sincronização renova uma vez e repete", async () => {
    const env = await setupAccount();
    env.fake.addOrder({ id: "7700000001", lastUpdated: ago(5), items: [{ itemId: "MLB1", qty: 1, price: "1.00" }] });
    // Token revogado do lado da API antes de expirar localmente.
    env.fake.accessToken = "APP_USR-rotacionado-externamente";
    const res = await env.sync();
    expect(res.result).toBe("SUCCEEDED");
    expect(env.fake.refreshCount).toBe(1);
  });

  it("refresh revogado durante a sincronização encerra com reconexão necessária", async () => {
    const env = await setupAccount();
    env.fake.addOrder({ id: "7800000001", lastUpdated: ago(5), items: [{ itemId: "MLB1", qty: 1, price: "1.00" }] });
    env.fake.accessToken = "outro";
    env.fake.refreshToken = "outro-refresh";
    const res = await env.sync();
    expect(res.result).toBe("RECONNECT_REQUIRED");
    const run = await env.db.syncRun.findFirstOrThrow({ where: { accountId: env.accountId } });
    expect(run.errorCode).toBe("RECONNECT_REQUIRED");
  });
});
