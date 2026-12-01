import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { apiEnvSchema, ConfigError, parseEnv } from "../src/env";
import { can } from "../src/roles";

const valid = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://u:p@postgres:5432/db",
  REDIS_URL: "redis://redis:6379",
  APP_URL: "https://seller.example.test",
  SESSION_SECRET: "s".repeat(40),
  TOKEN_ENCRYPTION_KEY: `v1:${randomBytes(32).toString("base64")}`,
};

describe("parseEnv", () => {
  it("aceita configuração válida e aplica defaults", () => {
    const env = parseEnv(apiEnvSchema, valid);
    expect(env.API_PORT).toBe(3000);
    expect(env.TZ).toBe("America/Sao_Paulo");
  });

  it("interpreta TRUST_PROXY como booleano ou número de saltos", () => {
    expect(parseEnv(apiEnvSchema, valid).TRUST_PROXY).toBe(false);
    expect(parseEnv(apiEnvSchema, { ...valid, TRUST_PROXY: "2" }).TRUST_PROXY).toBe(2);
    expect(parseEnv(apiEnvSchema, { ...valid, TRUST_PROXY: "true" }).TRUST_PROXY).toBe(true);
    expect(() => parseEnv(apiEnvSchema, { ...valid, TRUST_PROXY: "talvez" })).toThrow(ConfigError);
  });

  it("exige REDIS_URL e https em produção", () => {
    try {
      parseEnv(apiEnvSchema, { ...valid, REDIS_URL: "", APP_URL: "http://x.test" });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const msg = (e as Error).message;
      expect(msg).toContain("REDIS_URL");
      expect(msg).toContain("APP_URL");
    }
  });

  it("não vaza valores de segredos na mensagem de erro", () => {
    const secret = "segredo-curto";
    try {
      parseEnv(apiEnvSchema, { ...valid, SESSION_SECRET: secret, TOKEN_ENCRYPTION_KEY: "v1:invalida" });
      expect.unreachable();
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toContain("SESSION_SECRET");
      expect(msg).toContain("TOKEN_ENCRYPTION_KEY");
      expect(msg).not.toContain(secret);
      expect(msg).not.toContain("invalida");
    }
  });
});

describe("papéis", () => {
  it("VIEWER não acessa etiquetas", () => {
    expect(can("VIEWER", "labels:read")).toBe(false);
    expect(can("OPERATOR", "labels:reprint")).toBe(true);
    expect(can("OPERATOR", "members:manage")).toBe(false);
    expect(can("OWNER", "members:manage")).toBe(true);
  });
});
