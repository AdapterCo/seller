import type { Prisma } from "@adapter/db";
import { Errors } from "@adapter/shared";
import { isValidDay, localDayRangeUtc } from "@adapter/shared/time";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { pageArgs, pageQuery, toPage } from "../lib/pagination";
import { authOf } from "../plugins/auth";

const LABEL_STATES = ["WAITING", "ELIGIBLE", "RESERVED", "GENERATED", "FAILED", "INVALIDATED"] as const;
const day = z.string().refine(isValidDay, "Data no formato AAAA-MM-DD");

const shipmentSummary = z.object({
  id: z.string(),
  externalId: z.string(),
  status: z.string().nullable(),
  substatus: z.string().nullable(),
  logisticType: z.string().nullable(),
  labelApplicable: z.boolean(),
  labelState: z.enum(LABEL_STATES),
  labelReason: z.string().nullable(),
  printStatus: z.enum(["NOT_CONFIRMED", "CONFIRMED"]),
});

const orderResponse = z.object({
  id: z.string(),
  accountId: z.string(),
  externalId: z.string(),
  packId: z.string().nullable(),
  status: z.string(),
  paymentStatus: z.string().nullable(),
  currency: z.string(),
  /** Decimal em string: nunca float. */
  totalAmount: z.string(),
  dateCreated: z.date(),
  dateUpdated: z.date().nullable(),
  cancelledAt: z.date().nullable(),
  items: z.array(
    z.object({
      itemId: z.string(),
      variationId: z.string().nullable(),
      sku: z.string().nullable(),
      title: z.string(),
      variationLabel: z.string().nullable(),
      quantity: z.number(),
      unitPrice: z.string(),
    }),
  ),
  shipments: z.array(shipmentSummary),
});

const orderInclude = {
  items: { orderBy: { lineKey: "asc" } },
  shipments: { include: { shipment: true } },
} satisfies Prisma.OrderInclude;

function presentOrder(o: Prisma.OrderGetPayload<{ include: typeof orderInclude }>): z.input<typeof orderResponse> {
  return {
    id: o.id,
    accountId: o.accountId,
    externalId: o.externalId,
    packId: o.packId,
    status: o.status,
    paymentStatus: o.paymentStatus,
    currency: o.currency,
    totalAmount: o.totalAmount.toFixed(2),
    dateCreated: o.dateCreated,
    dateUpdated: o.dateUpdated,
    cancelledAt: o.cancelledAt,
    items: o.items.map((i) => ({
      itemId: i.itemId,
      variationId: i.variationId,
      sku: i.sku,
      title: i.title,
      variationLabel: i.variationLabel,
      quantity: i.quantity,
      unitPrice: i.unitPrice.toFixed(2),
    })),
    shipments: o.shipments.map(({ shipment: s }) => ({
      id: s.id,
      externalId: s.externalId,
      status: s.status,
      substatus: s.substatus,
      logisticType: s.logisticType,
      labelApplicable: s.labelApplicable,
      labelState: s.labelState,
      labelReason: s.labelReason,
      printStatus: s.printStatus,
    })),
  };
}

/** Escapa curingas de LIKE (busca textual literal). */
const likeSafe = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

