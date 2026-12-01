import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { pageArgs, pageQuery, toPage } from "../lib/pagination";
import { authOf } from "../plugins/auth";

const auditItem = z.object({
  id: z.string(),
  action: z.string(),
  actorUserId: z.string().nullable(),
  actorName: z.string().nullable(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  ip: z.string().nullable(),
  metadata: z.unknown(),
  createdAt: z.date(),
});

export const auditRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  app.get(
    "/audit",
    {
      preHandler: app.requirePermission("audit:read"),
      schema: {
        tags: ["audit"],
        querystring: pageQuery.extend({ action: z.string().max(64).optional() }),
        response: { 200: z.object({ items: z.array(auditItem), nextCursor: z.string().nullable() }) },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const rows = await db.auditLog.findMany({
        where: { tenantId, ...(req.query.action ? { action: req.query.action } : {}) },
        orderBy: { id: "desc" },
        ...pageArgs(req.query),
      });
      const page = toPage(rows, req.query.limit);
      const actorIds = [...new Set(page.items.map((r) => r.actorUserId).filter((v): v is string => !!v))];
      // Apenas nomes de membros desta organização são resolvidos.
      const actors = await db.membership.findMany({
        where: { tenantId, userId: { in: actorIds } },
        select: { userId: true, user: { select: { name: true } } },
      });
      const names = new Map(actors.map((a) => [a.userId, a.user.name]));
      return {
        items: page.items.map((r) => ({
          id: r.id,
          action: r.action,
          actorUserId: r.actorUserId,
          actorName: r.actorUserId ? (names.get(r.actorUserId) ?? null) : null,
          targetType: r.targetType,
          targetId: r.targetId,
          ip: r.ip,
          metadata: r.metadata,
          createdAt: r.createdAt,
        })),
        nextCursor: page.nextCursor,
      };
    },
  );
};
