import { Errors, TERMS_VERSION } from "@adapter/shared";
import { randomBytes } from "node:crypto";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { audit } from "../audit/service";
import { buildMe, meResponse } from "../auth/routes";
import { hashPassword, passwordPolicyError, verifyAgainstDummy } from "../lib/password";
import { slugify } from "../lib/slug";

/**
 * Cadastro público de empresas (organização + primeiro administrador) e dados públicos
 * exibidos nos termos. Desligado até SIGNUP_ENABLED=true; exige os dados da empresa responsável.
 */
export const signupRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app;
  const env = config.env;

  app.get(
    "/public/info",
    {
      schema: {
        tags: ["public"],
        response: {
          200: z.object({
            signupEnabled: z.boolean(),
            termsVersion: z.string(),
            legal: z.object({ companyName: z.string(), document: z.string(), contactEmail: z.string() }).nullable(),
          }),
        },
      },
    },
    async (_req, reply) => {
      reply.header("Cache-Control", "public, max-age=300");
      const legal =
        env.LEGAL_COMPANY_NAME && env.LEGAL_COMPANY_DOCUMENT && env.LEGAL_CONTACT_EMAIL
          ? { companyName: env.LEGAL_COMPANY_NAME, document: env.LEGAL_COMPANY_DOCUMENT, contactEmail: env.LEGAL_CONTACT_EMAIL }
          : null;
      return { signupEnabled: env.SIGNUP_ENABLED, termsVersion: TERMS_VERSION, legal };
    },
  );

  app.post(
    "/signup",
    {
      schema: {
        tags: ["public"],
        body: z.object({
          company: z.string().trim().min(2).max(120),
          name: z.string().trim().min(2).max(120),
          email: z.email().max(254),
          password: z.string().min(1).max(256),
          acceptTerms: z.literal(true, { error: "É preciso aceitar os termos de uso e a política de privacidade" }),
          termsVersion: z.string().max(20),
        }),
        response: { 201: meResponse },
      },
      config: { rateLimit: { max: env.SIGNUP_RATE_LIMIT_PER_HOUR, timeWindow: "1 hour" } },
    },
    async (req, reply) => {
      if (!env.SIGNUP_ENABLED) throw Errors.forbidden("O cadastro de novas empresas está fechado");
      if (req.body.termsVersion !== TERMS_VERSION) throw Errors.conflict("Os termos foram atualizados. Recarregue a página e leia a nova versão");
      const email = req.body.email.trim().toLowerCase();
      const policy = passwordPolicyError(req.body.password, email);
      if (policy) {
        await verifyAgainstDummy(req.body.password);
        throw Errors.badRequest(policy);
      }
      if (await db.user.findUnique({ where: { email }, select: { id: true } })) {
        throw Errors.conflict("Este e-mail já tem conta. Entre com ele; para outra empresa, peça um convite ao administrador dela");
      }
      const passwordHash = await hashPassword(req.body.password);
      const base = slugify(req.body.company);
      const slug = (await db.tenant.findUnique({ where: { slug: base }, select: { id: true } }))
        ? `${base.slice(0, 53)}-${randomBytes(3).toString("hex")}`
        : base;

      const { tenantId, userId } = await db.$transaction(async (tx) => {
        const now = new Date();
        const tenant = await tx.tenant.create({ data: { name: req.body.company, slug } });
        const user = await tx.user.create({
          data: { email, name: req.body.name, passwordHash, termsVersion: TERMS_VERSION, termsAcceptedAt: now, lastLoginAt: now },
        });
        await tx.membership.create({ data: { tenantId: tenant.id, userId: user.id, role: "OWNER" } });
        await audit(tx, {
          tenantId: tenant.id,
          actorUserId: user.id,
          action: "tenant.signup",
          targetType: "tenant",
          targetId: tenant.id,
          metadata: { termsVersion: TERMS_VERSION },
          ip: req.ip,
          userAgent: req.headers["user-agent"] ?? null,
        });
        return { tenantId: tenant.id, userId: user.id };
      });

      if (req.auth) await app.sessions.revoke(req.auth.sessionId);
      const session = await app.sessions.create({ userId, tenantId, ip: req.ip, userAgent: req.headers["user-agent"] });
      app.setSessionCookie(reply, session.token, session.expiresAt);
      return reply.status(201).send(await buildMe(db, userId, tenantId, session.csrfToken));
    },
  );
};
