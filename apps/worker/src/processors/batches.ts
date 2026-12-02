import type { Db } from "@adapter/db";
import { findRecoverableBatches, processBatch, type GenerateDeps, type GenerateOutcome } from "@adapter/expedition";
import { batchJobId, JOBS, type GenerateBatchJob } from "@adapter/shared/queues";
import { UnrecoverableError } from "bullmq";

export interface BatchJobQueue {
  add(name: string, data: GenerateBatchJob, opts: { jobId: string; removeOnComplete: boolean; removeOnFail: boolean; attempts: number; backoff: { type: "exponential"; delay: number } }): Promise<unknown>;
}

export async function runGenerateJob(deps: GenerateDeps, data: GenerateBatchJob): Promise<GenerateOutcome> {
  if (!data?.tenantId || !data.batchId) throw new UnrecoverableError("job de lote sem tenantId/batchId");
  return processBatch(deps, data);
}

/** Reenfileira lotes pendentes sem job (ex.: criados sem Redis) e abandonados (lease expirado). */
export async function recoverBatches(db: Db, queue: BatchJobQueue, now = new Date()): Promise<number> {
  const batches = await findRecoverableBatches(db, now);
  for (const b of batches) {
    await queue.add(JOBS.generateBatch, { tenantId: b.tenantId, batchId: b.id }, {
      jobId: batchJobId(b.id),
      removeOnComplete: true,
      removeOnFail: true,
      attempts: 3,
      backoff: { type: "exponential", delay: 30_000 },
    });
  }
  return batches.length;
}
