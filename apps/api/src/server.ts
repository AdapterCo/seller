import { createPrisma } from "@adapter/db";
import { ConfigError } from "@adapter/shared/env";
import { QUEUE_PREFIX, QUEUES } from "@adapter/shared/queues";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import type { SyncQueue } from "./marketplace/ml";
import type { BatchQueue } from "./batches/routes";
import { buildApp } from "./app";
import { loadApiConfig } from "./config";

async function main() {
  let config;
  try {
    config = loadApiConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const db = createPrisma({ connectionString: config.env.DATABASE_URL });
  const redis = config.env.REDIS_URL ? new Redis(config.env.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: false }) : null;
  const syncQueue = redis ? new Queue(QUEUES.sync, { connection: redis, prefix: QUEUE_PREFIX }) : null;
  const batchQueue = redis ? new Queue(QUEUES.batches, { connection: redis, prefix: QUEUE_PREFIX }) : null;
  const app = await buildApp({
    config,
    db,
    redis,
    syncQueue: syncQueue as unknown as SyncQueue | null,
    batchQueue: batchQueue as unknown as BatchQueue | null,
  });
  if (!app.ml) app.log.warn("Integração Mercado Livre não configurada: conexão de contas indisponível");
  let redisDown = false;
  redis?.on("error", (err) => {
    if (!redisDown) app.log.error({ err: err.message }, "Redis indisponível");
    redisDown = true;
  });
  redis?.on("ready", () => {
    if (redisDown) app.log.info("Redis reconectado");
    redisDown = false;
  });

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, "encerrando");
    const timer = setTimeout(() => process.exit(1), 15_000);
    try {
      await app.close();
      await syncQueue?.close();
      await batchQueue?.close();
      await db.$disconnect();
      await redis?.quit();
    } finally {
      clearTimeout(timer);
      process.exit(0);
    }
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  await app.listen({ host: config.env.API_HOST, port: config.env.API_PORT });
}

main().catch((err: unknown) => {
  console.error("Falha ao iniciar a API:", err instanceof Error ? err.message : err);
  process.exit(1);
});
