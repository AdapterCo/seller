import { createPrisma, type Db } from "@adapter/db";
import { parseKeyRing } from "@adapter/shared/crypto";
import { randomBytes, randomUUID } from "node:crypto";
import { inject } from "vitest";
import { MlApi } from "../src/api";
import { MlHttpClient } from "../src/http";
import type { MlOAuthConfig } from "../src/oauth";
import { syncAccount, type SyncConfig } from "../src/sync";
import { storeTokens, TokenService } from "../src/tokens";
import { FakeMercadoLivre } from "./fake-ml";

export const ring = parseKeyRing(`v1:${randomBytes(32).toString("base64")}`);
export const oauthCfg: MlOAuthConfig = {
  clientId: "fixture-app",
  clientSecret: "fixture-secret",
  redirectUri: "https://app.fixture.test/api/v1/oauth/mercadolivre/callback",
  authUrl: "https://auth.fixture.test/authorization",
  usePkce: true,
};

let db: Db | undefined;
export function getDb(): Db {
  db ??= createPrisma({ connectionString: inject("databaseUrl"), maxConnections: 10 });
  return db;
}

export interface Env {
  db: Db;
  fake: FakeMercadoLivre;
  tenantId: string;
  accountId: string;
  tokens: TokenService;
  api: MlApi;
  sync(kind?: "AUTO" | "RECONCILE", config?: Partial<SyncConfig>, workerId?: string): ReturnType<typeof syncAccount>;
}

/** Organização + conta conectada (tokens fictícios cifrados) apontando para o simulador. */
export async function setupAccount(opts: { expiresInMs?: number; now?: () => Date } = {}): Promise<Env> {
  const db = getDb();
  const fake = new FakeMercadoLivre();
  fake.sellerId = String(100000000 + Math.floor(Math.random() * 1e8));
  const tenant = await db.tenant.create({ data: { name: "Loja Fixture", slug: `fx-${randomUUID()}` } });
  const account = await db.marketplaceAccount.create({
    data: { tenantId: tenant.id, provider: "MERCADOLIVRE", sellerId: fake.sellerId, nickname: "LOJA_FICTICIA" },
  });
  await storeTokens(db, ring, account.id, {
    accessToken: fake.accessToken,
    refreshToken: fake.refreshToken,
    expiresAt: new Date(Date.now() + (opts.expiresInMs ?? 6 * 3600_000)),
    scope: "offline_access read write",
    userId: fake.sellerId,
  });
  const http = new MlHttpClient({ baseUrl: "https://api.fixture.test", fetchImpl: fake.fetch, sleep: async () => {}, timeoutMs: 200 });
  const tokens = new TokenService(db, ring, http, oauthCfg);
  const api = new MlApi(http);
  return {
    db,
    fake,
    tenantId: tenant.id,
    accountId: account.id,
    tokens,
    api,
    sync: (kind = "AUTO", config = {}, workerId = "test-worker") =>
      syncAccount(
        { db, api, tokens, workerId, config: { pageSize: 50, ...config }, now: opts.now },
        { tenantId: tenant.id, accountId: account.id, kind },
      ),
  };
}

/** Data ISO (fuso -03:00) a `minutesAgo` minutos do instante atual. */
export function ago(minutesAgo: number): string {
  return new Date(Date.now() - minutesAgo * 60_000).toISOString();
}
