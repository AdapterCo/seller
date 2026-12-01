import { z } from "zod";
import { parseKeyRing } from "./crypto";

/**
 * Validação de configuração no startup. Mensagens de erro listam apenas nomes de
 * variáveis e o motivo — nunca os valores (que podem ser segredos).
 */
const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

const nodeEnv = z.enum(["development", "test", "production"]).default("development");

const baseSchema = z.object({
  NODE_ENV: nodeEnv,
  TZ: z.string().default("America/Sao_Paulo"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().min(1).refine((v) => /^postgres(ql)?:\/\//.test(v), "deve ser uma URL postgres://"),
  REDIS_URL: z
    .string()
    .refine((v) => /^rediss?:\/\//.test(v), "deve ser uma URL redis://")
    .optional(),
});

export const apiEnvSchema = baseSchema
  .extend({
    APP_URL: z.url(),
    API_HOST: z.string().default("0.0.0.0"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    SESSION_SECRET: z.string().min(32, "deve ter ao menos 32 caracteres"),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(12),
    SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(120),
    COOKIE_SECURE: bool.optional(),
    /** true/false ou número de proxies confiáveis à frente da API (recomendado em produção). */
    TRUST_PROXY: z
      .string()
      .default("false")
      .refine((v) => /^(true|false|\d{1,2})$/.test(v), "use true, false ou o número de proxies")
      .transform((v): boolean | number => (v === "true" ? true : v === "false" ? false : Number(v))),
    TOKEN_ENCRYPTION_KEY: z.string().min(1).refine((v) => {
      try {
        parseKeyRing(v);
        return true;
      } catch {
        return false;
      }
    }, "formato esperado v1:<base64 de 32 bytes>"),
    INVITE_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 14).default(72),
    LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(10),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production") {
      if (!env.REDIS_URL) ctx.addIssue({ code: "custom", path: ["REDIS_URL"], message: "obrigatória em produção" });
      if (!env.APP_URL.startsWith("https://"))
        ctx.addIssue({ code: "custom", path: ["APP_URL"], message: "deve usar https em produção" });
      if (env.COOKIE_SECURE === false)
        ctx.addIssue({ code: "custom", path: ["COOKIE_SECURE"], message: "não pode ser false em produção" });
    }
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export const workerEnvSchema = baseSchema.extend({
  REDIS_URL: z.string().refine((v) => /^rediss?:\/\//.test(v), "deve ser uma URL redis://"),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export class ConfigError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Configuração inválida:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

export function parseEnv<S extends z.ZodType>(schema: S, source: Record<string, string | undefined> = process.env): z.infer<S> {
  // Variáveis vazias são tratadas como ausentes.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== ""));
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    throw new ConfigError(result.error.issues.map((i) => `${i.path.join(".") || "(raiz)"}: ${i.message}`));
  }
  return result.data;
}
