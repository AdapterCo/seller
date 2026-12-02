import type { Db } from "@adapter/db";

export interface PurgeResult {
  sessions: number;
  oauthStates: number;
  invites: number;
  syncRuns: number;
  deliveryAttempts: number;
  auditLogs: number;
}

export interface RetentionPolicy {
  /** Logs operacionais (execuções de sincronização e tentativas de entrega). Padrão 30 dias. */
  operationalDays: number;
  /** Trilha de auditoria. Padrão 365 dias. */
  auditDays: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = { operationalDays: 30, auditDays: 365 };

const DAY = 24 * 3600_000;

/**
 * Remove credenciais efêmeras vencidas. Idempotente e seguro para reexecução.
 * - Sessões expiradas/revogadas há mais de 7 dias (mantém janela curta para investigação).
 * - Estados OAuth expirados ou usados.
 * - Convites finalizados (aceitos, revogados ou expirados) há mais de 30 dias; o histórico
 *   permanece na trilha de auditoria.
 * - Logs operacionais (sync_runs finalizados e delivery_attempts) após `operationalDays`; o estado
 *   atual (sync_states, outbox) e o histórico comercial (pedidos, lotes) não são afetados.
 * - Auditoria após `auditDays`.
 */
export async function purgeExpired(db: Db, now = new Date(), policy: RetentionPolicy = DEFAULT_RETENTION): Promise<PurgeResult> {
  const operationalCutoff = new Date(now.getTime() - policy.operationalDays * DAY);
  const auditCutoff = new Date(now.getTime() - policy.auditDays * DAY);
  const sessionCutoff = new Date(now.getTime() - 7 * DAY);
  const inviteCutoff = new Date(now.getTime() - 30 * DAY);

  const sessions = await db.session.deleteMany({
    where: { OR: [{ expiresAt: { lt: sessionCutoff } }, { revokedAt: { lt: sessionCutoff } }] },
  });
  const oauthStates = await db.oAuthState.deleteMany({
    where: { OR: [{ expiresAt: { lt: now } }, { usedAt: { not: null } }] },
  });
  const invites = await db.invite.deleteMany({
    where: {
      OR: [
        { acceptedAt: { lt: inviteCutoff } },
        { revokedAt: { lt: inviteCutoff } },
        { expiresAt: { lt: inviteCutoff }, acceptedAt: null },
      ],
    },
  });
  const syncRuns = await db.syncRun.deleteMany({ where: { startedAt: { lt: operationalCutoff } } });
  const deliveryAttempts = await db.deliveryAttempt.deleteMany({ where: { startedAt: { lt: operationalCutoff } } });
  const auditLogs = await db.auditLog.deleteMany({ where: { createdAt: { lt: auditCutoff } } });
  return {
    sessions: sessions.count,
    oauthStates: oauthStates.count,
    invites: invites.count,
    syncRuns: syncRuns.count,
    deliveryAttempts: deliveryAttempts.count,
    auditLogs: auditLogs.count,
  };
}
