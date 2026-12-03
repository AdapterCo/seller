/**
 * Worker: processo independente da API HTTP. Executa jobs agendados e assíncronos via
 * BullMQ (Redis):
 * - manutenção: limpeza de credenciais efêmeras (hora em hora);
 * - sync: polling incremental de cada conta ativa (intervalo da organização) e reconciliação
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
import { DISPATCH_EVERY_MS, dispatchSync, runSyncJob, type JobQueue } from "./processors/sync";
import { recoverBatches, runGenerateJob, type BatchJobQueue } from "./processors/batches";
import { processBatch, purgeExpiredFiles } from "@adapter/expedition";
import { createWhatsAppProvider } from "@adapter/whatsapp";
import { outboxTick, scheduleTick, tenantOutboxTick } from "./processors/notifications";
import { silenceConsole, WhatsAppSessions } from "./whatsapp/sessions";
import { LocalStorage } from "@adapter/storage";
import type { GenerateBatchJob } from "@adapter/shared/queues";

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
  const storage = new LocalStorage(env.STORAGE_PATH);
  await maintenance.upsertJobScheduler(
    JOBS.purgeFiles,
    { pattern: "45 */1 * * *", tz: env.TZ },
    { name: JOBS.purgeFiles, opts: { removeOnComplete: 50, removeOnFail: 100 } },
  );
  const workers: Worker[] = [
    new Worker(
      QUEUES.maintenance,
      async (job) => {
        if (job.name === JOBS.purgeFiles) {
          const files = await purgeExpiredFiles(db, storage);
          log.info({ job: job.name, ...files }, "retenção de arquivos concluída");
          return files;
        }
        if (job.name !== JOBS.purgeExpired) throw new Error(`job desconhecido: ${job.name}`);
        const result = await purgeExpired(db, new Date(), { operationalDays: env.OPERATIONAL_LOG_RETENTION_DAYS, auditDays: env.AUDIT_RETENTION_DAYS });
        log.info({ job: job.name, ...result }, "limpeza concluída");
        return result;
      },
      { ...queueOpts, concurrency: 1 },
    ),
  ];

  const syncQueue = new Queue(QUEUES.sync, queueOpts);
  const batchQueues: Queue[] = [];
  let batchProcessor: ((tenantId: string, batchId: string) => Promise<unknown>) | null = null;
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
      { every: DISPATCH_EVERY_MS },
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
            const count = await dispatchSync(db, syncQueue as unknown as JobQueue, kind, env.POLL_INTERVAL_SECONDS);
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

    const batchQueue = new Queue(QUEUES.batches, queueOpts);
    batchQueues.push(batchQueue);
    await batchQueue.upsertJobScheduler(JOBS.batchRecovery, { every: 120_000 }, { name: JOBS.batchRecovery, opts: { removeOnComplete: 20, removeOnFail: 50 } });
    const generateDepsLocal = {
      db,
      storage,
      api: deps.api,
      tokens,
      workerId,
      config: {
        fetchMode: env.LABEL_FETCH_MODE,
        chunkSize: env.LABEL_BATCH_MAX_IDS,
        retentionDays: env.FILE_RETENTION_DAYS,
        volumeMaxBytes: Math.floor(env.LABEL_PDF_VOLUME_MAX_MB * 1024 * 1024),
      },
    };
    batchProcessor = (tenantId, batchId) => processBatch(generateDepsLocal, { tenantId, batchId });
    workers.push(
      new Worker(
        QUEUES.batches,
        async (job) => {
          if (job.name === JOBS.batchRecovery) return { requeued: await recoverBatches(db, batchQueue as unknown as BatchJobQueue) };
          if (job.name === JOBS.generateBatch) {
            const outcome = await runGenerateJob(generateDepsLocal, job.data as GenerateBatchJob);
            log.info({ batchId: (job.data as GenerateBatchJob).batchId, ...outcome }, "lote processado");
            return outcome;
          }
          throw new Error(`job desconhecido: ${job.name}`);
        },
        { ...queueOpts, concurrency: 1 },
      ),
    );
  } else {
    // Sem credenciais: remove agendadores de execuções anteriores e não processa sync.
    await syncQueue.removeJobScheduler(JOBS.syncDispatch);
    await syncQueue.removeJobScheduler(JOBS.reconcileDispatch);
    log.warn("Integração Mercado Livre não configurada: sincronização desativada");
  }

  // ── Notificações: agendamentos + outbox WhatsApp (independem do Mercado Livre para o resumo) ──
  const provider = createWhatsAppProvider(env);
  let sessions: WhatsAppSessions | null = null;
  let sessionsTimer: NodeJS.Timeout | undefined;
  if (env.WHATSAPP_PROVIDER === "baileys") {
    silenceConsole();
    const manager = new WhatsAppSessions({ db, ring: parseKeyRing(env.TOKEN_ENCRYPTION_KEY), workerId, log });
    sessions = manager;
    const tick = () => void manager.tick().catch((err: Error) => log.error({ err: err.name }, "falha ao verificar conexões do WhatsApp"));
    sessionsTimer = setInterval(tick, 5_000);
    tick();
  } else if (!provider.enabled) log.warn({ provider: provider.name, reason: provider.disabledReason }, "WhatsApp desabilitado: mensagens ficam na fila");
  const notificationsQueue = new Queue(QUEUES.notifications, queueOpts);
  await notificationsQueue.upsertJobScheduler(JOBS.scheduleTick, { every: 60_000 }, { name: JOBS.scheduleTick, opts: { removeOnComplete: 20, removeOnFail: 50 } });
  await notificationsQueue.upsertJobScheduler(JOBS.outboxTick, { every: 15_000 }, { name: JOBS.outboxTick, opts: { removeOnComplete: 20, removeOnFail: 50 } });
  const notifDeps = {
    db,
    storage,
    provider,
    processBatch: async (tenantId: string, batchId: string): Promise<unknown> => {
      if (!batchProcessor) throw new Error("Integração Mercado Livre não configurada: lotes agendados indisponíveis");
      return batchProcessor(tenantId, batchId);
    },
  };
  workers.push(
    new Worker(
      QUEUES.notifications,
      async (job) => {
        if (job.name === JOBS.scheduleTick) return scheduleTick(notifDeps);
        if (job.name === JOBS.outboxTick) return sessions ? tenantOutboxTick(notifDeps, sessions.connected()) : outboxTick(notifDeps);
        throw new Error(`job desconhecido: ${job.name}`);
      },
      // concurrency 1: ticks nunca se sobrepõem neste processo (entre processos: leases/claims no banco).
      { ...queueOpts, concurrency: 1 },
    ),
  );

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
    clearInterval(sessionsTimer);
    sessions?.beginStop();
    const timer = setTimeout(() => process.exit(1), 30_000);
    try {
      await Promise.all(workers.map((w) => w.close()));
      await sessions?.stop();
      await maintenance.close();
      await syncQueue.close();
      await Promise.all(batchQueues.map((q) => q.close()));
      await notificationsQueue.close();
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
