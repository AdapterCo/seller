import { BatchError, buildPicking, confirmPrint, createNormalBatch, createReprintBatch, retryBatch, type ShipmentSnapshot } from "@adapter/expedition";
import { AppError, can, Errors } from "@adapter/shared";
import { batchJobId, JOBS, type GenerateBatchJob } from "@adapter/shared/queues";
import { isValidDay, localDayRangeUtc, todayIn } from "@adapter/shared/time";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { auditFromRequest } from "../audit/service";
import { pageArgs, pageQuery, toPage } from "../lib/pagination";
import { authOf } from "../plugins/auth";

export interface BatchQueue {
  add(name: string, data: GenerateBatchJob, opts: { jobId: string; removeOnComplete: boolean; removeOnFail: boolean; attempts: number; backoff: { type: "exponential"; delay: number } }): Promise<unknown>;
}

const BATCH_STATUS = ["PENDING", "PROCESSING", "READY", "PARTIAL", "FAILED", "INVALIDATED"] as const;
const ITEM_STATUS = ["PENDING", "GENERATED", "FAILED", "INVALIDATED"] as const;
const FILE_KINDS = ["LABELS_PDF", "PICKING_PDF", "PICKING_CSV", "REPORT_CSV", "REPORT_PDF"] as const;

function mapBatchError(err: unknown): never {
  if (err instanceof BatchError) {
    const status = err.code === "NOT_FOUND" ? 404 : 409;
    throw new AppError(status, err.code, err.message, err.details);
  }
  throw err;
}

const day = z.string().refine(isValidDay, "Data no formato AAAA-MM-DD");

const idempotencyHeader = z.object({ "idempotency-key": z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9_.:-]+$/) });

const batchSummary = z.object({
  id: z.string(),
  number: z.number().nullable(),
  kind: z.enum(["NORMAL", "REPRINT"]),
  status: z.enum(BATCH_STATUS),
  accountId: z.string(),
  accountName: z.string(),
  shipmentCount: z.number(),
  counts: z.object({ pending: z.number(), generated: z.number(), failed: z.number(), invalidated: z.number() }),
  errorSummary: z.string().nullable(),
  reprintOfId: z.string().nullable(),
  reprintReason: z.string().nullable(),
  createdByName: z.string().nullable(),
  /** Criado por agendamento (SCHEDULED) ou por usuário (MANUAL). */
  origin: z.enum(["MANUAL", "SCHEDULED"]),
  createdAt: z.date(),
  finishedAt: z.date().nullable(),
});

