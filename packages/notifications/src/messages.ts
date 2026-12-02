import type { Db } from "@adapter/db";
import { buildPicking, type ShipmentSnapshot } from "@adapter/expedition";
import { localDayRangeUtc, localParts } from "@adapter/shared/time";
import { enqueueMessage } from "./outbox";

export class NotificationError extends Error {
  readonly code: string;
  readonly details?: unknown;
  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = "NotificationError";
    this.code = code;
    this.details = details;
  }
}

const MAX_LINES = 15;
const dmy = (day: string) => day.split("-").reverse().join("/");

function header(accountName: string, now: Date, tz: string): string[] {
  const p = localParts(now, tz);
  return [`📦 CENTRAL DE EXPEDIÇÃO — ${accountName}`, `${dmy(p.day)} — ${p.time}`];
}

async function labelCounts(db: Db, tenantId: string, accountId: string) {
  const [eligible, waiting] = await Promise.all([
    db.shipment.count({ where: { tenantId, accountId, labelApplicable: true, labelState: { in: ["ELIGIBLE", "RESERVED", "GENERATED"] }, printStatus: "NOT_CONFIRMED" } }),
    db.shipment.count({ where: { tenantId, accountId, labelApplicable: true, labelState: "WAITING" } }),
  ]);
  return { eligible, waiting };
}

/** Texto do lote gerado a partir do snapshot real (sem dados de compradores). */
export async function buildBatchSummaryText(db: Db, tenantId: string, batchId: string, fileNames: string[], now = new Date()): Promise<string> {
  const batch = await db.labelBatch.findFirstOrThrow({
    where: { id: batchId, tenantId },
    include: { account: true, tenant: { select: { timezone: true } }, items: { where: { status: "GENERATED" }, orderBy: { position: "asc" } } },
  });
  const picking = buildPicking(batch.items.map((i) => i.snapshot as unknown as ShipmentSnapshot));
  const counts = await labelCounts(db, tenantId, batch.accountId);
  const lines = [
    ...header(batch.account.nickname ?? batch.account.sellerId, now, batch.tenant.timezone),
    `Lote ${batch.number ?? ""}${batch.kind === "REPRINT" ? " (REIMPRESSÃO)" : ""}: ${picking.totalShipments} envios`,
    `Pedidos confirmados: ${picking.totalOrders} | Unidades: ${picking.totalUnits}`,
    `Etiquetas disponíveis: ${counts.eligible} | Aguardando: ${counts.waiting}`,
    "Produtos para separação deste lote:",
    ...picking.lines.slice(0, MAX_LINES).map((l) => `${l.units}x ${l.sku ?? "(sem SKU)"} — ${l.title}${l.variationLabel ? ` (${l.variationLabel})` : ""}`),
    ...(picking.lines.length > MAX_LINES ? [`… e mais ${picking.lines.length - MAX_LINES} produto(s) na lista anexa`] : []),
  ];
  if (fileNames.length) lines.push(`Arquivos: ${fileNames.join(" e ")}`);
  return lines.join("\n");
}

/** Resumo do dia (período local [00:00, agora)); null quando não há o que informar. */
export async function buildDailySummaryText(db: Db, tenantId: string, accountId: string, now = new Date()): Promise<string | null> {
  const account = await db.marketplaceAccount.findFirstOrThrow({ where: { id: accountId, tenantId }, include: { tenant: { select: { timezone: true } } } });
  const tz = account.tenant.timezone;
  const today = localParts(now, tz).day;
  const { start } = localDayRangeUtc(today, today, tz);
  const valid = { tenantId, accountId, dateCreated: { gte: start, lt: now }, status: { notIn: ["cancelled", "invalid"] } };
  const [orders, units, cancelled, counts] = await Promise.all([
    db.order.count({ where: valid }),
    db.orderItem.aggregate({ where: { tenantId, order: valid }, _sum: { quantity: true } }),
    db.order.count({ where: { tenantId, accountId, cancelledAt: { gte: start, lt: now } } }),
    labelCounts(db, tenantId, accountId),
  ]);
  if (orders === 0 && counts.eligible === 0 && counts.waiting === 0 && cancelled === 0) return null;
  return [
    ...header(account.nickname ?? account.sellerId, now, tz),
    `Pedidos confirmados hoje: ${orders} | Unidades: ${units._sum.quantity ?? 0}`,
    `Cancelamentos hoje: ${cancelled}`,
    `Etiquetas disponíveis: ${counts.eligible} | Aguardando: ${counts.waiting}`,
  ].join("\n");
}

