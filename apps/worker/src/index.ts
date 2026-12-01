/**
 * Worker: processo independente da API HTTP. Executa jobs agendados e assíncronos via
 * BullMQ (Redis). Nesta etapa: manutenção periódica (limpeza de credenciais efêmeras).
 * Sincronização, lotes, outbox WhatsApp e agendamentos entram nas próximas etapas.
 */
import { createPrisma } from "@adapter/db";
import { ConfigError, parseEnv, workerEnvSchema } from "@adapter/shared/env";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { JOBS, QUEUE_PREFIX, QUEUES } from "./jobs/queues";
import { purgeExpired } from "./processors/maintenance";

export const HEARTBEAT_FILE = join(tmpdir(), "adapter-seller-worker.heartbeat");

async function main() {
  let env;
  try {
    env = parseEnv(workerEnvSchema);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const log = pino({ level: env.LOG_LEVEL, base: { service: "worker" } });
  const db = createPrisma({ connectionString: env.DATABASE_URL, maxConnections: 5 });
  // BullMQ exige maxRetriesPerRequest=null em conexões de Worker.
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

  const maintenance = new Queue(QUEUES.maintenance, { connection, prefix: QUEUE_PREFIX });
  // Agendador persistente e idempotente (mesmo id → não duplica após reinício).
  await maintenance.upsertJobScheduler(
    JOBS.purgeExpired,
    { pattern: "15 */1 * * *", tz: env.TZ },
    { name: JOBS.purgeExpired, opts: { removeOnComplete: 50, removeOnFail: 100 } },
  );

  const worker = new Worker(
    QUEUES.maintenance,
    async (job) => {
      if (job.name === JOBS.purgeExpired) {
        const result = await purgeExpired(db);
        log.info({ job: job.name, ...result }, "limpeza concluída");
        return result;
      }
      throw new Error(`job desconhecido: ${job.name}`);
    },
    { connection, prefix: QUEUE_PREFIX, concurrency: 1 },
  );
  worker.on("failed", (job, err) => log.error({ job: job?.name, err: err.message }, "job falhou"));
  worker.on("error", (err) => log.error({ err: err.message }, "erro no worker"));

  // Heartbeat para o healthcheck do contêiner.
  const beat = () => writeFileSync(HEARTBEAT_FILE, String(Date.now()));
  beat();
  const heartbeat = setInterval(beat, 30_000);

  log.info("worker iniciado");

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    log.info({ signal }, "encerrando worker");
    clearInterval(heartbeat);
    const timer = setTimeout(() => process.exit(1), 30_000);
    try {
      await worker.close();
      await maintenance.close();
      await connection.quit();
      await db.$disconnect();
    } finally {
      clearTimeout(timer);
      process.exit(0);
    }
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  console.error("Falha ao iniciar o worker:", err instanceof Error ? err.message : err);
  process.exit(1);
});