export const orderRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  /** IDs recebidos são validados contra a organização da sessão. */
  async function assertAccount(tenantId: string, accountId: string | undefined) {
    if (!accountId) return;
    const exists = await db.marketplaceAccount.findFirst({ where: { id: accountId, tenantId }, select: { id: true } });
    if (!exists) throw Errors.notFound("Conta não encontrada");
  }

  app.get(
    "/orders",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: {
        tags: ["sales"],
        querystring: pageQuery.extend({
          accountId: z.uuid().optional(),
          from: day.optional(),
          to: day.optional(),
          status: z.string().max(32).optional(),
          /** full = estoque no Mercado Livre (sem etiqueta do vendedor). */
          logistic: z.enum(["full", "seller"]).optional(),
          q: z.string().trim().min(1).max(80).optional(),
        }),
        response: { 200: z.object({ items: z.array(orderResponse), nextCursor: z.string().nullable() }) },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const { accountId, from, to, status, q, logistic } = req.query;
      await assertAccount(tenantId, accountId);
      const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });

      const where: Prisma.OrderWhereInput = { tenantId, ...(accountId ? { accountId } : {}), ...(status ? { status } : {}) };
      if (from || to) {
        try {
          // Período no fuso da organização: [início do dia `from`, início do dia seguinte a `to`).
          const range = localDayRangeUtc(from ?? to!, to ?? from!, tenant.timezone);
          where.dateCreated = { gte: range.start, lt: range.end };
        } catch {
          throw Errors.badRequest("Período inválido");
        }
      }
      const isFull = { shipment: { logisticType: "fulfillment" } };
      if (logistic) where.shipments = logistic === "full" ? { some: isFull } : { none: isFull };
      if (q) {
        const term = likeSafe(q);
        where.OR = [
          { externalId: q },
          { packId: q },
          { items: { some: { sku: { contains: term, mode: "insensitive" } } } },
          { items: { some: { title: { contains: term, mode: "insensitive" } } } },
        ];
      }

      const rows = await db.order.findMany({
        where,
        include: orderInclude,
        orderBy: [{ dateCreated: "desc" }, { id: "desc" }],
        ...pageArgs(req.query),
      });
      const page = toPage(rows, req.query.limit);
      return {
        nextCursor: page.nextCursor,
        items: page.items.map(presentOrder),
      };
    },
  );

  app.get(
    "/orders/:orderId",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: {
        tags: ["sales"],
        params: z.object({ orderId: z.uuid() }),
        response: { 200: orderResponse.extend({ accountName: z.string(), batches: z.array(z.object({ id: z.string(), number: z.number().nullable(), status: z.string(), createdAt: z.date() })) }) },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const order = await db.order.findFirst({ where: { id: req.params.orderId, tenantId }, include: orderInclude });
      if (!order) throw Errors.notFound("Pedido não encontrado");
      const [account, batches] = await Promise.all([
        db.marketplaceAccount.findFirstOrThrow({ where: { id: order.accountId, tenantId }, select: { nickname: true, sellerId: true } }),
        db.labelBatch.findMany({
          where: { tenantId, items: { some: { shipmentId: { in: order.shipments.map((s) => s.shipmentId) } } } },
          select: { id: true, number: true, status: true, createdAt: true },
          orderBy: { createdAt: "desc" },
        }),
      ]);
      return { ...presentOrder(order), accountName: account.nickname ?? account.sellerId, batches };
    },
  );

  app.get(
    "/shipments",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: {
        tags: ["sales"],
        querystring: pageQuery.extend({
          accountId: z.uuid().optional(),
          /** Um ou mais estados separados por vírgula. */
          labelState: z
            .string()
            .transform((v) => v.split(","))
            .pipe(z.array(z.enum(LABEL_STATES)).min(1))
            .optional(),
          q: z.string().trim().min(1).max(80).optional(),
          applicable: z.enum(["true", "false"]).optional(),
        }),
        response: {
          200: z.object({
            items: z.array(shipmentSummary.extend({
                accountId: z.string(),
                orderExternalIds: z.array(z.string()),
                units: z.number(),
                products: z.array(z.object({ sku: z.string().nullable(), title: z.string(), variationLabel: z.string().nullable(), quantity: z.number() })),
                updatedAt: z.date(),
              }),
            ),
            nextCursor: z.string().nullable(),
          }),
        },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const { accountId, labelState, applicable, q } = req.query;
      await assertAccount(tenantId, accountId);
      const rows = await db.shipment.findMany({
        where: {
          tenantId,
          ...(accountId ? { accountId } : {}),
          ...(labelState ? { labelState: { in: labelState } } : {}),
          ...(applicable ? { labelApplicable: applicable === "true" } : {}),
          ...(q
            ? {
                OR: [
                  { externalId: q },
                  { orders: { some: { order: { externalId: q } } } },
                  { orders: { some: { order: { items: { some: { OR: [{ sku: { contains: likeSafe(q), mode: "insensitive" } }, { title: { contains: likeSafe(q), mode: "insensitive" } }] } } } } } },
                ],
              }
            : {}),
        },
        include: { orders: { include: { order: { select: { externalId: true, items: { orderBy: { lineKey: "asc" } } } } } } },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        ...pageArgs(req.query),
      });
      const page = toPage(rows, req.query.limit);
      return {
        nextCursor: page.nextCursor,
        items: page.items.map((s) => ({
          units: s.orders.reduce((n, o) => n + o.order.items.reduce((m, i) => m + i.quantity, 0), 0),
          products: s.orders.flatMap((o) => o.order.items.map((i) => ({ sku: i.sku, title: i.title, variationLabel: i.variationLabel, quantity: i.quantity }))),
          id: s.id,
          accountId: s.accountId,
          externalId: s.externalId,
          status: s.status,
          substatus: s.substatus,
          logisticType: s.logisticType,
          labelApplicable: s.labelApplicable,
          labelState: s.labelState,
          labelReason: s.labelReason,
          printStatus: s.printStatus,
          updatedAt: s.updatedAt,
          orderExternalIds: s.orders.map((o) => o.order.externalId),
        })),
      };
    },
  );
};
