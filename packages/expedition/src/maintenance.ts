import type { Db } from "@adapter/db";
import type { Storage } from "@adapter/storage";

/**
 * Lotes a (re)enfileirar: pendentes há mais de `minAgeMs` (job perdido) e em processamento
 * com lease expirado (worker morreu). O próprio lease do processamento impede duplicidade.
 */
export async function findRecoverableBatches(db: Db, now = new Date(), minAgeMs = 60_000): Promise<{ id: string; tenantId: string }[]> {
  return db.labelBatch.findMany({
    where: {
      OR: [
        { status: "PENDING", updatedAt: { lt: new Date(now.getTime() - minAgeMs) } },
        { status: "PROCESSING", leaseExpiresAt: { lt: now } },
      ],
    },
    select: { id: true, tenantId: true },
    take: 200,
  });
}

/**
 * Retenção (padrão 7 dias para PDFs): remove os arquivos do storage e mantém só metadados.
 * Itens de lotes perdem a referência à etiqueta individual expirada.
 */
export async function purgeExpiredFiles(db: Db, storage: Storage, now = new Date()): Promise<{ files: number; labels: number }> {
  const files = await db.fileArtifact.findMany({ where: { expiresAt: { lt: now }, deletedAt: null }, take: 1000 });
  for (const f of files) {
    await storage.delete(f.storageKey);
    await db.fileArtifact.update({ where: { id: f.id }, data: { deletedAt: now } });
  }
  const items = await db.labelBatchItem.findMany({
    where: { labelExpiresAt: { lt: now }, labelStorageKey: { not: null } },
    select: { id: true, labelStorageKey: true },
    take: 5000,
  });
  const keys = [...new Set(items.map((i) => i.labelStorageKey!))];
  for (const key of keys) await storage.delete(key);
  if (items.length) {
    await db.labelBatchItem.updateMany({ where: { id: { in: items.map((i) => i.id) } }, data: { labelStorageKey: null } });
  }
  return { files: files.length, labels: keys.length };
}
