/** Filas e jobs compartilhados entre API (produtora) e worker (consumidor). */
export const QUEUE_PREFIX = "adapter-seller";

export const QUEUES = {
  maintenance: "maintenance",
  sync: "sync",
  batches: "batches",
} as const;

export const JOBS = {
  purgeExpired: "purge-expired",
  /** Agendador: enfileira sync incremental de cada conta ativa. */
  syncDispatch: "sync-dispatch",
  /** Agendador diário: enfileira reconciliação de cada conta ativa. */
  reconcileDispatch: "reconcile-dispatch",
  syncAccount: "sync-account",
  generateBatch: "generate-batch",
  /** Agendador: reenfileira lotes pendentes/abandonados (lease expirado). */
  batchRecovery: "batch-recovery",
  /** Agendador: retenção de arquivos expirados. */
  purgeFiles: "purge-files",
} as const;

export interface GenerateBatchJob {
  tenantId: string;
  batchId: string;
}

export const batchJobId = (batchId: string) => `batch-${batchId}`;

export interface SyncAccountJob {
  tenantId: string;
  accountId: string;
  kind: "AUTO" | "RECONCILE";
  /** Disparo manual pela API (auditoria/telemetria). */
  requestedBy?: string;
}

/** jobId determinístico: impede duas execuções enfileiradas da mesma conta/tipo. */
export function syncJobId(accountId: string, kind: SyncAccountJob["kind"]): string {
  return `sync-${kind.toLowerCase()}-${accountId}`;
}
