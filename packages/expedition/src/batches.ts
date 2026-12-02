import { Prisma, type Db } from "@adapter/db";
import type { ShipmentSnapshot } from "./picking";

/**
 * Reserva de envios em lotes (instrucao.md §7):
 * - somente envios ELIGIBLE, aplicáveis, da conta, sem reserva ativa (dedupe por envio);
 * - transação serializada por organização (advisory lock) + índice único parcial de reserva
 *   ativa: concorrência nunca coloca o mesmo envio em dois lotes normais;
 * - chave de idempotência por organização; ordem determinística;
 * - snapshot dos itens no momento da reserva (base da lista de separação).
 */
export class BatchError extends Error {
  readonly code: string;
  readonly details?: unknown;
  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = "BatchError";
    this.code = code;
    this.details = details;
  }
}

export interface CreateBatchInput {
  tenantId: string;
  accountId: string;
  userId: string | null;
  idempotencyKey: string;
  /** IDs internos de envios; ausente = todos os elegíveis da conta. */
  shipmentIds?: string[];
  scheduleRunId?: string | null;
}

export async function snapshotOf(tx: Prisma.TransactionClient, tenantId: string, shipmentId: string): Promise<ShipmentSnapshot> {
  const s = await tx.shipment.findFirstOrThrow({
    where: { id: shipmentId, tenantId },
    include: { orders: { include: { order: { include: { items: { orderBy: { lineKey: "asc" } } } } } } },
  });
  const orders = s.orders.map((os) => os.order).sort((a, b) => a.externalId.localeCompare(b.externalId));
  return {
    shipmentExternalId: s.externalId,
    orders: orders.map((o) => ({ externalId: o.externalId, packId: o.packId })),
    items: orders.flatMap((o) =>
      o.items.map((i) => ({ itemId: i.itemId, variationId: i.variationId, sku: i.sku, title: i.title, variationLabel: i.variationLabel, quantity: i.quantity })),
    ),
  };
}

async function nextNumber(tx: Prisma.TransactionClient, tenantId: string): Promise<number> {
  const agg = await tx.labelBatch.aggregate({ where: { tenantId }, _max: { number: true } });
  return (agg._max.number ?? 0) + 1;
}

