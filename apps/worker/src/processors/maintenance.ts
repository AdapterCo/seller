import type { Db } from "@adapter/db";

export interface PurgeResult {
  sessions: number;
  oauthStates: number;
  invites: number;
}

const DAY = 24 * 3600_000;

/**
 * Remove credenciais efêmeras vencidas. Idempotente e seguro para reexecução.
 * - Sessões expiradas/revogadas há mais de 7 dias (mantém janela curta para investigação).
 * - Estados OAuth expirados ou usados.
 * - Convites finalizados (aceitos, revogados ou expirados) há mais de 30 dias; o histórico
 *   permanece na trilha de auditoria.
 */
export async function purgeExpired(db: Db, now = new Date()): Promise<PurgeResult> {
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
  return { sessions: sessions.count, oauthStates: oauthStates.count, invites: invites.count };
}
