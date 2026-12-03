import type { Db } from "@adapter/db";
import { syncAccount, type SyncDeps, type SyncOutcome } from "@adapter/mercadolivre";
import { JOBS, syncJobId, type SyncAccountJob } from "@adapter/shared/queues";
import { storedSettings } from "@adapter/shared/settings";
import { UnrecoverableError } from "bullmq";

export interface JobQueue {
  add(
    name: string,
    data: SyncAccountJob,
    opts: { jobId: string; removeOnComplete: boolean; removeOnFail: boolean; attempts: number; backoff: { type: "exponential"; delay: number } },
  ): Promise<unknown>;
}

/** O despacho roda a cada minuto; cada organização sincroniza no próprio intervalo. */
export const DISPATCH_EVERY_MS = 60_000;

/**
 * Enfileira um job por conta ATIVA (todas as organizações). jobId determinístico impede
 * duplicar uma conta que ainda está na fila; o lease no banco impede execução simultânea.
 */
export async function dispatchSync(db: Db, queue: JobQueue, kind: SyncAccountJob["kind"], defaultIntervalSeconds = 0, now = Date.now()): Promise<number> {
  const accounts = await db.marketplaceAccount.findMany({
    where: { status: "ACTIVE", provider: "MERCADOLIVRE" },
    select: { id: true, tenantId: true, tenant: { select: { settings: true } }, syncState: { select: { lastAttemptAt: true } } },
  });
  const due = accounts.filter((a) => {
    const last = a.syncState?.lastAttemptAt;
    if (kind !== "AUTO" || !last) return true;
    const interval = (storedSettings(a.tenant.settings).pollIntervalSeconds ?? defaultIntervalSeconds) * 1000;
    // Meia volta de folga: a tentativa anterior começou um pouco depois do despacho.
    return now - last.getTime() >= interval - DISPATCH_EVERY_MS / 2;
  });
  for (const a of due) {
    await queue.add(
      JOBS.syncAccount,
      { tenantId: a.tenantId, accountId: a.id, kind },
      { jobId: syncJobId(a.id, kind), removeOnComplete: true, removeOnFail: true, attempts: 3, backoff: { type: "exponential", delay: 30_000 } },
    );
  }
  return due.length;
}

/**
 * Executa a sincronização de uma conta. Falhas transitórias lançam erro (BullMQ refaz com
 * backoff); reconexão necessária/conta inativa encerram sem retry (UnrecoverableError
 * apenas para dados de job inválidos).
 */
export async function runSyncJob(deps: SyncDeps, data: SyncAccountJob): Promise<SyncOutcome> {
  if (!data?.tenantId || !data.accountId) throw new UnrecoverableError("job de sincronização sem tenantId/accountId");
  const outcome = await syncAccount(deps, data);
  if (outcome.result === "FAILED" && outcome.retryable) {
    throw new Error(`sincronização falhou (${outcome.errorCode}); nova tentativa agendada`);
  }
  return outcome;
}
