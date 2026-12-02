import type { Db } from "@adapter/db";
import { dispatchOutbox, executeScheduleRun, planScheduleRuns, recoverStuckMessages, type DispatchDeps } from "@adapter/notifications";
import type { WhatsAppProvider } from "@adapter/whatsapp";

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

/**
 * Conexões próprias por organização (Baileys): uma mensagem por vez, com intervalo variável para
 * não parecer disparo em massa. Organizações sem conexão mantêm as mensagens na fila.
 */
export async function tenantOutboxTick(
  deps: NotificationsDeps,
  connected: { tenantId: string; provider: WhatsAppProvider }[],
  pause: () => Promise<void> = () => new Promise((r) => setTimeout(r, 3000 + Math.random() * 3000)),
): Promise<{ recovered: number; sent: number; failed: number; unknown: number }> {
  const total = { recovered: await recoverStuckMessages(deps.db), sent: 0, failed: 0, unknown: 0 };
  for (const { tenantId, provider } of connected) {
    for (let i = 0; i < 5; i++) {
      const r = await dispatchOutbox({ ...deps, provider, tenantId, batchSize: 1, leaseMs: 3 * 60_000 });
      total.sent += r.sent;
      total.failed += r.failed;
      total.unknown += r.unknown;
      if (r.skippedProviderDisabled || r.sent + r.failed + r.unknown + r.retried + r.cancelled === 0) break;
      await pause();
    }
  }
  return total;
}
