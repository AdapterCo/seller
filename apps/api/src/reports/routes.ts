import type { Db } from "@adapter/db";
import { Errors } from "@adapter/shared";
import { isValidDay, todayIn } from "@adapter/shared/time";
import { storedSettings } from "@adapter/shared/settings";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { auditFromRequest } from "../audit/service";
import { authOf } from "../plugins/auth";
import { ordersCsv, productsCsv, ReportError, salesReport, type SalesReportQuery } from "./service";

const day = z.string().refine(isValidDay, "Data no formato AAAA-MM-DD");
const money = z.object({ currency: z.string(), amount: z.string() });
const MAX_PRODUCTS_IN_RESPONSE = 1000;

export const reportFilters = z.object({
  accountId: z.uuid().optional(),
  from: day.optional(),
  to: day.optional(),
  status: z
    .string()
    .regex(/^[a-z_]{1,32}$/, "Status inválido")
    .optional(),
});
export type ReportFilters = z.infer<typeof reportFilters>;

export const salesReportSchema = z.object({
  period: z.object({ from: z.string(), to: z.string(), timezone: z.string(), start: z.date(), end: z.date() }),
  orders: z.number(),
  awaitingPayment: z.number(),
  fullOrders: z.number(),
  units: z.number(),
  distinctProducts: z.number(),
  gross: z.array(money),
  cancelled: z.number(),
  labels: z.object({
    available: z.number(),
    waiting: z.number(),
    reserved: z.number(),
    generated: z.number(),
    printConfirmed: z.number(),
    failed: z.number(),
    invalidated: z.number(),
    notApplicable: z.number(),
  }),
  byDay: z.array(z.object({ day: z.string(), orders: z.number(), units: z.number(), gross: z.array(money) })),
  byAccount: z.array(z.object({ accountId: z.string(), name: z.string(), orders: z.number(), units: z.number(), gross: z.array(money) })),
  products: z.array(
    z.object({
      key: z.string(),
      sku: z.string().nullable(),
      itemId: z.string(),
      variationId: z.string().nullable(),
      title: z.string(),
      variationLabel: z.string().nullable(),
      currency: z.string(),
      units: z.number(),
      orders: z.number(),
      gross: z.string(),
    }),
  ),
  productsTruncated: z.boolean(),
});

const exportItem = z.object({ id: z.string(), fileName: z.string(), bytes: z.number(), createdAt: z.date(), expiresAt: z.date().nullable(), available: z.boolean() });

/** Valida conta e período no contexto da organização; período padrão = hoje (fuso da organização). */
export async function resolveReportQuery(db: Db, tenantId: string, f: ReportFilters): Promise<SalesReportQuery> {
  if (f.accountId && !(await db.marketplaceAccount.findFirst({ where: { id: f.accountId, tenantId }, select: { id: true } }))) {
    throw Errors.notFound("Conta não encontrada");
  }
  const { timezone } = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
  const today = todayIn(timezone);
  return { tenantId, timezone, from: f.from ?? f.to ?? today, to: f.to ?? f.from ?? today, accountId: f.accountId, status: f.status };
}

/** Erros de período/tamanho viram 400 com mensagem clara. */
export async function runReport<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ReportError) throw Errors.badRequest(err.message);
    throw err;
  }
}

export const reportRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  app.get(
    "/reports/sales",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: { tags: ["reports"], querystring: reportFilters, response: { 200: salesReportSchema } },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const q = await resolveReportQuery(db, tenantId, req.query);
      const report = await runReport(() => salesReport(db, q));
      reply.header("Cache-Control", "no-store");
      return { ...report, products: report.products.slice(0, MAX_PRODUCTS_IN_RESPONSE), productsTruncated: report.products.length > MAX_PRODUCTS_IN_RESPONSE };
    },
  );

  /**
   * Gera CSV privado (storage + FileArtifact com retenção) e devolve o ID para download autenticado
   * em /files/:id/download. Síncrono: limitado a 366 dias e 200 mil linhas.
   */
  app.post(
    "/reports/export",
    {
      preHandler: app.requirePermission("sales:read"),
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        tags: ["reports"],
        body: reportFilters.extend({ type: z.enum(["products", "orders"]) }),
        response: { 201: z.object({ fileId: z.string(), fileName: z.string(), bytes: z.number(), rows: z.number() }) },
      },
    },
    async (req, reply) => {
      const auth = authOf(req);
      const q = await resolveReportQuery(db, auth.tenantId, req.body);
      const { csv, rows } = await runReport(async () => {
        if (req.body.type === "orders") return ordersCsv(db, q);
        const report = await salesReport(db, q);
        return { csv: productsCsv(report), rows: report.products.length };
      });
      const obj = await app.storage.put(Buffer.from(csv, "utf8"), { prefix: "reports" });
      const range = q.from === q.to ? q.from : `${q.from}_a_${q.to}`;
      const fileName = `relatorio_vendas_${req.body.type === "orders" ? "pedidos" : "produtos"}_${range}.csv`;
      const { settings } = await db.tenant.findUniqueOrThrow({ where: { id: auth.tenantId }, select: { settings: true } });
      const retentionDays = storedSettings(settings).fileRetentionDays ?? app.config.env.FILE_RETENTION_DAYS;
      const file = await db.fileArtifact.create({
        data: {
          tenantId: auth.tenantId,
          kind: "REPORT_CSV",
          storageKey: obj.key,
          fileName,
          mimeType: "text/csv; charset=utf-8",
          sha256: obj.sha256,
          bytes: obj.bytes,
          createdById: auth.userId,
          expiresAt: new Date(Date.now() + retentionDays * 86_400_000),
        },
      });
      await auditFromRequest(db, req, {
        action: "report.export",
        targetType: "file",
        targetId: file.id,
        metadata: { type: req.body.type, from: q.from, to: q.to, accountId: q.accountId ?? null, status: q.status ?? null, rows },
      });
      return reply.status(201).send({ fileId: file.id, fileName, bytes: obj.bytes, rows });
    },
  );

  app.get(
    "/reports/exports",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: { tags: ["reports"], response: { 200: z.object({ items: z.array(exportItem) }) } },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const files = await db.fileArtifact.findMany({ where: { tenantId, kind: "REPORT_CSV" }, orderBy: { createdAt: "desc" }, take: 20 });
      const now = new Date();
      reply.header("Cache-Control", "no-store");
      return {
        items: files.map((f) => ({
          id: f.id,
          fileName: f.fileName,
          bytes: f.bytes,
          createdAt: f.createdAt,
          expiresAt: f.expiresAt,
          available: !f.deletedAt && (!f.expiresAt || f.expiresAt > now),
        })),
      };
    },
  );
};