const lockTenant = (tx: Prisma.TransactionClient, tenantId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`batch:${tenantId}`}))`;

export async function createNormalBatch(db: Db, input: CreateBatchInput): Promise<{ batchId: string; created: boolean }> {
  const { tenantId, accountId } = input;
  const existing = await db.labelBatch.findUnique({
    where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: input.idempotencyKey } },
  });
  if (existing) {
    if (existing.accountId !== accountId || existing.kind !== "NORMAL") {
      throw new BatchError("IDEMPOTENCY_MISMATCH", "Idempotency-Key já usada em outra solicitação");
    }
    return { batchId: existing.id, created: false };
  }

  const account = await db.marketplaceAccount.findFirst({ where: { id: accountId, tenantId }, select: { status: true } });
  if (!account) throw new BatchError("NOT_FOUND", "Conta não encontrada");
  if (account.status !== "ACTIVE") throw new BatchError("ACCOUNT_INACTIVE", "Conta precisa ser reconectada");

  try {
    return await db.$transaction(
      async (tx) => {
        await lockTenant(tx, tenantId);
        // Releitura sob o lock: outra requisição com a mesma chave pode ter vencido a corrida.
        const again = await tx.labelBatch.findUnique({ where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: input.idempotencyKey } } });
        if (again) return { batchId: again.id, created: false };

        const candidates = await tx.shipment.findMany({
          where: {
            tenantId,
            accountId,
            labelApplicable: true,
            labelState: "ELIGIBLE",
            batchItems: { none: { reservationActive: true } },
            ...(input.shipmentIds ? { id: { in: input.shipmentIds } } : {}),
          },
          select: { id: true },
          orderBy: [{ dateCreated: { sort: "asc", nulls: "last" } }, { externalId: "asc" }],
        });
        if (input.shipmentIds) {
          const ok = new Set(candidates.map((c) => c.id));
          const rejected = [...new Set(input.shipmentIds)].filter((id) => !ok.has(id));
          if (rejected.length) {
            throw new BatchError("NOT_ELIGIBLE", "Há envios não elegíveis, de outra conta ou já reservados em outro lote", { shipmentIds: rejected });
          }
        }
        if (candidates.length === 0) throw new BatchError("NOTHING_TO_BATCH", "Nenhum envio elegível disponível para lote");

        const batch = await tx.labelBatch.create({
          data: {
            tenantId,
            accountId,
            number: await nextNumber(tx, tenantId),
            kind: "NORMAL",
            status: "PENDING",
            idempotencyKey: input.idempotencyKey,
            createdById: input.userId,
            scheduleRunId: input.scheduleRunId ?? null,
            shipmentCount: candidates.length,
          },
        });
        let position = 0;
        for (const c of candidates) {
          await tx.labelBatchItem.create({
            data: {
              tenantId,
              batchId: batch.id,
              shipmentId: c.id,
              position: ++position,
              reservationActive: true,
              snapshot: (await snapshotOf(tx, tenantId, c.id)) as unknown as Prisma.InputJsonObject,
            },
          });
        }
        await tx.shipment.updateMany({ where: { id: { in: candidates.map((c) => c.id) }, tenantId }, data: { labelState: "RESERVED" } });
        return { batchId: batch.id, created: true };
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
  } catch (err) {
    // Índice único parcial: outra transação reservou o mesmo envio.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new BatchError("RESERVATION_CONFLICT", "Envio já reservado em outro lote");
    }
    throw err;
  }
}

/**
 * Reimpressão explícita: nunca entra no fluxo normal nem reserva envios. Reutiliza a etiqueta
 * armazenada quando ainda válida; caso contrário o processamento revalida o envio e baixa de novo.
 */
export async function createReprintBatch(
  db: Db,
  input: { tenantId: string; sourceBatchId: string; reason: string; userId: string; idempotencyKey: string; shipmentIds?: string[] },
): Promise<{ batchId: string; created: boolean }> {
  const { tenantId } = input;
  const existing = await db.labelBatch.findUnique({ where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: input.idempotencyKey } } });
  if (existing) {
    if (existing.reprintOfId !== input.sourceBatchId) throw new BatchError("IDEMPOTENCY_MISMATCH", "Idempotency-Key já usada em outra solicitação");
    return { batchId: existing.id, created: false };
  }
  const source = await db.labelBatch.findFirst({
    where: { id: input.sourceBatchId, tenantId },
    include: { items: { where: { status: "GENERATED" }, orderBy: { position: "asc" } } },
  });
  if (!source) throw new BatchError("NOT_FOUND", "Lote não encontrado");
  const items = input.shipmentIds ? source.items.filter((i) => input.shipmentIds!.includes(i.shipmentId)) : source.items;
  if (items.length === 0) throw new BatchError("NOTHING_TO_BATCH", "Nenhuma etiqueta gerada para reimprimir");
  if (input.shipmentIds && items.length !== new Set(input.shipmentIds).size) {
    throw new BatchError("NOT_ELIGIBLE", "Envios informados não pertencem às etiquetas geradas deste lote");
  }
  const now = new Date();
  return db.$transaction(async (tx) => {
    await lockTenant(tx, tenantId);
    const batch = await tx.labelBatch.create({
      data: {
        tenantId,
        accountId: source.accountId,
        number: await nextNumber(tx, tenantId),
        kind: "REPRINT",
        status: "PENDING",
        idempotencyKey: input.idempotencyKey,
        reprintOfId: source.id,
        reprintReason: input.reason,
        createdById: input.userId,
        shipmentCount: items.length,
      },
    });
    let position = 0;
    for (const i of items) {
      const reusable = i.labelStorageKey && i.labelExpiresAt && i.labelExpiresAt > now;
      await tx.labelBatchItem.create({
        data: {
          tenantId,
          batchId: batch.id,
          shipmentId: i.shipmentId,
          position: ++position,
          reservationActive: false,
          snapshot: i.snapshot as Prisma.InputJsonValue,
          ...(reusable
            ? { labelStorageKey: i.labelStorageKey, labelSha256: i.labelSha256, labelPages: i.labelPages, labelExpiresAt: i.labelExpiresAt }
            : {}),
        },
      });
    }
    return { batchId: batch.id, created: true };
  });
}

/** Retry: somente itens com falha voltam a pendente; itens gerados e invalidados ficam como estão. */
export async function retryBatch(db: Db, tenantId: string, batchId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const batch = await tx.labelBatch.findFirst({ where: { id: batchId, tenantId } });
    if (!batch) throw new BatchError("NOT_FOUND", "Lote não encontrado");
    if (batch.status !== "PARTIAL" && batch.status !== "FAILED") throw new BatchError("INVALID_STATE", "Somente lotes parciais ou com falha podem ser refeitos");
    const res = await tx.labelBatchItem.updateMany({
      where: { batchId, tenantId, status: "FAILED" },
      data: { status: "PENDING", errorCode: null, errorMessage: null },
    });
    if (res.count === 0) throw new BatchError("NOTHING_TO_BATCH", "Não há itens com falha para refazer");
    await tx.labelBatch.update({ where: { id: batchId }, data: { status: "PENDING", leaseOwner: null, leaseExpiresAt: null, errorSummary: null } });
  });
}

/** Confirmação manual de impressão (PDF gerado não significa impresso). */
export async function confirmPrint(db: Db, tenantId: string, batchId: string, userId: string, shipmentIds?: string[]): Promise<number> {
  const batch = await db.labelBatch.findFirst({ where: { id: batchId, tenantId }, include: { items: { where: { status: "GENERATED" } } } });
  if (!batch) throw new BatchError("NOT_FOUND", "Lote não encontrado");
  const ids = batch.items.map((i) => i.shipmentId).filter((id) => !shipmentIds || shipmentIds.includes(id));
  if (shipmentIds && ids.length !== new Set(shipmentIds).size) throw new BatchError("NOT_ELIGIBLE", "Envios informados não têm etiqueta gerada neste lote");
  const res = await db.shipment.updateMany({
    where: { tenantId, id: { in: ids } },
    data: { printStatus: "CONFIRMED", printConfirmedAt: new Date(), printConfirmedById: userId },
  });
  return res.count;
}