export interface QueueBatchInput {
  tenantId: string;
  batchId: string;
  recipientIds?: string[];
  scheduleRunId?: string | null;
  /** Necessário quando o lote tem envio cancelado após a geração. */
  acknowledgeReview?: boolean;
}

/**
 * Enfileira resumo + documentos do lote. Etiquetas (dados pessoais) só para destinatários com
 * permissão explícita; lista de separação e resumo para quem recebe relatórios. Repetir a chamada
 * não duplica mensagens (chaves idempotentes por lote/destinatário/tipo/arquivo).
 */
export async function queueBatchDelivery(db: Db, input: QueueBatchInput): Promise<{ messages: number; created: number }> {
  const { tenantId, batchId } = input;
  const batch = await db.labelBatch.findFirst({
    where: { id: batchId, tenantId },
    include: { files: { where: { deletedAt: null } }, items: { where: { errorCode: "CANCELLED_AFTER_BATCH" }, select: { id: true } } },
  });
  if (!batch) throw new NotificationError("NOT_FOUND", "Lote não encontrado");
  if (batch.status !== "READY" && batch.status !== "PARTIAL") throw new NotificationError("INVALID_STATE", "Somente lotes prontos ou parciais podem ser enviados");
  if (batch.items.length > 0 && !input.acknowledgeReview) {
    throw new NotificationError("REVIEW_REQUIRED", "Lote contém envio cancelado após a geração; revise antes de enviar");
  }
  const now = new Date();
  const files = batch.files.filter((f) => !f.expiresAt || f.expiresAt > now);
  const labels = files.filter((f) => f.kind === "LABELS_PDF").sort((a, b) => (a.volume ?? 0) - (b.volume ?? 0));
  const picking = files.find((f) => f.kind === "PICKING_PDF");
  if (labels.length === 0 && !picking) throw new NotificationError("FILES_EXPIRED", "Arquivos do lote expirados; reimprima para gerar novamente");

  const recipients = await db.recipient.findMany({
    where: {
      tenantId,
      status: "VERIFIED",
      ...(input.recipientIds ? { id: { in: input.recipientIds } } : { OR: [{ canReceiveReports: true }, { canReceiveLabels: true }] }),
    },
  });
  if (input.recipientIds) {
    const found = new Set(recipients.map((r) => r.id));
    const invalid = [...new Set(input.recipientIds)].filter((id) => !found.has(id));
    if (invalid.length) throw new NotificationError("NOT_ELIGIBLE", "Destinatários inexistentes ou não verificados", { recipientIds: invalid });
  }
  if (recipients.length === 0) throw new NotificationError("NO_RECIPIENTS", "Nenhum destinatário verificado para envio");

  let messages = 0;
  let created = 0;
  const add = async (recipientId: string, kind: "SUMMARY" | "LABELS" | "PICKING", keyPart: string, payload: Parameters<typeof enqueueMessage>[1]["payload"]) => {
    const r = await enqueueMessage(db, {
      tenantId,
      recipientId,
      kind,
      idempotencyKey: `batch:${batchId}:${recipientId}:${kind}:${keyPart}`,
      payload,
      batchId,
      scheduleRunId: input.scheduleRunId ?? null,
    });
    messages++;
    if (r.created) created++;
  };

  for (const r of recipients) {
    const mine = [...(r.canReceiveLabels ? labels : []), ...(picking && (r.canReceiveReports || r.canReceiveLabels) ? [picking] : [])];
    const text = await buildBatchSummaryText(db, tenantId, batchId, mine.map((f) => f.fileName));
    await add(r.id, "SUMMARY", "text", { type: "text", text });
    for (const f of mine) {
      await add(r.id, f.kind === "LABELS_PDF" ? "LABELS" : "PICKING", f.id, { type: "document", fileId: f.id, caption: f.fileName });
    }
  }
  return { messages, created };
}
