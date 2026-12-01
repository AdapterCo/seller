import { Errors, ROLES } from "@adapter/shared";
import { hmacSha256Hex, randomToken } from "@adapter/shared/crypto";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { audit, auditFromRequest } from "../audit/service";
import { hashPassword, passwordPolicyError, verifyAgainstDummy, verifyPassword } from "../lib/password";
import { authOf } from "../plugins/auth";
import { buildMe, meResponse } from "../auth/routes";

const inviteResponse = z.object({
  id: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
  status: z.enum(["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"]),
  expiresAt: z.date(),
  createdAt: z.date(),
});

type InviteRow = {
  id: string;
  email: string;
  role: (typeof ROLES)[number];
  expiresAt: Date;
  createdAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
};

function inviteStatus(i: InviteRow): z.infer<typeof inviteResponse>["status"] {
  if (i.acceptedAt) return "ACCEPTED";
  if (i.revokedAt) return "REVOKED";
  if (i.expiresAt <= new Date()) return "EXPIRED";
  return "PENDING";
}

function present(i: InviteRow) {
  return { id: i.id, email: i.email, role: i.role, status: inviteStatus(i), expiresAt: i.expiresAt, createdAt: i.createdAt };
}

/**
 * Convites com token de uso único e validade. O token só é exibido uma vez (na criação);
 * o banco guarda HMAC(SESSION_SECRET, token). O link usa fragmento (#) para que o token
 * não seja enviado em logs de servidor/proxy.
 */
export const inviteRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app;
  const hashToken = (token: string) => hmacSha256Hex(config.env.SESSION_SECRET, `invite:${token}`);

  app.post(
    "/invites",
    {
      preHandler: app.requirePermission("members:manage"),
      schema: {
        tags: ["tenant"],
        body: z.object({ email: z.email().max(254), role: z.enum(ROLES) }),
        response: { 201: z.object({ invite: inviteResponse, token: z.string(), url: z.string() }) },
      },
    },
    async (req, reply) => {
      const { tenantId, userId } = authOf(req);
      const email = req.body.email.trim().toLowerCase();
      const existingMember = await db.membership.findFirst({ where: { tenantId, user: { email } } });
      if (existingMember) throw Errors.conflict("Este e-mail já é membro da organização");

      const token = randomToken(32);
      const invite = await db.$transaction(async (tx) => {
        // Convites pendentes anteriores para o mesmo e-mail são revogados.
        await tx.invite.updateMany({
          where: { tenantId, email, acceptedAt: null, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return tx.invite.create({
          data: {
            tenantId,
            email,
            role: req.body.role,
            tokenHash: hashToken(token),
            invitedById: userId,
            expiresAt: new Date(Date.now() + config.env.INVITE_TTL_HOURS * 3600_000),
          },
        });
      });
      await auditFromRequest(db, req, {
        action: "invite.create",
        targetType: "invite",
        targetId: invite.id,
        metadata: { role: invite.role },
      });
      reply.header("Cache-Control", "no-store");
      return reply.status(201).send({
        invite: present(invite),
        token,
        url: `${config.appOrigin}/convite#token=${token}`,
      });
    },
  );

  app.get(
    "/invites",
    {
      preHandler: app.requirePermission("members:manage"),
      schema: { tags: ["tenant"], response: { 200: z.object({ items: z.array(inviteResponse) }) } },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const rows = await db.invite.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 100 });
      return { items: rows.map(present) };
    },
  );

  app.delete(
    "/invites/:inviteId",
    {
      preHandler: app.requirePermission("members:manage"),
      schema: { tags: ["tenant"], params: z.object({ inviteId: z.uuid() }), response: { 204: z.null() } },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const res = await db.invite.updateMany({
        where: { id: req.params.inviteId, tenantId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (res.count === 0) throw Errors.notFound("Convite não encontrado ou já finalizado");
      await auditFromRequest(db, req, { action: "invite.revoke", targetType: "invite", targetId: req.params.inviteId });
      return reply.status(204).send(null);
    },
  );

  const tokenBody = z.object({ token: z.string().min(20).max(128) });

  async function findUsableInvite(token: string) {
    const invite = await db.invite.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { tenant: { select: { name: true } } },
    });
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= new Date()) {
      throw Errors.gone("Convite inválido, expirado ou já utilizado");
    }
    return invite;
  }

  // Público: o token é a credencial.
  app.post(
    "/invites/preview",
    {
      schema: {
        tags: ["tenant"],
        body: tokenBody,
        response: {
          200: z.object({
            tenantName: z.string(),
            email: z.string(),
            role: z.enum(ROLES),
            expiresAt: z.date(),
            userExists: z.boolean(),
          }),
        },
      },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (req) => {
      const invite = await findUsableInvite(req.body.token);
      const user = await db.user.findUnique({ where: { email: invite.email }, select: { id: true } });
      return {
        tenantName: invite.tenant.name,
        email: invite.email,
        role: invite.role,
        expiresAt: invite.expiresAt,
        userExists: !!user,
      };
    },
  );

  app.post(
    "/invites/accept",
    {
      schema: {
        tags: ["tenant"],
        body: tokenBody.extend({
          name: z.string().trim().min(2).max(120).optional(),
          password: z.string().min(1).max(256),
        }),
        response: { 200: meResponse },
      },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const invite = await findUsableInvite(req.body.token);
      const existing = await db.user.findUnique({ where: { email: invite.email } });

      let newPasswordHash: string | undefined;
      if (existing) {
        // Conta existente: confirma identidade com a senha atual.
        const ok = existing.status === "ACTIVE" && (await verifyPassword(existing.passwordHash, req.body.password));
        if (!ok) throw Errors.unauthorized("Senha incorreta para a conta existente");
      } else {
        if (!req.body.name) throw Errors.badRequest("Informe seu nome");
        const policy = passwordPolicyError(req.body.password, invite.email);
        if (policy) {
          await verifyAgainstDummy(req.body.password);
          throw Errors.badRequest(policy);
        }
        newPasswordHash = await hashPassword(req.body.password);
      }

      const userId = await db.$transaction(async (tx) => {
        // Uso único garantido de forma atômica: só um aceite consegue marcar o convite.
        const claimed = await tx.invite.updateMany({
          where: { id: invite.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
          data: { acceptedAt: new Date() },
        });
        if (claimed.count !== 1) throw Errors.gone("Convite inválido, expirado ou já utilizado");

        const user =
          existing ??
          (await tx.user.create({
            data: { email: invite.email, name: req.body.name!, passwordHash: newPasswordHash! },
          }));
        await tx.invite.update({ where: { id: invite.id }, data: { acceptedById: user.id } });
        await tx.membership.upsert({
          where: { tenantId_userId: { tenantId: invite.tenantId, userId: user.id } },
          create: { tenantId: invite.tenantId, userId: user.id, role: invite.role },
          update: {},
        });
        await audit(tx, {
          tenantId: invite.tenantId,
          actorUserId: user.id,
          action: "invite.accept",
          targetType: "invite",
          targetId: invite.id,
          metadata: { role: invite.role, newUser: !existing },
          ip: req.ip,
          userAgent: req.headers["user-agent"] ?? null,
        });
        return user.id;
      });

      if (req.auth) await app.sessions.revoke(req.auth.sessionId);
      const session = await app.sessions.create({
        userId,
        tenantId: invite.tenantId,
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      });
      app.setSessionCookie(reply, session.token, session.expiresAt);
      return buildMe(db, userId, invite.tenantId, session.csrfToken);
    },
  );
};
