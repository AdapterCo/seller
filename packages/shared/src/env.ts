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

const tokenKey = z
  .string()
  .min(1)
  .refine((v) => {
    try {
      parseKeyRing(v);
      return true;
    } catch {
      return false;
    }
  }, "formato esperado v1:<base64 de 32 bytes>");

/** Integração Mercado Livre: opcional até as credenciais do DevCenter serem fornecidas. */
const mlSchema = z.object({
  ML_CLIENT_ID: z.string().min(1).optional(),
  ML_CLIENT_SECRET: z.string().min(1).optional(),
  ML_REDIRECT_URI: z.url().optional(),
  ML_API_URL: z.url().default("https://api.mercadolibre.com"),
  ML_AUTH_URL: z.url().default("https://auth.mercadolivre.com.br/authorization"),
  ML_USE_PKCE: bool.default(true),
  POLL_INTERVAL_SECONDS: z.coerce.number().int().min(60).max(3600).default(120),
  INITIAL_IMPORT_DAYS: z.coerce.number().int().min(1).max(60).default(7),
});

/** WhatsApp: mock só em dev/testes; baileys conecta por QR Code no worker; adapter_connect bloqueado até o contrato. */
const whatsappSchema = z.object({
  WHATSAPP_PROVIDER: z.enum(["disabled", "mock", "adapter_connect", "baileys"]).default("disabled"),
});

/** Etiquetas e arquivos privados. */
const filesSchema = z.object({
  STORAGE_PATH: z.string().min(1).default("./storage"),
  FILE_RETENTION_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  /** individual: 1 envio por chamada (padrão, rastreável). chunk: blocos validados por página. */
  LABEL_FETCH_MODE: z.enum(["individual", "chunk"]).default("individual"),
  /** Limite documentado: 50 IDs por chamada de /shipment_labels. */
  LABEL_BATCH_MAX_IDS: z.coerce.number().int().min(1).max(50).default(50),
  LABEL_PDF_VOLUME_MAX_MB: z.coerce.number().min(1).max(100).default(15),
});

function checkMl(env: z.infer<typeof mlSchema>, ctx: z.RefinementCtx) {
  const set = [env.ML_CLIENT_ID, env.ML_CLIENT_SECRET, env.ML_REDIRECT_URI].filter(Boolean).length;
  if (set !== 0 && set !== 3) {
    ctx.addIssue({ code: "custom", path: ["ML_CLIENT_ID"], message: "ML_CLIENT_ID, ML_CLIENT_SECRET e ML_REDIRECT_URI devem ser definidas juntas" });
  }
}

export function mlConfigured(env: { ML_CLIENT_ID?: string; ML_CLIENT_SECRET?: string; ML_REDIRECT_URI?: string }): boolean {
  return !!(env.ML_CLIENT_ID && env.ML_CLIENT_SECRET && env.ML_REDIRECT_URI);
}

export const apiEnvSchema = baseSchema
  .extend(mlSchema.shape)
  .extend(filesSchema.shape)
  .extend(whatsappSchema.shape)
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
    TOKEN_ENCRYPTION_KEY: tokenKey,
    INVITE_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 14).default(72),
    LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(10),
    /** Cadastro de novas empresas pela tela (/cadastro). Desligado até ser autorizado. */
    SIGNUP_ENABLED: bool.default(false),
    SIGNUP_RATE_LIMIT_PER_HOUR: z.coerce.number().int().min(1).default(5),
    /** Empresa responsável, exibida nos termos e na política de privacidade. */
    LEGAL_COMPANY_NAME: z.string().trim().min(2).max(200).optional(),
    LEGAL_COMPANY_DOCUMENT: z.string().trim().min(11).max(40).optional(),
    LEGAL_CONTACT_EMAIL: z.email().max(254).optional(),
  })
  .superRefine((env, ctx) => {
    checkMl(env, ctx);
    if (env.SIGNUP_ENABLED && !(env.LEGAL_COMPANY_NAME && env.LEGAL_COMPANY_DOCUMENT && env.LEGAL_CONTACT_EMAIL))
      ctx.addIssue({
        code: "custom",
        path: ["SIGNUP_ENABLED"],
        message: "exige LEGAL_COMPANY_NAME, LEGAL_COMPANY_DOCUMENT e LEGAL_CONTACT_EMAIL (aparecem nos termos)",
      });
    if (env.ML_REDIRECT_URI) {
      const expected = `${new URL(env.APP_URL).origin}/api/v1/oauth/mercadolivre/callback`;
      if (env.ML_REDIRECT_URI !== expected)
        ctx.addIssue({ code: "custom", path: ["ML_REDIRECT_URI"], message: `deve ser exatamente ${expected}` });
    }
    if (env.NODE_ENV === "production") {
      if (!env.REDIS_URL) ctx.addIssue({ code: "custom", path: ["REDIS_URL"], message: "obrigatória em produção" });
      if (!env.APP_URL.startsWith("https://"))
        ctx.addIssue({ code: "custom", path: ["APP_URL"], message: "deve usar https em produção" });
      if (env.COOKIE_SECURE === false)
        ctx.addIssue({ code: "custom", path: ["COOKIE_SECURE"], message: "não pode ser false em produção" });
    }
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export const workerEnvSchema = baseSchema
  .extend(mlSchema.shape)
  .extend(filesSchema.shape)
  .extend(whatsappSchema.shape)
  .extend({
    REDIS_URL: z.string().refine((v) => /^rediss?:\/\//.test(v), "deve ser uma URL redis://"),
    TOKEN_ENCRYPTION_KEY: tokenKey,
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(3),
    /** Retenção de logs operacionais (sync_runs, delivery_attempts). */
    OPERATIONAL_LOG_RETENTION_DAYS: z.coerce.number().int().min(7).max(365).default(30),
    /** Retenção da trilha de auditoria. */
    AUDIT_RETENTION_DAYS: z.coerce.number().int().min(30).max(3650).default(365),
  })
  .superRefine(checkMl);

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

/** CLI de sincronização avulsa: não depende de Redis. */
export const syncCliEnvSchema = baseSchema
  .extend(mlSchema.shape)
  .extend(filesSchema.shape)
  .extend(whatsappSchema.shape)
  .extend({ TOKEN_ENCRYPTION_KEY: tokenKey })
  .superRefine(checkMl);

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
