import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_ORIGIN, PASSWORD, cookieFrom, createTestApp, login, seedTenant, type TestContext } from "./helpers";

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});

const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
  ctx.app.inject({ method: "POST", url, payload: payload as object, headers: { origin: APP_ORIGIN, ...headers } });

describe("login e sessão", () => {
  it("autentica, define cookie HttpOnly/SameSite e não persiste o token em claro", async () => {
    const { owner, tenantId } = await seedTenant(ctx.db);
    const res = await post("/api/v1/auth/login", { email: owner.email.toUpperCase(), password: PASSWORD });
    expect(res.statusCode).toBe(200);
    const setCookie = String(res.headers["set-cookie"]);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    const body = res.json();
    expect(body.tenant.id).toBe(tenantId);
    expect(body.role).toBe("OWNER");
    expect(body.csrfToken).toMatch(/^[a-f0-9]{64}$/);

    const token = cookieFrom(res).split("=")[1]!;
    const stored = await ctx.db.session.findFirst({ where: { userId: owner.userId }, orderBy: { createdAt: "desc" } });
    expect(stored?.tokenHash).not.toBe(token);
    expect(stored?.tokenHash).not.toContain(token);
  });

  it("retorna a mesma mensagem para e-mail inexistente e senha errada", async () => {
    const { owner } = await seedTenant(ctx.db);
    const wrong = await post("/api/v1/auth/login", { email: owner.email, password: "errada-errada-123" });
    const unknown = await post("/api/v1/auth/login", { email: "ninguem@example.test", password: "errada-errada-123" });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error.message).toBe(unknown.json().error.message);
  });

  it("bloqueia temporariamente após 10 falhas e registra auditoria", async () => {
    const { owner, tenantId } = await seedTenant(ctx.db);
    for (let i = 0; i < 10; i++) await post("/api/v1/auth/login", { email: owner.email, password: "errada-errada-123" });
    const res = await post("/api/v1/auth/login", { email: owner.email, password: PASSWORD });
    expect(res.statusCode).toBe(401);
    const user = await ctx.db.user.findUniqueOrThrow({ where: { id: owner.userId } });
    expect(user.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
    const logs = await ctx.db.auditLog.count({ where: { action: "auth.locked", targetId: owner.userId } });
    expect(logs).toBe(1);
    void tenantId;
  });

  it("/auth/me exige sessão e devolve CSRF estável", async () => {
    const anon = await ctx.app.inject({ method: "GET", url: "/api/v1/auth/me" });
    expect(anon.statusCode).toBe(401);
    expect(anon.json().error.code).toBe("UNAUTHORIZED");

    const { owner } = await seedTenant(ctx.db);
    const client = await login(ctx.app, owner.email);
    const me = await client.request({ method: "GET", url: "/api/v1/auth/me" });
    expect(me.statusCode).toBe(200);
    expect(me.json().csrfToken).toBe(client.csrf);
    expect(me.headers["cache-control"]).toBe("no-store");
  });

  it("logout revoga a sessão no servidor", async () => {
    const { owner } = await seedTenant(ctx.db);
    const client = await login(ctx.app, owner.email);
    const out = await client.request({ method: "POST", url: "/api/v1/auth/logout" });
    expect(out.statusCode).toBe(204);
    const me = await client.request({ method: "GET", url: "/api/v1/auth/me" });
    expect(me.statusCode).toBe(401);
  });

  it("sessão expirada por inatividade ou prazo absoluto é rejeitada", async () => {
    const { owner } = await seedTenant(ctx.db);
    const client = await login(ctx.app, owner.email);
    await ctx.db.session.updateMany({
      where: { userId: owner.userId },
      data: { lastSeenAt: new Date(Date.now() - 24 * 3600_000) },
    });
    expect((await client.request({ method: "GET", url: "/api/v1/auth/me" })).statusCode).toBe(401);

    const c2 = await login(ctx.app, owner.email);
    await ctx.db.session.updateMany({
      where: { userId: owner.userId, revokedAt: null },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await c2.request({ method: "GET", url: "/api/v1/auth/me" })).statusCode).toBe(401);
  });

  it("usuário desativado perde acesso imediatamente", async () => {
    const { owner } = await seedTenant(ctx.db);
    const client = await login(ctx.app, owner.email);
    await ctx.db.user.update({ where: { id: owner.userId }, data: { status: "DISABLED" } });
    expect((await client.request({ method: "GET", url: "/api/v1/auth/me" })).statusCode).toBe(401);
  });
});

describe("CSRF e Origin", () => {
  it("rejeita mutação autenticada sem token CSRF", async () => {
    const { owner } = await seedTenant(ctx.db);
    const client = await login(ctx.app, owner.email);
    const res = await ctx.app.inject({
      method: "PATCH",
      url: "/api/v1/tenant",
      headers: { origin: APP_ORIGIN, cookie: client.cookie },
      payload: { name: "Novo nome" },
    });
    expect(res.statusCode).toBe(403);
    const wrong = await client.request({
      method: "PATCH",
      url: "/api/v1/tenant",
      headers: { "x-csrf-token": "0".repeat(64) },
      payload: { name: "Novo nome" },
    });
    expect(wrong.statusCode).toBe(403);
  });

  it("rejeita mutação de outra origem, mesmo com CSRF válido", async () => {
    const { owner } = await seedTenant(ctx.db);
    const client = await login(ctx.app, owner.email);
    const res = await client.request({
      method: "PATCH",
      url: "/api/v1/tenant",
      headers: { origin: "https://evil.example" },
      payload: { name: "Hack" },
    });
    expect(res.statusCode).toBe(403);
    const login2 = await post("/api/v1/auth/login", { email: owner.email, password: PASSWORD }, { origin: "https://evil.example" });
    expect(login2.statusCode).toBe(403);
  });

  it("aceita mutação com CSRF e Origin corretos", async () => {
    const { owner } = await seedTenant(ctx.db);
    const client = await login(ctx.app, owner.email);
    const res = await client.request({
      method: "PATCH",
      url: "/api/v1/tenant",
      payload: { name: "Loja Renomeada", timezone: "America/Manaus" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: "Loja Renomeada", timezone: "America/Manaus" });
    const bad = await client.request({ method: "PATCH", url: "/api/v1/tenant", payload: { timezone: "Mars/Base" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("VALIDATION_ERROR");
  });
});

describe("rate limiting", () => {
  it("limita tentativas de login por IP", async () => {
    const limited = await createTestApp({ LOGIN_RATE_LIMIT_PER_MINUTE: "3" });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        const res = await limited.app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          headers: { origin: APP_ORIGIN },
          payload: { email: "x@example.test", password: "qualquer-coisa" },
        });
        statuses.push(res.statusCode);
      }
      expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
      expect(statuses[4]).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it("X-Forwarded-For forjado pelo cliente não escapa do limite (TRUST_PROXY=1)", async () => {
    const limited = await createTestApp({ LOGIN_RATE_LIMIT_PER_MINUTE: "3", TRUST_PROXY: "1" });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        const res = await limited.app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          // Primeiro valor é controlado pelo cliente; o último foi acrescentado pelo proxy confiável.
          headers: { origin: APP_ORIGIN, "x-forwarded-for": `10.0.0.${i + 1}, 203.0.113.7` },
          payload: { email: "x@example.test", password: "qualquer-coisa" },
        });
        statuses.push(res.statusCode);
      }
      expect(statuses[4]).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