export const batchRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  async function enqueue(tenantId: string, batchId: string) {
    if (!app.batchQueue) return false;
    await app.batchQueue.add(JOBS.generateBatch, { tenantId, batchId }, {
      jobId: batchJobId(batchId),
      removeOnComplete: true,
      removeOnFail: true,
      attempts: 3,
      backoff: { type: "exponential", delay: 30_000 },
    });
    return true;
  }

  async function summaries(tenantId: string, where: object, args: object) {
    const rows = await db.labelBatch.findMany({
      where: { tenantId, ...where },
      include: { account: { select: { nickname: true, sellerId: true } } },
      orderBy: { createdAt: "desc" },
      ...args,
    });
    const ids = rows.map((r) => r.id);
    const counts = await db.labelBatchItem.groupBy({ by: ["batchId", "status"], where: { tenantId, batchId: { in: ids } }, _count: true });
    const creators = await db.membership.findMany({
      where: { tenantId, userId: { in: rows.map((r) => r.createdById).filter((v): v is string => !!v) } },
      select: { userId: true, user: { select: { name: true } } },
    });
    const names = new Map(creators.map((c) => [c.userId, c.user.name]));
    return rows.map((b) => {
      const c = (s: string) => counts.find((x) => x.batchId === b.id && x.status === s)?._count ?? 0;
      return {
        id: b.id,
        number: b.number,
        kind: b.kind,
        status: b.status,
        accountId: b.accountId,
        accountName: b.account.nickname ?? b.account.sellerId,
        shipmentCount: b.shipmentCount,
        counts: { pending: c("PENDING"), generated: c("GENERATED"), failed: c("FAILED"), invalidated: c("INVALIDATED") },
        errorSummary: b.errorSummary,
        reprintOfId: b.reprintOfId,
        reprintReason: b.reprintReason,
        createdByName: b.createdById ? (names.get(b.createdById) ?? null) : null,
        origin: b.scheduleRunId ? ("SCHEDULED" as const) : ("MANUAL" as const),
        createdAt: b.createdAt,
        finishedAt: b.finishedAt,
      };
    });
  }

  app.post(
    "/batches",
    {
      preHandler: app.requirePermission("shipping:operate"),
      schema: {
        tags: ["batches"],
        headers: idempotencyHeader,
        body: z.object({ accountId: z.uuid(), shipmentIds: z.array(z.uuid()).min(1).max(1000).optional() }),
        response: { 202: z.object({ batchId: z.string(), created: z.boolean(), queued: z.boolean() }) },
      },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const auth = authOf(req);
      const res = await createNormalBatch(db, {
        tenantId: auth.tenantId,
        accountId: req.body.accountId,
        userId: auth.userId,
        idempotencyKey: req.headers["idempotency-key"],
        shipmentIds: req.body.shipmentIds,
      }).catch(mapBatchError);
      if (res.created) {
        await auditFromRequest(db, req, { action: "batch.create", targetType: "label_batch", targetId: res.batchId, metadata: { selected: req.body.shipmentIds?.length ?? null } });
      }
      const queued = await enqueue(auth.tenantId, res.batchId);
      return reply.status(202).send({ ...res, queued });
    },
  );

  app.get(
    "/batches",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: {
        tags: ["batches"],
        querystring: pageQuery.extend({ accountId: z.uuid().optional(), status: z.enum(BATCH_STATUS).optional(), from: day.optional(), to: day.optional() }),
        response: { 200: z.object({ items: z.array(batchSummary), nextCursor: z.string().nullable() }) },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const { from, to } = req.query;
      let createdAt: { gte: Date; lt: Date } | undefined;
      if (from || to) {
        const { timezone } = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
        try {
          const range = localDayRangeUtc(from ?? to!, to ?? from!, timezone);
          createdAt = { gte: range.start, lt: range.end };
        } catch {
          throw Errors.badRequest("Período inválido");
        }
      }
      const where = { ...(createdAt ? { createdAt } : {}), ...(req.query.accountId ? { accountId: req.query.accountId } : {}), ...(req.query.status ? { status: req.query.status } : {}) };
      const rows = await summaries(tenantId, where, pageArgs(req.query));
      return toPage(rows, req.query.limit);
    },
  );

  const idParams = z.object({ batchId: z.uuid() });

  app.get(
    "/batches/:batchId",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: {
        tags: ["batches"],
        params: idParams,
        response: {
          200: batchSummary.extend({
            items: z.array(
              z.object({
                shipmentId: z.string(),
                shipmentExternalId: z.string(),
                position: z.number(),
                status: z.enum(ITEM_STATUS),
                errorCode: z.string().nullable(),
                errorMessage: z.string().nullable(),
                pageStart: z.number().nullable(),
                pageCount: z.number().nullable(),
                printStatus: z.enum(["NOT_CONFIRMED", "CONFIRMED"]),
                orderExternalIds: z.array(z.string()),
                units: z.number(),
              }),
            ),
            files: z.array(
              z.object({
                id: z.string(),
                kind: z.enum(FILE_KINDS),
                fileName: z.string(),
                bytes: z.number(),
                pages: z.number().nullable(),
                volume: z.number().nullable(),
                expiresAt: z.date().nullable(),
                available: z.boolean(),
                canDownload: z.boolean(),
              }),
            ),
          }),
        },
      },
    },
    async (req, reply) => {
      const auth = authOf(req);
      const [summary] = await summaries(auth.tenantId, { id: req.params.batchId }, {});
      if (!summary) throw Errors.notFound("Lote não encontrado");
      const [items, files] = await Promise.all([
        db.labelBatchItem.findMany({ where: { batchId: summary.id, tenantId: auth.tenantId }, include: { shipment: true }, orderBy: { position: "asc" } }),
        db.fileArtifact.findMany({ where: { batchId: summary.id, tenantId: auth.tenantId }, orderBy: [{ createdAt: "desc" }, { kind: "asc" }] }),
      ]);
      const now = new Date();
      reply.header("Cache-Control", "no-store");
      return {
        ...summary,
        items: items.map((i) => {
          const snap = i.snapshot as { orders?: { externalId: string }[]; items?: { quantity: number }[] };
          return {
            shipmentId: i.shipmentId,
            shipmentExternalId: i.shipment.externalId,
            position: i.position,
            status: i.status,
            errorCode: i.errorCode,
            errorMessage: i.errorMessage,
            pageStart: i.pageStart,
            pageCount: i.pageCount,
            printStatus: i.shipment.printStatus,
            orderExternalIds: (snap.orders ?? []).map((o) => o.externalId),
            units: (snap.items ?? []).reduce((n, x) => n + x.quantity, 0),
          };
        }),
        files: files
          .filter((f) => !f.deletedAt || f.expiresAt)
          .map((f) => ({
            id: f.id,
            kind: f.kind,
            fileName: f.fileName,
            bytes: f.bytes,
            pages: f.pages,
            volume: f.volume,
            expiresAt: f.expiresAt,
            available: !f.deletedAt && (!f.expiresAt || f.expiresAt > now),
            canDownload: f.kind === "LABELS_PDF" ? can(auth.role, "labels:read") : true,
          })),
      };
    },
  );

  /** Separação na tela: mesmo snapshot do PDF/CSV (só envios com etiqueta gerada e ainda válidos). */
  app.get(
    "/batches/:batchId/picking",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: {
        tags: ["batches"],
        params: idParams,
        response: {
          200: z.object({
            lines: z.array(
              z.object({
                key: z.string(),
                sku: z.string().nullable(),
                itemId: z.string(),
                variationId: z.string().nullable(),
                title: z.string(),
                variationLabel: z.string().nullable(),
                units: z.number(),
                orders: z.array(z.string()),
                shipments: z.array(z.string()),
              }),
            ),
            totalUnits: z.number(),
            totalShipments: z.number(),
            totalOrders: z.number(),
          }),
        },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const batch = await db.labelBatch.findFirst({ where: { id: req.params.batchId, tenantId }, select: { id: true } });
      if (!batch) throw Errors.notFound("Lote não encontrado");
      const items = await db.labelBatchItem.findMany({ where: { batchId: batch.id, tenantId, status: "GENERATED" }, select: { snapshot: true }, orderBy: { position: "asc" } });
      return buildPicking(items.map((i) => i.snapshot as unknown as ShipmentSnapshot));
    },
  );

  app.post(
    "/batches/:batchId/retry",
    {
      preHandler: app.requirePermission("shipping:operate"),
      schema: { tags: ["batches"], params: idParams, response: { 202: z.object({ batchId: z.string(), queued: z.boolean() }) } },
    },
    async (req, reply) => {
      const auth = authOf(req);
      await retryBatch(db, auth.tenantId, req.params.batchId).catch(mapBatchError);
      await auditFromRequest(db, req, { action: "batch.retry", targetType: "label_batch", targetId: req.params.batchId });
      return reply.status(202).send({ batchId: req.params.batchId, queued: await enqueue(auth.tenantId, req.params.batchId) });
    },
  );

  app.post(
    "/batches/:batchId/reprint",
    {
      preHandler: app.requirePermission("labels:reprint"),
      schema: {
        tags: ["batches"],
        params: idParams,
        headers: idempotencyHeader,
        body: z.object({ reason: z.string().trim().min(5).max(300), shipmentIds: z.array(z.uuid()).min(1).max(1000).optional() }),
        response: { 202: z.object({ batchId: z.string(), created: z.boolean(), queued: z.boolean() }) },
      },
    },
    async (req, reply) => {
      const auth = authOf(req);
      const res = await createReprintBatch(db, {
        tenantId: auth.tenantId,
        sourceBatchId: req.params.batchId,
        reason: req.body.reason,
        userId: auth.userId,
        idempotencyKey: req.headers["idempotency-key"],
        shipmentIds: req.body.shipmentIds,
      }).catch(mapBatchError);
      if (res.created) {
        await auditFromRequest(db, req, {
          action: "batch.reprint",
          targetType: "label_batch",
          targetId: res.batchId,
          metadata: { sourceBatchId: req.params.batchId, reason: req.body.reason, shipments: req.body.shipmentIds?.length ?? null },
        });
      }
      return reply.status(202).send({ ...res, queued: await enqueue(auth.tenantId, res.batchId) });
    },
  );

  app.post(
    "/batches/:batchId/confirm-print",
    {
      preHandler: app.requirePermission("shipping:operate"),
      schema: {
        tags: ["batches"],
        params: idParams,
        body: z.object({ shipmentIds: z.array(z.uuid()).min(1).max(1000).optional() }).default({}),
        response: { 200: z.object({ confirmed: z.number() }) },
      },
    },
    async (req) => {
      const auth = authOf(req);
      const confirmed = await confirmPrint(db, auth.tenantId, req.params.batchId, auth.userId, req.body.shipmentIds).catch(mapBatchError);
      await auditFromRequest(db, req, { action: "batch.confirm_print", targetType: "label_batch", targetId: req.params.batchId, metadata: { confirmed } });
      return { confirmed };
    },
  );

  app.get(
    "/shipments/summary",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: {
        tags: ["batches"],
        querystring: z.object({ accountId: z.uuid().optional() }),
        response: {
          200: z.object({
            eligible: z.number(),
            waiting: z.number(),
            reserved: z.number(),
            generated: z.number(),
            failed: z.number(),
            invalidated: z.number(),
            notApplicable: z.number(),
            printConfirmed: z.number(),
            /** Lotes criados hoje (fuso da organização). */
            batchesToday: z.number(),
          }),
        },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      if (req.query.accountId && !(await db.marketplaceAccount.findFirst({ where: { id: req.query.accountId, tenantId }, select: { id: true } }))) {
        throw Errors.notFound("Conta não encontrada");
      }
      const base = { tenantId, ...(req.query.accountId ? { accountId: req.query.accountId } : {}) };
      const groups = await db.shipment.groupBy({ by: ["labelApplicable", "labelState"], where: base, _count: true });
      const { timezone } = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
      const today = todayIn(timezone);
      const { start, end } = localDayRangeUtc(today, today, timezone);
      const c = (state: string) => groups.filter((g) => g.labelApplicable && g.labelState === state).reduce((n, g) => n + g._count, 0);
      return {
        eligible: c("ELIGIBLE"),
        waiting: c("WAITING"),
        reserved: c("RESERVED"),
        generated: c("GENERATED"),
        failed: c("FAILED"),
        invalidated: c("INVALIDATED"),
        notApplicable: groups.filter((g) => !g.labelApplicable).reduce((n, g) => n + g._count, 0),
        batchesToday: await db.labelBatch.count({ where: { ...base, createdAt: { gte: start, lt: end } } }),
        printConfirmed: await db.shipment.count({ where: { ...base, labelState: "GENERATED", printStatus: "CONFIRMED" } }),
      };
    },
  );
};
