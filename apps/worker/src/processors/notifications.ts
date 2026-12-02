import type { Db } from "@adapter/db";
import { dispatchOutbox, executeScheduleRun, planScheduleRuns, recoverStuckMessages, type DispatchDeps } from "@adapter/notifications";

export interface NotificationsDeps extends DispatchDeps {
  db: Db;
  processBatch: (tenantId: string, batchId: string) => Promise<unknown>;
}

/** Tick do agendador: planeja ocorrências devidas e executa as pendentes (idempotente). */
export async function scheduleTick(deps: NotificationsDeps, now = new Date()): Promise<{ executed: number; failed: number }> {
  const pending = await planScheduleRuns(deps.db, now);
  let executed = 0;
  let failed = 0;
  for (const run of pending) {
    try {
      const res = await executeScheduleRun({ db: deps.db, processBatch: deps.processBatch }, run.id);
      if (res.status !== "SKIPPED_LOCKED") executed++;
    } catch {
      // Falha registrada na própria execução (FAILED); demais execuções continuam.
      failed++;
    }
  }
  return { executed, failed };
}

/** Despacha a outbox até esvaziar o lote de mensagens devidas (com limite por chamada). */
export async function outboxTick(deps: NotificationsDeps): Promise<{ recovered: number; sent: number; failed: number; unknown: number }> {
  const recovered = await recoverStuckMessages(deps.db);
  let sent = 0;
  let failed = 0;
  let unknown = 0;
  for (let i = 0; i < 10; i++) {
    const r = await dispatchOutbox(deps);
    sent += r.sent;
    failed += r.failed;
    unknown += r.unknown;
    if (r.skippedProviderDisabled || r.sent + r.failed + r.unknown + r.retried + r.cancelled === 0) break;
  }
  return { recovered, sent, failed, unknown };
}
