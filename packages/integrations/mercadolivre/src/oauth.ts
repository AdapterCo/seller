import type { TokenSet } from "@adapter/shared/marketplace";
import { createHash, randomBytes } from "node:crypto";
import { MlApiError, type MlHttpClient } from "./http";

/**
 * OAuth 2.0 Authorization Code do Mercado Livre (contrato validado em
 * developers.mercadolivre.com.br/pt_br/autenticacao-e-autorizacao, 2026-12-01):
 * - autorização: https://auth.mercadolivre.com.br/authorization (response_type, client_id,
 *   redirect_uri exato, state; code_challenge/code_challenge_method=S256 quando o app tem PKCE —
 *   se habilitado no app, passa a ser obrigatório);
 * - token: POST https://api.mercadolibre.com/oauth/token (form-urlencoded);
 * - access_token expira em 6 h; refresh_token é de uso único, rotacionado a cada renovação,
 *   válido por 6 meses; falhas retornam invalid_grant.
 */
export interface MlOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authUrl: string;
  usePkce: boolean;
}

export class InvalidGrantError extends Error {
  constructor() {
    super("Autorização do Mercado Livre inválida, expirada ou revogada (invalid_grant)");
    this.name = "InvalidGrantError";
  }
}

export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url"); // 64 caracteres (43–128 permitido)
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function buildAuthorizationUrl(cfg: MlOAuthConfig, state: string, codeChallenge?: string): string {
  const url = new URL(cfg.authUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", cfg.clientId);
  url.searchParams.set("redirect_uri", cfg.redirectUri);
  url.searchParams.set("state", state);
  if (codeChallenge) {
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
  }
  return url.toString();
}

function toTokenSet(raw: unknown, now: number): TokenSet {
  const r = raw as Record<string, unknown> | null;
  const access = r?.access_token;
  const refresh = r?.refresh_token;
  const expiresIn = Number(r?.expires_in);
  const userId = r?.user_id;
  if (typeof access !== "string" || typeof refresh !== "string" || !Number.isFinite(expiresIn) || userId === undefined) {
    throw new MlApiError(200, "INVALID_TOKEN_RESPONSE", "/oauth/token", false);
  }
  return {
    accessToken: access,
    refreshToken: refresh,
    expiresAt: new Date(now + expiresIn * 1000),
    scope: typeof r?.scope === "string" ? r.scope : null,
    userId: String(userId),
  };
}

async function tokenRequest(http: MlHttpClient, form: Record<string, string | undefined>): Promise<TokenSet> {
  const started = Date.now();
  try {
    return toTokenSet(await http.request("POST", "/oauth/token", { form }), started);
  } catch (err) {
    if (err instanceof MlApiError && err.code === "invalid_grant") throw new InvalidGrantError();
    throw err;
  }
}

export function exchangeCode(http: MlHttpClient, cfg: MlOAuthConfig, code: string, codeVerifier?: string): Promise<TokenSet> {
  return tokenRequest(http, {
    grant_type: "authorization_code",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code,
    redirect_uri: cfg.redirectUri,
    code_verifier: codeVerifier,
  });
}

export function refreshAccessToken(http: MlHttpClient, cfg: MlOAuthConfig, refreshToken: string): Promise<TokenSet> {
  return tokenRequest(http, {
    grant_type: "refresh_token",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    refresh_token: refreshToken,
  });
}
