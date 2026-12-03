import type { Db } from "@adapter/db";
import { hmacSha256Hex, safeEqual } from "@adapter/shared/crypto";

export const RESET_TTL_MINUTES = 60;
const TOKEN = /^([0-9a-f-]{36})\.(\d{10,16})\.([0-9a-f]{64})$/;

/**
 * Link de nova senha sem tabela própria: a assinatura inclui o hash da senha atual, então
 * qualquer troca de senha invalida todos os links anteriores (uso único).
 */
function sign(secret: string, userId: string, expires: string, passwordHash: string): string {
  return hmacSha256Hex(secret, `password-reset:${userId}:${expires}:${passwordHash}`);
}

export function createResetToken(secret: string, user: { id: string; passwordHash: string }, now = Date.now()): string {
  const expires = String(now + RESET_TTL_MINUTES * 60_000);
  return `${user.id}.${expires}.${sign(secret, user.id, expires, user.passwordHash)}`;
}

/** Usuário ativo dono do link, ou null se inválido, vencido ou já usado. */
export async function findResetUser(db: Pick<Db, "user">, secret: string, token: string, now = Date.now()) {
  const [, userId, expires, mac] = TOKEN.exec(token) ?? [];
  if (!userId || !expires || !mac || Number(expires) <= now) return null;
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user || user.status !== "ACTIVE" || !safeEqual(mac, sign(secret, userId, expires, user.passwordHash))) return null;
  return user;
}
