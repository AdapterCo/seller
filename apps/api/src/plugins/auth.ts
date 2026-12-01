import type { Db } from "@adapter/db";
import { can, Errors, type Permission } from "@adapter/shared";
import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import fp from "fastify-plugin";
import { SessionService, type AuthContext } from "../auth/session";
import type { ApiConfig } from "../config";

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthContext | null;
    sessionToken: string | null;
  }
  interface FastifyInstance {
    config: ApiConfig;
    db: Db;
    sessions: SessionService;
    requireAuth: preHandlerAsyncHookHandler;
    requirePermission: (permission: Permission) => preHandlerAsyncHookHandler;
    setSessionCookie: (reply: FastifyReply, token: string, expiresAt: Date) => void;
    clearSessionCookie: (reply: FastifyReply) => void;
  }
  interface FastifyContextConfig {
    /** Desativa a verificação de token CSRF (nunca a de Origin). Uso restrito. */
    skipCsrf?: boolean;
  }
}

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export default fp(
  async (app) => {
    const { config } = app;
    const sessions = new SessionService(app.db, config);
    app.decorate("sessions", sessions);
    app.decorateRequest("auth", null);
    app.decorateRequest("sessionToken", null);

    app.decorate("setSessionCookie", (reply: FastifyReply, token: string, expiresAt: Date) => {
      reply.setCookie(config.sessionCookieName, token, {
        httpOnly: true,
        secure: config.cookieSecure,
        // Lax: o cookie acompanha o redirecionamento de topo do callback OAuth, mas não
        // requisições cross-site de subrecursos/POST.
        sameSite: "lax",
        path: "/",
        expires: expiresAt,
      });
    });
    app.decorate("clearSessionCookie", (reply: FastifyReply) => {
      reply.clearCookie(config.sessionCookieName, {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: "lax",
        path: "/",
      });
    });

    app.addHook("onRequest", async (req: FastifyRequest) => {
      // 1) Origin/Referer: mutações vindas de navegador precisam ser da própria aplicação.
      if (UNSAFE_METHODS.has(req.method)) {
        const origin = req.headers.origin ?? refererOrigin(req.headers.referer);
        if (origin && origin !== config.appOrigin) throw Errors.forbidden("Origem não permitida");
      }

      // 2) Sessão.
      const token = req.cookies[config.sessionCookieName];
      if (token) {
        const auth = await sessions.resolve(token);
        if (auth) {
          req.auth = auth;
          req.sessionToken = token;
        }
      }

      // 3) CSRF para mutações autenticadas.
      if (UNSAFE_METHODS.has(req.method) && req.sessionToken && !req.routeOptions.config?.skipCsrf) {
        const provided = req.headers["x-csrf-token"];
        if (!sessions.verifyCsrf(req.sessionToken, typeof provided === "string" ? provided : undefined)) {
          throw Errors.forbidden("Token CSRF ausente ou inválido");
        }
      }
    });

    const requireAuth: preHandlerAsyncHookHandler = async (req) => {
      if (!req.auth) throw Errors.unauthorized();
    };
    app.decorate("requireAuth", requireAuth);

    app.decorate("requirePermission", (permission: Permission): preHandlerAsyncHookHandler => {
      return async (req) => {
        if (!req.auth) throw Errors.unauthorized();
        if (!can(req.auth.role, permission)) throw Errors.forbidden("Seu papel não permite esta ação");
      };
    });
  },
  { name: "auth", dependencies: ["@fastify/cookie"] },
);

function refererOrigin(referer: string | undefined): string | undefined {
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return "invalid";
  }
}

/** Contexto autenticado garantido (usar após requireAuth/requirePermission). */
export function authOf(req: FastifyRequest): AuthContext {
  if (!req.auth) throw Errors.unauthorized();
  return req.auth;
}
