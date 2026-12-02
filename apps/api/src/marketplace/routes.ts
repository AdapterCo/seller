import { exchangeCode, buildAuthorizationUrl, generatePkce, InvalidGrantError, storeTokens } from "@adapter/mercadolivre";
import { can, Errors } from "@adapter/shared";
import { decryptSecret, encryptSecret, hmacSha256Hex, randomToken } from "@adapter/shared/crypto";
import { syncJobId } from "@adapter/shared/queues";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { audit, auditFromRequest } from "../audit/service";
import { authOf } from "../plugins/auth";
import { enqueueSync } from "./ml";

const STATE_TTL_MS = 10 * 60_000;

const accountResponse = z.object({
  id: z.string(),
  provider: z.literal("MERCADOLIVRE"),
  sellerId: z.string(),
  nickname: z.string().nullable(),
  status: z.enum(["ACTIVE", "RECONNECT_REQUIRED", "DISCONNECTED"]),
  statusReason: z.string().nullable(),
  connectedAt: z.date(),
  sync: z.object({
    initialImportDone: z.boolean(),
    running: z.boolean(),
    lastSuccessAt: z.date().nullable(),
    lastAttemptAt: z.date().nullable(),
    lastReconcileAt: z.date().nullable(),
    /** Segundos desde a última sincronização bem-sucedida. */
    lagSeconds: z.number().nullable(),
    lastErrorCode: z.string().nullable(),
    lastErrorMessage: z.string().nullable(),
  }),
});

