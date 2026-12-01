import type { Db } from "@adapter/db";
import { Errors, permissionsOf, ROLES } from "@adapter/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { auditFromRequest } from "../audit/service";
import { verifyAgainstDummy, verifyPassword } from "../lib/password";
import { authOf } from "../plugins/auth";

const MAX_FAILED_LOGINS = 10;
const LOCK_MINUTES = 15;
const GENERIC_LOGIN_ERROR = "E-mail ou senha inválidos, ou acesso temporariamente bloqueado";

export const meResponse = z.object({
  user: z.object({ id: z.string(), email: z.string(), name: z.string() }),
  tenant: z.object({ id: z.string(), name: z.string(), slug: z.string(), timezone: z.string(), currency: z.string() }),
  role: z.enum(ROLES),
  permissions: z.array(z.string()),
  memberships: z.array(z.object({ tenantId: z.string(), tenantName: z.string(), role: z.enum(ROLES) })),
  csrfToken: z.string(),
});

/** Monta a resposta de /auth/me para o usuário na organização ativa. */
export async function buildMe(db: Db, userId: string, tenantId: string, csrfToken: string) {
  const [user, memberships] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true, name: true } }),
    db.membership.findMany({
      where: { userId },
      include: { tenant: { select: { id: true, name: true, slug: true, timezone: true, currency: true } } },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const active = memberships.find((m) => m.tenantId === tenantId);
  if (!active) throw Errors.unauthorized();
  return {
    user,
    tenant: active.tenant,
    role: active.role,
    permissions: [...permissionsOf(active.role)],
    memberships: memberships.map((m) => ({ tenantId: m.tenantId, tenantName: m.tenant.name, role: m.role })),
    csrfToken,
  };
}

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, sessions } = app;

  app.post(
    "/auth/login",
    {
      schema: {
        tags: ["auth"],
        body: z.object({
          email: z.email().max(254),
          password: z.string().min(1).max(256),
          tenantId: z.uuid().optional(),
        }),
        response: { 200: meResponse },
      },
      config: {
        rateLimit: {
          max: app.config.env.LOGIN_RATE_LIMIT_PER_MINUTE,
          timeWindow: "1 minute",
        },
      },
    },
    async (req, reply) => {
      const email = req.body.email.trim().toLowerCase();
      const user = await db.user.findUnique({ where: { email } });

      if (!user) {
        await verifyAgainstDummy(req.body.password);
        throw Errors.unauthorized(GENERIC_LOGIN_ERROR);
      }
      if (user.status !== "ACTIVE" || (user.lockedUntil && user.lockedUntil > new Date())) {
        await verifyAgainstDummy(req.body.password);
        throw Errors.unauthorized(GENERIC_LOGIN_ERROR);
      }

      const ok = await verifyPassword(user.passwordHash, req.body.password);
      if (!ok) {
        const failed = user.failedLoginCount + 1;
        const lock = failed >= MAX_FAILED_LOGINS;
        await db.user.update({
          where: { id: user.id },
          data: {
            failedLoginCount: lock ? 0 : failed,
            lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : user.lockedUntil,
          },
        });
        if (lock) {
          await auditFromRequest(db, req, { tenantId: undefined, action: "auth.locked", targetType: "user", targetId: user.id });
        }
        throw Errors.unauthorized(GENERIC_LOGIN_ERROR);
      }

      const membership = await db.membership.findFirst({
        where: { userId: user.id, ...(req.body.tenantId ? { tenantId: req.body.tenantId } : {}) },
        orderBy: { createdAt: "asc" },
      });
      if (!membership) throw Errors.forbidden("Usuário sem acesso a nenhuma organização");

      await db.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
      });

      // Sessão anterior presente no navegador é encerrada (evita fixação).
      if (req.auth) await sessions.revoke(req.auth.sessionId);

      const session = await sessions.create({
        userId: user.id,
        tenantId: membership.tenantId,
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      });
      app.setSessionCookie(reply, session.token, session.expiresAt);
      await db.auditLog.create({
        data: {
          tenantId: membership.tenantId,
          actorUserId: user.id,
          action: "auth.login",
          ip: req.ip,
          userAgent: req.headers["user-agent"]?.slice(0, 300) ?? null,
        },
      });
      return buildMe(db, user.id, membership.tenantId, session.csrfToken);
    },
  );

  app.post(
    "/auth/logout",
    { preHandler: app.requireAuth, schema: { tags: ["auth"], response: { 204: z.null() } } },
    async (req, reply) => {
      const auth = authOf(req);
      await sessions.revoke(auth.sessionId);
      await auditFromRequest(db, req, { action: "auth.logout" });
      app.clearSessionCookie(reply);
      return reply.status(204).send(null);
    },
  );

  app.get(
    "/auth/me",
    { preHandler: app.requireAuth, schema: { tags: ["auth"], response: { 200: meResponse } } },
    async (req, reply) => {
      const auth = authOf(req);
      reply.header("Cache-Control", "no-store");
      return buildMe(db, auth.userId, auth.tenantId, sessions.csrfFor(req.sessionToken!));
    },
  );

  app.post(
    "/auth/tenant",
    {
      preHandler: app.requireAuth,
      schema: { tags: ["auth"], body: z.object({ tenantId: z.uuid() }), response: { 200: meResponse } },
    },
    async (req) => {
      const auth = authOf(req);
      const membership = await db.membership.findUnique({
        where: { tenantId_userId: { tenantId: req.body.tenantId, userId: auth.userId } },
      });
      // 404 (e não 403) para não revelar a existência de organizações alheias.
      if (!membership) throw Errors.notFound("Organização não encontrada");
      await sessions.switchTenant(auth.sessionId, membership.tenantId);
      await auditFromRequest(db, req, { tenantId: membership.tenantId, action: "auth.switch_tenant" });
      return buildMe(db, auth.userId, membership.tenantId, sessions.csrfFor(req.sessionToken!));
    },
  );
};
