/**
 * Worker: processo independente da API HTTP. Executa jobs agendados e assíncronos via
 * BullMQ (Redis):
 * - manutenção: limpeza de credenciais efêmeras (hora em hora);
 * - sync: polling incremental de cada conta ativa (POLL_INTERVAL_SECONDS) e reconciliação
 *   diária (03:30 no fuso TZ). Agendadores idempotentes sobrevivem a reinícios.
 */
import { createPrisma } from "@adapter/db";
import { MlApi, MlHttpClient, TokenService } from "@adapter/mercadolivre";
import { parseKeyRing } from "@adapter/shared/crypto";
import { ConfigError, mlConfigured, parseEnv, workerEnvSchema } from "@adapter/shared/env";
import { JOBS, QUEUE_PREFIX, QUEUES, type SyncAccountJob } from "@adapter/shared/queues";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { purgeExpired } from "./processors/maintenance";
import { dispatchSync, runSyncJob, type JobQueue } from "./processors/sync";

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
  const workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const db = createPrisma({ connectionString: env.DATABASE_URL, maxConnections: env.WORKER_CONCURRENCY + 3 });
  // BullMQ exige maxRetriesPerRequest=null em conexões de Worker.
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const queueOpts = { connection, prefix: QUEUE_PREFIX };

  const maintenance = new Queue(QUEUES.maintenance, queueOpts);
  await maintenance.upsertJobScheduler(
    JOBS.purgeExpired,
    { pattern: "15 */1 * * *", tz: env.TZ },
    { name: JOBS.purgeExpired, opts: { removeOnComplete: 50, removeOnFail: 100 } },
  );
  const workers: Worker[] = [
    new Worker(
      QUEUES.maintenance,
      async (job) => {
        if (job.name !== JOBS.purgeExpired) throw new Error(`job desconhecido: ${job.name}`);
        const result = await purgeExpired(db);
        log.info({ job: job.name, ...result }, "limpeza concluída");
        return result;
      },
      { ...queueOpts, concurrency: 1 },
    ),
  ];

  const syncQueue = new Queue(QUEUES.sync, queueOpts);
  if (mlConfigured(env)) {
    const http = new MlHttpClient({ baseUrl: env.ML_API_URL });
    const tokens = new TokenService(db, parseKeyRing(env.TOKEN_ENCRYPTION_KEY), http, {
      clientId: env.ML_CLIENT_ID!,
      clientSecret: env.ML_CLIENT_SECRET!,
      redirectUri: env.ML_REDIRECT_URI!,
      authUrl: env.ML_AUTH_URL,
      usePkce: env.ML_USE_PKCE,
    });
    const deps = { db, api: new MlApi(http), tokens, workerId, config: { initialImportDays: env.INITIAL_IMPORT_DAYS } };

    await syncQueue.upsertJobScheduler(
      JOBS.syncDispatch,
      { every: env.POLL_INTERVAL_SECONDS * 1000 },
      { name: JOBS.syncDispatch, opts: { removeOnComplete: 20, removeOnFail: 50 } },
    );
    await syncQueue.upsertJobScheduler(
      JOBS.reconcileDispatch,
      { pattern: "30 3 * * *", tz: env.TZ },
      { name: JOBS.reconcileDispatch, opts: { removeOnComplete: 20, removeOnFail: 50 } },
    );

    workers.push(
      new Worker(
        QUEUES.sync,
        async (job) => {
          if (job.name === JOBS.syncDispatch || job.name === JOBS.reconcileDispatch) {
            const kind = job.name === JOBS.syncDispatch ? "AUTO" : "RECONCILE";
            const count = await dispatchSync(db, syncQueue as unknown as JobQueue, kind);
            return { dispatched: count };
          }
          if (job.name === JOBS.syncAccount) {
            const outcome = await runSyncJob(deps, job.data as SyncAccountJob);
            // Somente identificadores internos e métricas: sem dados de pedidos/compradores.
            log.info({ accountId: (job.data as SyncAccountJob).accountId, ...outcome }, "sincronização");
            return outcome;
          }
          throw new Error(`job desconhecido: ${job.name}`);
        },
        { ...queueOpts, concurrency: env.WORKER_CONCURRENCY },
      ),
    );
  } else {
    // Sem credenciais: remove agendadores de execuções anteriores e não processa sync.
    await syncQueue.removeJobScheduler(JOBS.syncDispatch);
    await syncQueue.removeJobScheduler(JOBS.reconcileDispatch);
    log.warn("Integração Mercado Livre não configurada: sincronização desativada");
  }

  for (const w of workers) {
    w.on("failed", (job, err) => log.error({ queue: w.name, job: job?.name, attempts: job?.attemptsMade, err: err.message }, "job falhou"));
    w.on("error", (err) => log.error({ queue: w.name, err: err.message }, "erro no worker"));
  }

  const beat = () => writeFileSync(HEARTBEAT_FILE, String(Date.now()));
  beat();
  const heartbeat = setInterval(beat, 30_000);
  log.info({ workerId }, "worker iniciado");

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    log.info({ signal }, "encerrando worker");
    clearInterval(heartbeat);
    const timer = setTimeout(() => process.exit(1), 30_000);
    try {
      await Promise.all(workers.map((w) => w.close()));
      await maintenance.close();
      await syncQueue.close();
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
