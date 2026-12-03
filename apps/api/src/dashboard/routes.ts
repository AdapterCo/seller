import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { authOf } from "../plugins/auth";
import { whatsappAvailability } from "../whatsapp/connection";
import { reportFilters, resolveReportQuery, runReport } from "../reports/routes";
import { previousTotals, salesByHour, salesReport } from "../reports/service";

const money = z.object({ currency: z.string(), amount: z.string() });
const DAY = 86_400_000;

const dashboardSchema = z.object({
  period: z.object({ from: z.string(), to: z.string(), timezone: z.string() }),
  sales: z.object({
    orders: z.number(),
    units: z.number(),
    gross: z.array(money),
    cancelled: z.number(),
    awaitingPayment: z.number(),
    fullOrders: z.number(),
    distinctProducts: z.number(),
    byDay: z.array(z.object({ day: z.string(), orders: z.number(), units: z.number(), gross: z.array(money) })),
    byHour: z.array(z.object({ hour: z.number(), orders: z.number(), gross: z.array(money) })),
    /** Mesmo trecho do período anterior (base da variação percentual). */
    previous: z.object({ orders: z.number(), units: z.number(), gross: z.array(money) }),
    topProducts: z.array(z.object({ sku: z.string().nullable(), title: z.string(), variationLabel: z.string().nullable(), units: z.number(), orders: z.number() })),
  }),
  /** Situação ATUAL das etiquetas (não depende do período). */
  backlog: z.object({ available: z.number(), waiting: z.number(), reserved: z.number(), failed: z.number(), generated: z.number(), generatedNotPrinted: z.number(), notApplicable: z.number() }),
  accounts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: z.enum(["ACTIVE", "RECONNECT_REQUIRED", "DISCONNECTED"]),
      lastSuccessAt: z.date().nullable(),
      lagSeconds: z.number().nullable(),
      lastErrorMessage: z.string().nullable(),
    }),
  ),
  lastSyncAt: z.date().nullable(),
  batches: z.object({
    attention: z.number(),
    recent: z.array(z.object({ id: z.string(), number: z.number().nullable(), status: z.string(), kind: z.string(), shipmentCount: z.number(), createdAt: z.date() })),
  }),
  deliveries: z.object({ enabled: z.boolean(), pending: z.number(), unknown: z.number(), failed: z.number() }),
});

/**
 * Painel: métricas reais do período (padrão: hoje no fuso da organização), pendências atuais de
 * etiquetas, saúde das contas/sincronização, lotes que exigem atenção e fila do WhatsApp.
 */
export const dashboardRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  app.get(
    "/dashboard/summary",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: { tags: ["dashboard"], querystring: reportFilters, response: { 200: dashboardSchema } },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const q = await resolveReportQuery(db, tenantId, req.query);
      const accountFilter = q.accountId ? { accountId: q.accountId } : {};
      const now = Date.now();
      const weekAgo = new Date(now - 7 * DAY);

      const [report, shipmentGroups, notPrinted, accounts, attention, recent, outbox, previous, byHour] = await Promise.all([
        runReport(() => salesReport(db, q)),
        db.shipment.groupBy({ by: ["labelApplicable", "labelState"], where: { tenantId, ...accountFilter }, _count: true }),
        db.shipment.count({ where: { tenantId, ...accountFilter, labelApplicable: true, labelState: "GENERATED", printStatus: "NOT_CONFIRMED" } }),
        db.marketplaceAccount.findMany({
          where: { tenantId, ...(q.accountId ? { id: q.accountId } : {}), status: { not: "DISCONNECTED" } },
          include: { syncState: true },
          orderBy: { createdAt: "asc" },
        }),
        db.labelBatch.count({
          where: {
            tenantId,
            ...accountFilter,
            createdAt: { gte: weekAgo },
            OR: [{ status: { in: ["PARTIAL", "FAILED"] } }, { items: { some: { errorCode: "CANCELLED_AFTER_BATCH" } } }],
          },
        }),
        db.labelBatch.findMany({ where: { tenantId, ...accountFilter }, orderBy: { createdAt: "desc" }, take: 5 }),
        db.outboxMessage.groupBy({ by: ["status"], where: { tenantId, status: { in: ["PENDING", "SENDING", "UNKNOWN", "FAILED"] } }, _count: true }),
        runReport(() => previousTotals(db, q)),
        runReport(() => salesByHour(db, q)),
      ]);

      const state = (s: string) => shipmentGroups.filter((g) => g.labelApplicable && g.labelState === s).reduce((n, g) => n + g._count, 0);
      const outboxCount = (...s: string[]) => outbox.filter((g) => s.includes(g.status)).reduce((n, g) => n + g._count, 0);
      const successes = accounts.map((a) => a.syncState?.lastSuccessAt).filter((d): d is Date => !!d);

      reply.header("Cache-Control", "no-store");
      return {
        period: { from: q.from, to: q.to, timezone: q.timezone },
        sales: {
          orders: report.orders,
          units: report.units,
          gross: report.gross,
          cancelled: report.cancelled,
          awaitingPayment: report.awaitingPayment,
          fullOrders: report.fullOrders,
          distinctProducts: report.distinctProducts,
          byDay: report.byDay,
          byHour,
          previous,
          topProducts: [...report.products]
            .sort((a, b) => b.units - a.units || a.title.localeCompare(b.title, "pt-BR"))
            .slice(0, 5)
            .map((p) => ({ sku: p.sku, title: p.title, variationLabel: p.variationLabel, units: p.units, orders: p.orders })),
        },
        backlog: {
          available: state("ELIGIBLE"),
          waiting: state("WAITING"),
          reserved: state("RESERVED"),
          failed: state("FAILED"),
          generated: state("GENERATED"),
          generatedNotPrinted: notPrinted,
          notApplicable: shipmentGroups.filter((g) => !g.labelApplicable).reduce((n, g) => n + g._count, 0),
        },
        accounts: accounts.map((a) => ({
          id: a.id,
          name: a.nickname ?? a.sellerId,
          status: a.status,
          lastSuccessAt: a.syncState?.lastSuccessAt ?? null,
          lagSeconds: a.syncState?.lastSuccessAt ? Math.round((now - a.syncState.lastSuccessAt.getTime()) / 1000) : null,
          lastErrorMessage: a.syncState?.lastErrorMessage ?? null,
        })),
        lastSyncAt: successes.length ? new Date(Math.max(...successes.map((d) => d.getTime()))) : null,
        batches: {
          attention,
          recent: recent.map((b) => ({ id: b.id, number: b.number, status: b.status, kind: b.kind, shipmentCount: b.shipmentCount, createdAt: b.createdAt })),
        },
        deliveries: { enabled: (await whatsappAvailability(db, app.whatsapp, tenantId)).enabled, pending: outboxCount("PENDING", "SENDING"), unknown: outboxCount("UNKNOWN"), failed: outboxCount("FAILED") },
      };
    },
  );
};
