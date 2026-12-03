import type { Db } from "@adapter/db";
import type { NormalizedOrder } from "@adapter/shared/marketplace";
import { storedSettings } from "@adapter/shared/settings";
import type { MlApi } from "./api";
import { evaluateShipment } from "./eligibility";
import { MlApiError } from "./http";
import { AccountUnavailableError, ReconnectRequiredError, type TokenService } from "./tokens";

/**
 * Sincronização por polling (MVP sem webhook) — instrucao.md §6.
 * - Janela por data de atualização com sobreposição; a API considera só a hora, então o
 *   início é arredondado para baixo à hora cheia (mais sobreposição, nunca menos).
 * - Paginação completa da janela; se uma página falhar, o cursor NÃO avança.
 * - Janelas grandes são divididas ao meio para não depender de offsets altos.
 * - Upsert idempotente por (conta, id externo); itens por chave estável.
 * - Lease por conta em sync_states (lock entre processos; recupera jobs interrompidos
 *   quando o lease expira).
 * - Reconciliação: últimos N dias + envios/pedidos ainda abertos consultados por ID.
 */
export interface SyncConfig {
  initialImportDays: number;
  reconcileDays: number;
  overlapMs: number;
  pageSize: number;
  /** Acima disto a janela é dividida (limite conservador de offset). */
  maxWindowResults: number;
  leaseMs: number;
  reconcileMaxOpen: number;
}

export const DEFAULT_SYNC_CONFIG: SyncConfig = {
  initialImportDays: 7,
  reconcileDays: 7,
  overlapMs: 15 * 60_000,
  pageSize: 50,
  maxWindowResults: 1000,
  leaseMs: 10 * 60_000,
  reconcileMaxOpen: 500,
};

export interface SyncDeps {
  db: Db;
  api: MlApi;
  tokens: TokenService;
  workerId: string;
  config?: Partial<SyncConfig>;
  now?: () => Date;
}

export type SyncOutcome =
  | { result: "SUCCEEDED"; runId: string; orders: number; shipments: number; pages: number; initial: boolean }
  | { result: "SKIPPED_LOCKED" }
  | { result: "ACCOUNT_INACTIVE"; status: string }
  | { result: "RECONNECT_REQUIRED"; runId: string }
  | { result: "FAILED"; runId: string; errorCode: string; retryable: boolean };

const HOUR = 3600_000;
const floorHour = (d: Date) => new Date(Math.floor(d.getTime() / HOUR) * HOUR);
const OPEN_ORDER_STATUSES = ["confirmed", "payment_required", "payment_in_process", "partially_paid", "pending_cancel"];
const FINAL_SHIPMENT_STATUSES = ["delivered", "not_delivered", "cancelled"];

function sanitize(err: unknown): { code: string; message: string; retryable: boolean } {
  if (err instanceof MlApiError) return { code: err.code, message: err.message, retryable: err.retryable };
  if (err instanceof ReconnectRequiredError) return { code: "RECONNECT_REQUIRED", message: err.message, retryable: false };
  if (err instanceof AccountUnavailableError) return { code: "ACCOUNT_UNAVAILABLE", message: err.message, retryable: false };
  // Erros internos: apenas o nome da classe, nunca a mensagem (pode conter dados).
  return { code: "INTERNAL", message: `Erro interno (${(err as Error)?.name ?? "desconhecido"})`, retryable: true };
}

