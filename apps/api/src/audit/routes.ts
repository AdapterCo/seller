import type { Prisma } from "@adapter/db";
import { Errors } from "@adapter/shared";
import { isValidDay, localDayRangeUtc } from "@adapter/shared/time";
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
        querystring: pageQuery.extend({
          /** Ação exata ("batch.reprint") ou prefixo terminado em "." ("batch."). */
          action: z.string().regex(/^[a-z_.]{1,64}$/, "Ação inválida").optional(),
          actorUserId: z.uuid().optional(),
          targetType: z.string().regex(/^[a-z_]{1,40}$/, "Tipo inválido").optional(),
          targetId: z.string().max(64).optional(),
          from: z.string().refine(isValidDay, "Data no formato AAAA-MM-DD").optional(),
          to: z.string().refine(isValidDay, "Data no formato AAAA-MM-DD").optional(),
        }),
        response: { 200: z.object({ items: z.array(auditItem), nextCursor: z.string().nullable() }) },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const { action, actorUserId, targetType, targetId, from, to } = req.query;
      const where: Prisma.AuditLogWhereInput = {
        tenantId,
        ...(action ? (action.endsWith(".") ? { action: { startsWith: action } } : { action }) : {}),
        ...(actorUserId ? { actorUserId } : {}),
        ...(targetType ? { targetType } : {}),
        ...(targetId ? { targetId } : {}),
      };
      if (from || to) {
        const { timezone } = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
        try {
          const range = localDayRangeUtc(from ?? to!, to ?? from!, timezone);
          where.createdAt = { gte: range.start, lt: range.end };
        } catch {
          throw Errors.badRequest("Período inválido");
        }
      }
      const rows = await db.auditLog.findMany({
        where,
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

  /** Ações e autores presentes na trilha da organização (para os filtros da tela). */
  app.get(
    "/audit/facets",
    {
      preHandler: app.requirePermission("audit:read"),
      schema: {
        tags: ["audit"],
        response: {
          200: z.object({ actions: z.array(z.string()), actors: z.array(z.object({ userId: z.string(), name: z.string() })), targetTypes: z.array(z.string()) }),
        },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const [actions, targets, actorIds] = await Promise.all([
        db.auditLog.findMany({ where: { tenantId }, distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } }),
        db.auditLog.findMany({ where: { tenantId, targetType: { not: null } }, distinct: ["targetType"], select: { targetType: true }, orderBy: { targetType: "asc" } }),
        db.auditLog.findMany({ where: { tenantId, actorUserId: { not: null } }, distinct: ["actorUserId"], select: { actorUserId: true } }),
      ]);
      // Nomes resolvidos somente entre membros desta organização.
      const members = await db.membership.findMany({
        where: { tenantId, userId: { in: actorIds.map((a) => a.actorUserId!) } },
        select: { userId: true, user: { select: { name: true } } },
      });
      return {
        actions: actions.map((a) => a.action),
        targetTypes: targets.map((t) => t.targetType!),
        actors: members.map((m) => ({ userId: m.userId, name: m.user.name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
      };
    },
  );
};
