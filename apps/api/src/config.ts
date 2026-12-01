import { parseKeyRing, type KeyRing } from "@adapter/shared/crypto";
import { apiEnvSchema, parseEnv, type ApiEnv } from "@adapter/shared/env";

export interface ApiConfig {
  env: ApiEnv;
  keyRing: KeyRing;
  isProd: boolean;
  /** Origem pública (esquema+host+porta) usada para validar Origin/Referer e CORS. */
  appOrigin: string;
  cookieSecure: boolean;
  sessionCookieName: string;
}

export function loadApiConfig(source: Record<string, string | undefined> = process.env): ApiConfig {
  const env = parseEnv(apiEnvSchema, source);
  const isProd = env.NODE_ENV === "production";
  const appOrigin = new URL(env.APP_URL).origin;
  const cookieSecure = env.COOKIE_SECURE ?? appOrigin.startsWith("https://");
  return {
    env,
    keyRing: parseKeyRing(env.TOKEN_ENCRYPTION_KEY),
    isProd,
    appOrigin,
    cookieSecure,
    // Prefixo __Host- exige Secure, Path=/ e ausência de Domain: impede sobrescrita por subdomínios.
    sessionCookieName: cookieSecure ? "__Host-as_session" : "as_session",
  };
}