export async function syncAccount(
  deps: SyncDeps,
  job: { tenantId: string; accountId: string; kind: "AUTO" | "RECONCILE" },
): Promise<SyncOutcome> {
  const cfg = { ...DEFAULT_SYNC_CONFIG, ...deps.config };
  const now = deps.now ?? (() => new Date());
  const { db } = deps;
  const { tenantId, accountId } = job;

  const account = await db.marketplaceAccount.findFirst({ where: { id: accountId, tenantId }, include: { tenant: { select: { settings: true } } } });
  if (!account) return { result: "ACCOUNT_INACTIVE", status: "NOT_FOUND" };
  if (account.status !== "ACTIVE") return { result: "ACCOUNT_INACTIVE", status: account.status };

  // ── Lease por conta ──
  const startedAt = now();
  // Insert idempotente (ON CONFLICT DO NOTHING): seguro sob execuções concorrentes.
  await db.syncState.createMany({ data: [{ tenantId, accountId }], skipDuplicates: true });
  const acquired = await db.syncState.updateMany({
    where: { accountId, tenantId, OR: [{ lockedUntil: null }, { lockedUntil: { lt: startedAt } }] },
    data: { lockOwner: deps.workerId, lockedUntil: new Date(startedAt.getTime() + cfg.leaseMs), lastAttemptAt: startedAt },
  });
  if (acquired.count === 0) return { result: "SKIPPED_LOCKED" };
  const extendLease = () =>
    db.syncState.updateMany({
      where: { accountId, lockOwner: deps.workerId },
      data: { lockedUntil: new Date(now().getTime() + cfg.leaseMs) },
    });

  const state = await db.syncState.findUniqueOrThrow({ where: { accountId } });
  const initial = !state.initialImportDone || !state.cursorAt;
  const windowTo = startedAt;
  const windowFrom = floorHour(
    job.kind === "RECONCILE"
      ? new Date(windowTo.getTime() - cfg.reconcileDays * 24 * HOUR)
      : initial
        ? new Date(windowTo.getTime() - (storedSettings(account.tenant.settings).initialImportDays ?? cfg.initialImportDays) * 24 * HOUR)
        : new Date(state.cursorAt!.getTime() - cfg.overlapMs),
  );

  const run = await db.syncRun.create({
    data: {
      tenantId,
      accountId,
      kind: job.kind === "RECONCILE" ? "RECONCILE" : initial ? "INITIAL" : "INCREMENTAL",
      windowFrom,
      windowTo,
    },
  });
  const metrics = { pages: 0, orders: 0, shipments: 0 };
  const touchedShipments = new Set<string>();

  // ── Chamadas autenticadas: 401 → renova uma vez e repete ──
  let token = await deps.tokens.getAccessToken(tenantId, accountId).catch((err: unknown) => err as Error);
  const withToken = async <T>(fn: (t: string) => Promise<T>): Promise<T> => {
    if (token instanceof Error) throw token;
    try {
      return await fn(token);
    } catch (err) {
      if (err instanceof MlApiError && err.status === 401) {
        token = await deps.tokens.getAccessToken(tenantId, accountId, token);
        return fn(token);
      }
      throw err;
    }
  };

  async function upsertOrders(orders: NormalizedOrder[]): Promise<Map<string, string[]>> {
    const byShipment = new Map<string, string[]>();
    for (const o of orders) {
      const orderId = await db.$transaction(async (tx) => {
        const data = {
          packId: o.packId,
          status: o.status,
          statusDetail: o.statusDetail,
          paymentStatus: o.paymentStatus,
          currency: o.currency,
          totalAmount: o.totalAmount,
          paidAmount: o.paidAmount,
          tags: o.tags,
          dateCreated: o.dateCreated,
          dateClosed: o.dateClosed,
          dateUpdated: o.dateUpdated,
          cancelledAt: o.status === "cancelled" ? (o.dateUpdated ?? now()) : null,
        };
        const saved = await tx.order.upsert({
          where: { accountId_externalId: { accountId, externalId: o.externalId } },
          create: { tenantId, accountId, externalId: o.externalId, ...data },
          update: data,
        });
        for (const it of o.items) {
          const itemData = {
            itemId: it.itemId,
            variationId: it.variationId,
            sku: it.sku,
            title: it.title,
            variationLabel: it.variationLabel,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
          };
          await tx.orderItem.upsert({
            where: { orderId_lineKey: { orderId: saved.id, lineKey: it.lineKey } },
            create: { tenantId, orderId: saved.id, lineKey: it.lineKey, ...itemData },
            update: itemData,
          });
        }
        await tx.orderItem.deleteMany({ where: { orderId: saved.id, lineKey: { notIn: o.items.map((i) => i.lineKey) } } });
        return saved.id;
      });
      metrics.orders++;
      if (o.shipmentExternalId) {
        const list = byShipment.get(o.shipmentExternalId) ?? [];
        list.push(orderId);
        byShipment.set(o.shipmentExternalId, list);
      }
    }
    return byShipment;
  }

  async function syncShipment(externalId: string, orderIds: string[]): Promise<void> {
    let shipment;
    try {
      shipment = await withToken((t) => deps.api.getShipment(t, externalId));
    } catch (err) {
      if (err instanceof MlApiError && (err.status === 404 || err.status === 403)) {
        // Recurso indisponível/sem permissão: registra motivo sem inventar estado.
        await db.shipment.upsert({
          where: { accountId_externalId: { accountId, externalId } },
          create: { tenantId, accountId, externalId, labelReason: `Envio indisponível na API (${err.status})` },
          update: { labelReason: `Envio indisponível na API (${err.status})` },
        });
        return;
      }
      throw err;
    }
    await db.$transaction(async (tx) => {
      const saved = await tx.shipment.upsert({
        where: { accountId_externalId: { accountId, externalId } },
        create: {
          tenantId,
          accountId,
          externalId,
          status: shipment.status,
          substatus: shipment.substatus,
          logisticType: shipment.logisticType,
          mode: shipment.mode,
          dateCreated: shipment.dateCreated,
          lastUpdated: shipment.lastUpdated,
        },
        update: {
          status: shipment.status,
          substatus: shipment.substatus,
          logisticType: shipment.logisticType,
          mode: shipment.mode,
          lastUpdated: shipment.lastUpdated,
        },
      });
      for (const orderId of orderIds) {
        await tx.orderShipment.upsert({
          where: { orderId_shipmentId: { orderId, shipmentId: saved.id } },
          create: { tenantId, orderId, shipmentId: saved.id },
          update: {},
        });
      }
      const linked = await tx.order.findMany({
        where: { tenantId, shipments: { some: { shipmentId: saved.id } } },
        select: { status: true },
      });
      const ev = evaluateShipment(shipment, linked.map((o) => o.status));
      // Estados geridos por lotes (etapa 3) só mudam se o envio for invalidado.
      const managed = saved.labelState === "RESERVED" || saved.labelState === "GENERATED" || saved.labelState === "FAILED";
      const nextState = ev.state === "INVALIDATED" ? "INVALIDATED" : managed ? saved.labelState : ev.state;
      if (nextState === "INVALIDATED" && saved.labelState !== "INVALIDATED") {
        // Cancelamento posterior: invalida o envio nos lotes, libera a reserva e sinaliza o
        // lote para revisão (não deve ser enviado/impresso sem conferência).
        const affected = await tx.labelBatchItem.findMany({
          where: { tenantId, shipmentId: saved.id, status: { in: ["PENDING", "GENERATED", "FAILED"] } },
          select: { id: true, batchId: true },
        });
        if (affected.length) {
          await tx.labelBatchItem.updateMany({
            where: { id: { in: affected.map((a) => a.id) } },
            data: { status: "INVALIDATED", reservationActive: false, errorCode: "CANCELLED_AFTER_BATCH", errorMessage: ev.reason },
          });
          for (const batchId of new Set(affected.map((a) => a.batchId))) {
            await tx.labelBatch.update({
              where: { id: batchId },
              data: { errorSummary: `Envio ${externalId} cancelado após inclusão no lote — revisar antes de imprimir/enviar` },
            });
            await tx.auditLog.create({
              data: { tenantId, action: "batch.shipment_invalidated", targetType: "label_batch", targetId: batchId, metadata: { shipmentExternalId: externalId } },
            });
          }
        }
      }
      await tx.shipment.update({
        where: { id: saved.id },
        data: {
          labelApplicable: ev.applicable,
          labelState: nextState,
          labelReason: ev.reason,
          invalidatedAt: nextState === "INVALIDATED" ? (saved.invalidatedAt ?? now()) : null,
        },
      });
    });
    touchedShipments.add(externalId);
    metrics.shipments++;
  }

  async function processWindow(from: Date, to: Date): Promise<void> {
    const first = await withToken((t) =>
      deps.api.searchOrdersUpdated(t, account!.sellerId, { from, to }, { offset: 0, limit: cfg.pageSize }),
    );
    metrics.pages++;
    if (first.total > cfg.maxWindowResults && to.getTime() - from.getTime() > HOUR) {
      const mid = floorHour(new Date((from.getTime() + to.getTime()) / 2));
      const split = mid.getTime() <= from.getTime() ? new Date(from.getTime() + HOUR) : mid;
      await processWindow(from, split);
      await processWindow(split, to);
      return;
    }
    const all = new Map<string, string[]>();
    const collect = (m: Map<string, string[]>) => {
      for (const [k, v] of m) all.set(k, [...(all.get(k) ?? []), ...v]);
    };
    collect(await upsertOrders(first.orders));
    for (let offset = cfg.pageSize; offset < first.total; offset += cfg.pageSize) {
      const page = await withToken((t) =>
        deps.api.searchOrdersUpdated(t, account!.sellerId, { from, to }, { offset, limit: cfg.pageSize }),
      );
      metrics.pages++;
      collect(await upsertOrders(page.orders));
      await extendLease();
    }
    for (const [shipmentId, orderIds] of all) {
      await syncShipment(shipmentId, [...new Set(orderIds)]);
    }
    await extendLease();
  }

  async function reconcileOpen(): Promise<void> {
    const openShipments = await db.shipment.findMany({
      where: {
        tenantId,
        accountId,
        labelApplicable: true,
        OR: [{ status: null }, { status: { notIn: FINAL_SHIPMENT_STATUSES } }],
      },
      select: { externalId: true, orders: { select: { orderId: true } } },
      take: cfg.reconcileMaxOpen,
      orderBy: { updatedAt: "asc" },
    });
    for (const s of openShipments) {
      if (touchedShipments.has(s.externalId)) continue;
      await syncShipment(
        s.externalId,
        s.orders.map((o) => o.orderId),
      );
    }
    const openOrders = await db.order.findMany({
      where: { tenantId, accountId, status: { in: OPEN_ORDER_STATUSES } },
      select: { externalId: true },
      take: cfg.reconcileMaxOpen,
      orderBy: { updatedAt: "asc" },
    });
    for (const o of openOrders) {
      const fresh = await withToken((t) => deps.api.getOrder(t, o.externalId));
      const byShipment = await upsertOrders([fresh]);
      for (const [sid, ids] of byShipment) await syncShipment(sid, ids);
    }
  }

  try {
    await processWindow(windowFrom, windowTo);
    if (job.kind === "RECONCILE") await reconcileOpen();

    const finishedAt = now();
    await db.$transaction([
      db.syncRun.update({
        where: { id: run.id },
        data: {
          status: "SUCCEEDED",
          finishedAt,
          pagesFetched: metrics.pages,
          ordersUpserted: metrics.orders,
          shipmentsUpserted: metrics.shipments,
        },
      }),
      db.syncState.update({
        where: { accountId },
        data: {
          // Cursor só avança após toda a janela processada com sucesso.
          ...(job.kind === "RECONCILE" ? { lastReconcileAt: finishedAt } : { cursorAt: windowTo, initialImportDone: true }),
          lastSuccessAt: finishedAt,
          lastErrorCode: null,
          lastErrorMessage: null,
          lockOwner: null,
          lockedUntil: null,
        },
      }),
    ]);
    return { result: "SUCCEEDED", runId: run.id, initial, ...metrics };
  } catch (err) {
    const e = sanitize(err);
    await db.$transaction([
      db.syncRun.update({
        where: { id: run.id },
        data: {
          status: "FAILED",
          finishedAt: now(),
          pagesFetched: metrics.pages,
          ordersUpserted: metrics.orders,
          shipmentsUpserted: metrics.shipments,
          errorCode: e.code,
          errorMessage: e.message.slice(0, 300),
        },
      }),
      db.syncState.update({
        where: { accountId },
        data: { lastErrorCode: e.code, lastErrorMessage: e.message.slice(0, 300), lockOwner: null, lockedUntil: null },
      }),
    ]);
    if (err instanceof ReconnectRequiredError || err instanceof AccountUnavailableError) {
      return { result: "RECONNECT_REQUIRED", runId: run.id };
    }
    return { result: "FAILED", runId: run.id, errorCode: e.code, retryable: e.retryable };
  }
}
