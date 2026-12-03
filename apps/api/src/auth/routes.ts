import type { Db } from "@adapter/db";
import { Errors, permissionsOf, ROLES } from "@adapter/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { auditFromRequest } from "../audit/service";
import { hashPassword, passwordPolicyError, verifyAgainstDummy, verifyPassword } from "../lib/password";
import { findResetUser } from "../lib/password-reset";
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

  /** Conta a senha errada; no limite, bloqueia por alguns minutos. */
  async function registerFailure(req: FastifyRequest, user: { id: string; failedLoginCount: number; lockedUntil: Date | null }) {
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
  }

  /** Grava a nova senha e encerra as outras sessões. false: a senha já mudou enquanto isso. */
  async function replacePassword(user: { id: string; passwordHash: string }, password: string, keepSessionId?: string): Promise<boolean> {
    const passwordHash = await hashPassword(password);
    return db.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: { id: user.id, passwordHash: user.passwordHash },
        data: { passwordHash, failedLoginCount: 0, lockedUntil: null },
      });
      if (updated.count === 0) return false;
      await sessions.revokeAllForUser(user.id, keepSessionId, tx);
      return true;
    });
  }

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
        await registerFailure(req, user);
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

  app.post(
    "/auth/password",
    {
      preHandler: app.requireAuth,
      schema: {
        tags: ["auth"],
        body: z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(1).max(256) }),
        response: { 204: z.null() },
      },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const auth = authOf(req);
      const user = await db.user.findUniqueOrThrow({ where: { id: auth.userId } });
      if (user.lockedUntil && user.lockedUntil > new Date()) throw Errors.badRequest("Muitas tentativas. Tente de novo em alguns minutos");
      // 400 (e não 401): a sessão continua válida.
      if (!(await verifyPassword(user.passwordHash, req.body.currentPassword))) {
        await registerFailure(req, user);
        throw Errors.badRequest("Senha atual incorreta");
      }
      const policy = passwordPolicyError(req.body.newPassword, user.email);
      if (policy) throw Errors.badRequest(policy);
      if (req.body.newPassword === req.body.currentPassword) throw Errors.badRequest("A nova senha deve ser diferente da atual");
      if (!(await replacePassword(user, req.body.newPassword, auth.sessionId))) throw Errors.conflict("A senha acabou de ser alterada. Entre de novo");
      await auditFromRequest(db, req, { action: "auth.password_change", targetType: "user", targetId: user.id });
      return reply.status(204).send(null);
    },
  );

  // Público: o link criado no servidor (cli/password-reset-link) é a credencial.
  app.post(
    "/auth/password-reset",
    {
      schema: {
        tags: ["auth"],
        body: z.object({ token: z.string().min(20).max(128), newPassword: z.string().min(1).max(256) }),
        response: { 204: z.null() },
      },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const user = await findResetUser(db, app.config.env.SESSION_SECRET, req.body.token);
      if (!user) throw Errors.gone("Link inválido, vencido ou já usado");
      const policy = passwordPolicyError(req.body.newPassword, user.email);
      if (policy) throw Errors.badRequest(policy);
      if (!(await replacePassword(user, req.body.newPassword))) throw Errors.gone("Link inválido, vencido ou já usado");
      const memberships = await db.membership.findMany({ where: { userId: user.id }, select: { tenantId: true } });
      await db.auditLog.createMany({
        data: memberships.map((m) => ({
          tenantId: m.tenantId,
          actorUserId: user.id,
          action: "auth.password_reset",
          targetType: "user",
          targetId: user.id,
          ip: req.ip,
          userAgent: req.headers["user-agent"]?.slice(0, 300) ?? null,
        })),
      });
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
