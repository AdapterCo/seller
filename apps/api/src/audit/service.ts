import type { Db, Prisma } from "@adapter/db";
import type { FastifyRequest } from "fastify";

export interface AuditEntry {
  tenantId: string | null;
  actorUserId: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Prisma.InputJsonObject;
  ip?: string | null;
  userAgent?: string | null;
}

type DbLike = Pick<Db, "auditLog">;

/**
 * Registra evento de auditoria. Metadados nunca devem conter segredos, tokens ou dados
 * pessoais de compradores — apenas identificadores internos e motivos.
 */
export async function audit(db: DbLike, entry: AuditEntry): Promise<void> {
  await db.auditLog.create({
    data: {
      tenantId: entry.tenantId,
      actorUserId: entry.actorUserId,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      metadata: entry.metadata ?? {},
      ip: entry.ip ?? null,
      userAgent: entry.userAgent?.slice(0, 300) ?? null,
    },
  });
}

/** Atalho: auditoria com o contexto da requisição autenticada. */
export function auditFromRequest(
  db: DbLike,
  req: FastifyRequest,
  entry: Omit<AuditEntry, "tenantId" | "actorUserId" | "ip" | "userAgent"> & { tenantId?: string },
): Promise<void> {
  return audit(db, {
    ...entry,
    tenantId: entry.tenantId ?? req.auth?.tenantId ?? null,
    actorUserId: req.auth?.userId ?? null,
    ip: req.ip,
    userAgent: req.headers["user-agent"] ?? null,
  });
}