export const marketplaceRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app;
  const stateHash = (state: string) => hmacSha256Hex(config.env.SESSION_SECRET, `oauth:${state}`);
  const requireMl = () => {
    if (!app.ml) throw Errors.unavailable("Integração Mercado Livre não configurada (ML_CLIENT_ID/SECRET/REDIRECT_URI)");
    return app.ml;
  };

  app.get(
    "/accounts",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: { tags: ["accounts"], response: { 200: z.object({ items: z.array(accountResponse), integrationConfigured: z.boolean() }) } },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const rows = await db.marketplaceAccount.findMany({
        where: { tenantId },
        include: { syncState: true },
        orderBy: { createdAt: "asc" },
      });
      const now = Date.now();
      return {
        integrationConfigured: !!app.ml,
        items: rows.map((a) => ({
          id: a.id,
          provider: a.provider,
          sellerId: a.sellerId,
          nickname: a.nickname,
          status: a.status,
          statusReason: a.statusReason,
          connectedAt: a.createdAt,
          sync: {
            initialImportDone: a.syncState?.initialImportDone ?? false,
            running: !!a.syncState?.lockedUntil && a.syncState.lockedUntil.getTime() > now,
            lastSuccessAt: a.syncState?.lastSuccessAt ?? null,
            lastAttemptAt: a.syncState?.lastAttemptAt ?? null,
            lastReconcileAt: a.syncState?.lastReconcileAt ?? null,
            lagSeconds: a.syncState?.lastSuccessAt ? Math.round((now - a.syncState.lastSuccessAt.getTime()) / 1000) : null,
            lastErrorCode: a.syncState?.lastErrorCode ?? null,
            lastErrorMessage: a.syncState?.lastErrorMessage ?? null,
          },
        })),
      };
    },
  );

  app.post(
    "/accounts/mercadolivre/connect",
    {
      preHandler: app.requirePermission("accounts:manage"),
      schema: { tags: ["accounts"], response: { 200: z.object({ authorizationUrl: z.string() }) } },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const ml = requireMl();
      const auth = authOf(req);
      const state = randomToken(32);
      const hash = stateHash(state);
      const pkce = ml.oauth.usePkce ? generatePkce() : null;
      await db.oAuthState.create({
        data: {
          tenantId: auth.tenantId,
          sessionId: auth.sessionId,
          userId: auth.userId,
          provider: "MERCADOLIVRE",
          stateHash: hash,
          codeVerifierEnc: pkce ? encryptSecret(config.keyRing, pkce.verifier, `oauth_state:${hash}`) : null,
          expiresAt: new Date(Date.now() + STATE_TTL_MS),
        },
      });
      await auditFromRequest(db, req, { action: "account.connect_started", targetType: "marketplace", targetId: "MERCADOLIVRE" });
      reply.header("Cache-Control", "no-store");
      return { authorizationUrl: buildAuthorizationUrl(ml.oauth, state, pkce?.challenge) };
    },
  );

  /**
   * Callback OAuth (navegação de topo vinda do Mercado Livre). Resultado sempre via
   * redirecionamento para /contas com código de status — nunca expõe tokens.
   */
  app.get(
    "/oauth/mercadolivre/callback",
    {
      schema: {
        tags: ["accounts"],
        querystring: z.object({
          code: z.string().max(512).optional(),
          state: z.string().max(128).optional(),
          error: z.string().max(128).optional(),
        }),
      },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const back = (result: string, accountId?: string) =>
        reply.redirect(`${config.appOrigin}/contas?resultado=${result}${accountId ? `&conta=${accountId}` : ""}`, 303);

      const auth = req.auth;
      if (!auth) return back("sessao_expirada");
      if (!req.query.state) return back("estado_invalido");

      const hash = stateHash(req.query.state);
      const claimed = await db.oAuthState.updateMany({
        where: {
          stateHash: hash,
          usedAt: null,
          expiresAt: { gt: new Date() },
          sessionId: auth.sessionId,
          tenantId: auth.tenantId,
          userId: auth.userId,
        },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) {
        await auditFromRequest(db, req, { action: "account.connect_rejected", metadata: { reason: "state" } });
        return back("estado_invalido");
      }
      if (req.query.error || !req.query.code) return back("autorizacao_negada");
      if (!can(auth.role, "accounts:manage")) return back("sem_permissao");

      const ml = app.ml;
      if (!ml) return back("integracao_nao_configurada");
      const stateRow = await db.oAuthState.findUniqueOrThrow({ where: { stateHash: hash } });
      const verifier = stateRow.codeVerifierEnc ? decryptSecret(config.keyRing, stateRow.codeVerifierEnc, `oauth_state:${hash}`) : undefined;

      let tokens;
      let seller;
      try {
        tokens = await exchangeCode(ml.http, ml.oauth, req.query.code, verifier);
        seller = await ml.api.getSeller(tokens.accessToken);
      } catch (err) {
        req.log.warn({ err: err instanceof Error ? err.name : "erro" }, "falha na troca do código OAuth");
        return back(err instanceof InvalidGrantError ? "codigo_invalido" : "falha_mercadolivre");
      }
      if (seller.sellerId !== tokens.userId) return back("falha_mercadolivre");

      const existing = await db.marketplaceAccount.findUnique({
        where: { tenantId_provider_sellerId: { tenantId: auth.tenantId, provider: "MERCADOLIVRE", sellerId: seller.sellerId } },
      });
      const account = await db.$transaction(async (tx) => {
        const acc = await tx.marketplaceAccount.upsert({
          where: { tenantId_provider_sellerId: { tenantId: auth.tenantId, provider: "MERCADOLIVRE", sellerId: seller.sellerId } },
          create: {
            tenantId: auth.tenantId,
            provider: "MERCADOLIVRE",
            sellerId: seller.sellerId,
            nickname: seller.nickname,
            siteId: seller.siteId,
            connectedById: auth.userId,
          },
          update: { nickname: seller.nickname, siteId: seller.siteId, connectedById: auth.userId, disconnectedAt: null },
        });
        await storeTokens(tx, config.keyRing, acc.id, tokens);
        await audit(tx, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: existing ? "account.reconnect" : "account.connect",
          targetType: "marketplace_account",
          targetId: acc.id,
          metadata: { sellerId: seller.sellerId },
          ip: req.ip,
          userAgent: req.headers["user-agent"] ?? null,
        });
        return acc;
      });

      if (app.syncQueue) {
        await enqueueSync(app.syncQueue, { tenantId: auth.tenantId, accountId: account.id, kind: "AUTO", requestedBy: auth.userId }).catch(
          (err: unknown) => req.log.error({ err: (err as Error).message }, "falha ao enfileirar sincronização inicial"),
        );
      }
      return back(existing ? "reconectada" : "conectada", account.id);
    },
  );

  const accountParams = z.object({ accountId: z.uuid() });

  app.post(
    "/accounts/:accountId/sync",
    {
      preHandler: app.requirePermission("accounts:sync"),
      schema: {
        tags: ["accounts"],
        params: accountParams,
        body: z.object({ kind: z.enum(["AUTO", "RECONCILE"]).default("AUTO") }).default({ kind: "AUTO" }),
        response: { 202: z.object({ jobId: z.string() }) },
      },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const auth = authOf(req);
      const account = await db.marketplaceAccount.findFirst({ where: { id: req.params.accountId, tenantId: auth.tenantId } });
      if (!account) throw Errors.notFound("Conta não encontrada");
      if (account.status !== "ACTIVE") throw Errors.conflict("Conta precisa ser reconectada antes de sincronizar");
      if (!app.syncQueue) throw Errors.unavailable("Fila de processamento indisponível (Redis)");
      const jobId = await enqueueSync(app.syncQueue, {
        tenantId: auth.tenantId,
        accountId: account.id,
        kind: req.body.kind,
        requestedBy: auth.userId,
      });
      await auditFromRequest(db, req, { action: "account.sync_requested", targetType: "marketplace_account", targetId: account.id, metadata: { kind: req.body.kind } });
      return reply.status(202).send({ jobId });
    },
  );

  app.delete(
    "/accounts/:accountId",
    {
      preHandler: app.requirePermission("accounts:manage"),
      schema: { tags: ["accounts"], params: accountParams, response: { 204: z.null() } },
    },
    async (req, reply) => {
      const auth = authOf(req);
      const res = await db.marketplaceAccount.updateMany({
        where: { id: req.params.accountId, tenantId: auth.tenantId, status: { not: "DISCONNECTED" } },
        // Tokens descartados imediatamente; histórico comercial é mantido.
        data: { status: "DISCONNECTED", statusReason: "Desconectada pelo usuário", accessTokenEnc: null, refreshTokenEnc: null, tokenExpiresAt: null, disconnectedAt: new Date() },
      });
      if (res.count === 0) throw Errors.notFound("Conta não encontrada ou já desconectada");
      if (app.syncQueue) {
        for (const kind of ["AUTO", "RECONCILE"] as const) {
          await app.syncQueue.remove(syncJobId(req.params.accountId, kind)).catch(() => undefined);
        }
      }
      await auditFromRequest(db, req, { action: "account.disconnect", targetType: "marketplace_account", targetId: req.params.accountId });
      return reply.status(204).send(null);
    },
  );
};

