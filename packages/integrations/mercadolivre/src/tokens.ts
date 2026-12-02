import type { Db } from "@adapter/db";
import { decryptSecret, encryptSecret, type KeyRing } from "@adapter/shared/crypto";
import type { TokenSet } from "@adapter/shared/marketplace";
import type { MlHttpClient } from "./http";
import { InvalidGrantError, refreshAccessToken, type MlOAuthConfig } from "./oauth";

export class AccountUnavailableError extends Error {
  readonly status: string;
  constructor(status: string) {
    super(`Conta indisponível para sincronização (${status})`);
    this.name = "AccountUnavailableError";
    this.status = status;
  }
}

export class ReconnectRequiredError extends Error {
  constructor() {
    super("Reconexão da conta Mercado Livre necessária");
    this.name = "ReconnectRequiredError";
  }
}

const aad = (accountId: string, kind: "access" | "refresh") => `marketplace_account:${accountId}:${kind}`;

/** Cifra e persiste tokens (AES-256-GCM, AAD vinculado à conta). */
export async function storeTokens(db: Pick<Db, "marketplaceAccount">, ring: KeyRing, accountId: string, tokens: TokenSet) {
  await db.marketplaceAccount.update({
    where: { id: accountId },
    data: {
      accessTokenEnc: encryptSecret(ring, tokens.accessToken, aad(accountId, "access")),
      refreshTokenEnc: encryptSecret(ring, tokens.refreshToken, aad(accountId, "refresh")),
      tokenExpiresAt: tokens.expiresAt,
      scopes: tokens.scope,
      lastRefreshAt: new Date(),
      status: "ACTIVE",
      statusReason: null,
    },
  });
}

export interface TokenServiceOptions {
  /** Renova quando faltar menos que isto para expirar. */
  refreshMarginMs?: number;
  onReconnectRequired?: (account: { id: string; tenantId: string }) => Promise<void>;
}

/**
 * Fornece access tokens válidos. Renovação serializada por conta com advisory lock
 * transacional no Postgres (funciona entre processos API/worker): como o refresh_token é de
 * uso único, duas renovações concorrentes invalidariam a conta. Após obter o lock, o estado
 * é relido — quem chegou depois reutiliza o token já renovado.
 */
export class TokenService {
  private readonly margin: number;

  constructor(
    private readonly db: Db,
    private readonly ring: KeyRing,
    private readonly http: MlHttpClient,
    private readonly oauth: MlOAuthConfig,
    private readonly options: TokenServiceOptions = {},
  ) {
    this.margin = options.refreshMarginMs ?? 5 * 60_000;
  }

  /**
   * @param rejectedToken token que acabou de receber 401: força renovação, a menos que
   * outro processo já o tenha substituído.
   */
  async getAccessToken(tenantId: string, accountId: string, rejectedToken?: string): Promise<string> {
    const account = await this.db.marketplaceAccount.findFirst({ where: { id: accountId, tenantId } });
    if (!account) throw new AccountUnavailableError("NOT_FOUND");
    if (account.status !== "ACTIVE" || !account.accessTokenEnc || !account.refreshTokenEnc) {
      throw new AccountUnavailableError(account.status);
    }
    const current = decryptSecret(this.ring, account.accessTokenEnc, aad(accountId, "access"));
    const fresh = account.tokenExpiresAt && account.tokenExpiresAt.getTime() - Date.now() > this.margin;
    if (fresh && current !== rejectedToken) return current;
    return this.refreshLocked(tenantId, accountId, rejectedToken);
  }

  private async refreshLocked(tenantId: string, accountId: string, rejectedToken?: string): Promise<string> {
    const result = await this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ml-refresh:${accountId}`}))`;
        const acc = await tx.marketplaceAccount.findFirst({ where: { id: accountId, tenantId } });
        if (!acc || acc.status !== "ACTIVE" || !acc.accessTokenEnc || !acc.refreshTokenEnc) {
          return { kind: "unavailable" as const, status: acc?.status ?? "NOT_FOUND" };
        }
        const access = decryptSecret(this.ring, acc.accessTokenEnc, aad(accountId, "access"));
        const fresh = acc.tokenExpiresAt && acc.tokenExpiresAt.getTime() - Date.now() > this.margin;
        if (fresh && access !== rejectedToken) return { kind: "ok" as const, token: access };

        const refresh = decryptSecret(this.ring, acc.refreshTokenEnc, aad(accountId, "refresh"));
        try {
          const tokens = await refreshAccessToken(this.http, this.oauth, refresh);
          // Persistência atômica do par rotacionado dentro da mesma transação do lock.
          await storeTokens(tx, this.ring, accountId, tokens);
          return { kind: "ok" as const, token: tokens.accessToken };
        } catch (err) {
          if (err instanceof InvalidGrantError) return { kind: "invalid_grant" as const };
          throw err;
        }
      },
      { timeout: 60_000, maxWait: 30_000 },
    );

    if (result.kind === "ok") return result.token;
    if (result.kind === "unavailable") throw new AccountUnavailableError(result.status);

    // invalid_grant: interrompe retries e exige reconexão manual (fora da transação revertida).
    await this.db.marketplaceAccount.update({
      where: { id: accountId },
      data: { status: "RECONNECT_REQUIRED", statusReason: "Autorização expirada ou revogada no Mercado Livre" },
    });
    await this.db.auditLog.create({
      data: { tenantId, action: "account.reconnect_required", targetType: "marketplace_account", targetId: accountId },
    });
    await this.options.onReconnectRequired?.({ id: accountId, tenantId });
    throw new ReconnectRequiredError();
  }
}
