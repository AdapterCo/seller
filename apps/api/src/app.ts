import type { Db } from "@adapter/db";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import { AppError } from "@adapter/shared";
import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { auditRoutes } from "./audit/routes";
import { authRoutes } from "./auth/routes";
import type { ApiConfig } from "./config";
import { healthRoutes } from "./health/routes";
import { createMlDeps, type MlDeps, type SyncQueue } from "./marketplace/ml";
import { marketplaceRoutes } from "./marketplace/routes";
import { orderRoutes } from "./orders/routes";
import { batchRoutes, type BatchQueue } from "./batches/routes";
import { fileRoutes } from "./batches/files";
import { whatsappRoutes } from "./whatsapp/routes";
import { scheduleRoutes } from "./schedules/routes";
import { reportRoutes } from "./reports/routes";
import { dashboardRoutes } from "./dashboard/routes";
import { createWhatsAppProvider, type WhatsAppProvider } from "@adapter/whatsapp";
import { LocalStorage, type Storage } from "@adapter/storage";
import type { FetchLike } from "@adapter/mercadolivre";
import authPlugin from "./plugins/auth";
import { registerErrorHandling } from "./plugins/errors";
import { inviteRoutes } from "./tenants/invites";
import { signupRoutes } from "./tenants/signup";
import { tenantRoutes } from "./tenants/routes";

export interface AppDeps {
  config: ApiConfig;
  db: Db;
  redis?: Redis | null;
  logger?: FastifyServerOptions["logger"];
  /** Destino dos logs com a configuração padrão (redação inclusa). Testes de vazamento de segredos. */
  logStream?: { write(msg: string): void };
  /** Fila de sincronização (BullMQ); null sem Redis. */
  syncQueue?: SyncQueue | null;
  /** Substitui o fetch da integração (testes com simulador). */
  mlFetch?: FetchLike;
  /** Fila de geração de lotes (BullMQ); null sem Redis. */
  batchQueue?: BatchQueue | null;
  storage?: Storage;
  whatsapp?: WhatsAppProvider;
}

declare module "fastify" {
  interface FastifyInstance {
    ml: MlDeps | null;
    syncQueue: SyncQueue | null;
    batchQueue: BatchQueue | null;
    storage: Storage;
    whatsapp: WhatsAppProvider;
  }
}

export const API_PREFIX = "/api/v1";

export async function buildApp({ config, db, redis = null, logger, logStream, syncQueue = null, mlFetch, batchQueue = null, storage, whatsapp }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: logger ?? {
      level: config.env.LOG_LEVEL,
      redact: {
        paths: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]', 'res.headers["set-cookie"]'],
        censor: "[REDACTED]",
      },
      serializers: {
        // Query strings podem conter code/state OAuth: nunca registrar.
        req: (req) => ({ method: req.method, url: req.url.split("?")[0], reqId: req.id }),
      },
      ...(logStream ? { stream: logStream } : {}),
    },
    // Número = quantidade de proxies confiáveis (Traefik → nginx): só esses saltos de
    // X-Forwarded-For são aceitos, impedindo IP forjado pelo cliente no rate limit.
    trustProxy:
      typeof config.env.TRUST_PROXY === "number"
        ? ((hops: number) => (_addr: string, hop: number) => hop < hops)(config.env.TRUST_PROXY)
        : config.env.TRUST_PROXY,
    bodyLimit: 1024 * 1024,
    requestIdHeader: false,
    genReqId: () => crypto.randomUUID(),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.decorate("config", config);
  app.decorate("db", db);
  app.decorate("ml", createMlDeps(config, db, mlFetch));
  app.decorate("syncQueue", syncQueue);
  app.decorate("batchQueue", batchQueue);
  app.decorate("storage", storage ?? new LocalStorage(config.env.STORAGE_PATH));
  app.decorate("whatsapp", whatsapp ?? createWhatsAppProvider(config.env));

  registerErrorHandling(app);

  await app.register(helmet, {
    // API só serve JSON: CSP mais restritiva possível.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: "same-origin" },
    hsts: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
  });
  await app.register(cors, {
    origin: [config.appOrigin],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "X-CSRF-Token", "Idempotency-Key"],
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: "1 minute",
    ...(redis ? { redis, nameSpace: "as-rl:" } : {}),
    // Falha do Redis não derruba a API (fail-open); o bloqueio de conta por tentativas
    // fica no banco e continua protegendo o login. /health/ready acusa o Redis fora.
    skipOnError: true,
    errorResponseBuilder: (_req, ctx) => new AppError(429, "RATE_LIMITED", `Muitas requisições. Tente novamente em ${ctx.after}.`),
  });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Adapter Seller API", version: "0.1.0", description: "API interna REST /api/v1" },
      components: {
        securitySchemes: {
          session: { type: "apiKey", in: "cookie", name: config.sessionCookieName },
          csrf: { type: "apiKey", in: "header", name: "X-CSRF-Token" },
        },
      },
    },
    transform: jsonSchemaTransform,
  });

  await app.register(authPlugin);

  await app.register(
    async (api) => {
      await api.register(healthRoutes(redis));
      await api.register(authRoutes);
      await api.register(tenantRoutes);
      await api.register(inviteRoutes);
      await api.register(signupRoutes);
      await api.register(auditRoutes);
      await api.register(marketplaceRoutes);
      await api.register(orderRoutes);
      await api.register(batchRoutes);
      await api.register(fileRoutes);
      await api.register(whatsappRoutes);
      await api.register(scheduleRoutes);
      await api.register(reportRoutes);
      await api.register(dashboardRoutes);
      api.get("/openapi.json", { schema: { hide: true } }, async () => app.swagger());
    },
    { prefix: API_PREFIX },
  );

  return app;
}
