import { Errors, ROLES } from "@adapter/shared";
import { settingsDefaults, storedSettings, tenantSettingsSchema } from "@adapter/shared/settings";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { auditFromRequest } from "../audit/service";
import { authOf } from "../plugins/auth";

const tenantResponse = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  timezone: z.string(),
  currency: z.string(),
});

const memberResponse = z.object({
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
  createdAt: z.date(),
});

const VALID_TIMEZONES = new Set(Intl.supportedValuesOf("timeZone"));

export const tenantRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  app.get(
    "/tenant",
    { preHandler: app.requireAuth, schema: { tags: ["tenant"], response: { 200: tenantResponse } } },
    async (req) => {
      const { tenantId } = authOf(req);
      return db.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { id: true, name: true, slug: true, timezone: true, currency: true },
      });
    },
  );

  app.patch(
    "/tenant",
    {
      preHandler: app.requirePermission("org:manage"),
      schema: {
        tags: ["tenant"],
        body: z.object({
          name: z.string().trim().min(2).max(120).optional(),
          timezone: z
            .string()
            .refine((tz) => VALID_TIMEZONES.has(tz), "Fuso horário inválido")
            .optional(),
        }),
        response: { 200: tenantResponse },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const updated = await db.tenant.update({
        where: { id: tenantId },
        data: req.body,
        select: { id: true, name: true, slug: true, timezone: true, currency: true },
      });
      await auditFromRequest(db, req, { action: "tenant.update", targetType: "tenant", targetId: tenantId, metadata: { fields: Object.keys(req.body) } });
      return updated;
    },
  );

  const readSettings = async (tenantId: string) => {
    const { settings } = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { settings: true } });
    return { ...settingsDefaults(app.config.env), ...storedSettings(settings) };
  };

  app.get(
    "/tenant/settings",
    { preHandler: app.requirePermission("org:manage"), schema: { tags: ["tenant"], response: { 200: tenantSettingsSchema } } },
    async (req) => readSettings(authOf(req).tenantId),
  );

  app.patch(
    "/tenant/settings",
    {
      preHandler: app.requirePermission("org:manage"),
      schema: { tags: ["tenant"], body: tenantSettingsSchema.partial(), response: { 200: tenantSettingsSchema } },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      // Mescla no banco: edições simultâneas de campos diferentes não se perdem.
      await db.$executeRaw`UPDATE tenants SET settings = settings || ${JSON.stringify(req.body)}::jsonb, updated_at = now() WHERE id = ${tenantId}::uuid`;
      await auditFromRequest(db, req, { action: "tenant.update", targetType: "tenant", targetId: tenantId, metadata: { ...req.body } });
      return readSettings(tenantId);
    },
  );

  app.get(
    "/members",
    {
      preHandler: app.requirePermission("members:manage"),
      schema: { tags: ["tenant"], response: { 200: z.object({ items: z.array(memberResponse) }) } },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const rows = await db.membership.findMany({
        where: { tenantId },
        include: { user: { select: { name: true, email: true } } },
        orderBy: { createdAt: "asc" },
      });
      return {
        items: rows.map((m) => ({
          id: m.id,
          userId: m.userId,
          name: m.user.name,
          email: m.user.email,
          role: m.role,
          createdAt: m.createdAt,
        })),
      };
    },
  );

  const memberParams = z.object({ membershipId: z.uuid() });

  /** Garante que a organização mantém ao menos um OWNER (executar dentro da transação). */
  async function assertNotLastOwner(tx: Pick<typeof db, "membership">, tenantId: string, membershipId: string) {
    const owners = await tx.membership.findMany({ where: { tenantId, role: "OWNER" }, select: { id: true } });
    if (owners.length === 1 && owners[0]!.id === membershipId) {
      throw Errors.conflict("A organização precisa de ao menos um OWNER");
    }
  }

  app.patch(
    "/members/:membershipId",
    {
      preHandler: app.requirePermission("members:manage"),
      schema: {
        tags: ["tenant"],
        params: memberParams,
        body: z.object({ role: z.enum(ROLES) }),
        response: { 200: memberResponse },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const updated = await db.$transaction(async (tx) => {
        // Lock das linhas de membros da organização para serializar mudanças concorrentes de papel.
        await tx.$queryRaw`SELECT id FROM memberships WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
        const membership = await tx.membership.findFirst({ where: { id: req.params.membershipId, tenantId } });
        if (!membership) throw Errors.notFound("Membro não encontrado");
        if (membership.role === "OWNER" && req.body.role !== "OWNER") {
          await assertNotLastOwner(tx, tenantId, membership.id);
        }
        return tx.membership.update({
          where: { id: membership.id },
          data: { role: req.body.role },
          include: { user: { select: { name: true, email: true } } },
        });
      });
      await auditFromRequest(db, req, {
        action: "member.role_change",
        targetType: "membership",
        targetId: updated.id,
        metadata: { role: updated.role },
      });
      return {
        id: updated.id,
        userId: updated.userId,
        name: updated.user.name,
        email: updated.user.email,
        role: updated.role,
        createdAt: updated.createdAt,
      };
    },
  );

  app.delete(
    "/members/:membershipId",
    {
      preHandler: app.requirePermission("members:manage"),
      schema: { tags: ["tenant"], params: memberParams, response: { 204: z.null() } },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const removed = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM memberships WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
        const membership = await tx.membership.findFirst({ where: { id: req.params.membershipId, tenantId } });
        if (!membership) throw Errors.notFound("Membro não encontrado");
        if (membership.role === "OWNER") await assertNotLastOwner(tx, tenantId, membership.id);
        await tx.membership.delete({ where: { id: membership.id } });
        // Sessões do usuário nesta organização deixam de valer imediatamente.
        await tx.session.updateMany({
          where: { userId: membership.userId, tenantId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return membership;
      });
      await auditFromRequest(db, req, { action: "member.remove", targetType: "user", targetId: removed.userId });
      return reply.status(204).send(null);
    },
  );
};
