import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createResetToken } from "../src/lib/password-reset";
import { addUser, APP_ORIGIN, createTestApp, login, PASSWORD, seedTenant, type TestContext } from "./helpers";

const NEW = "Outra-Senha-Forte-456!";
let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});

// Um IP por chamada: o limite por minuto é de cada IP.
let ip = 0;
const reset = (token: string, newPassword: string) =>
  ctx.app.inject({ method: "POST", remoteAddress: `10.0.0.${++ip}`, url: "/api/v1/auth/password-reset", headers: { origin: APP_ORIGIN }, payload: { token, newPassword } });
const tokenFor = async (userId: string, now?: number) =>
  createResetToken(ctx.app.config.env.SESSION_SECRET, await ctx.db.user.findUniqueOrThrow({ where: { id: userId } }), now);

describe("troca da própria senha", () => {
  it("mantém a sessão atual, encerra as outras e invalida a senha antiga", async () => {
    const { tenantId } = await seedTenant(ctx.db);
    const user = await addUser(ctx.db, tenantId, "VIEWER");
    const here = await login(ctx.app, user.email);
    const elsewhere = await login(ctx.app, user.email);
    const res = await here.request({ method: "POST", url: "/api/v1/auth/password", payload: { currentPassword: PASSWORD, newPassword: NEW } });
    expect(res.statusCode).toBe(204);
    expect((await here.request({ method: "GET", url: "/api/v1/auth/me" })).statusCode).toBe(200);
    expect((await elsewhere.request({ method: "GET", url: "/api/v1/auth/me" })).statusCode).toBe(401);
    await expect(login(ctx.app, user.email)).rejects.toThrow("401");
    await login(ctx.app, user.email, NEW);
    const log = await ctx.db.auditLog.findFirstOrThrow({ where: { tenantId, action: "auth.password_change" } });
    expect(JSON.stringify(log)).not.toContain(NEW);
  });

  it("recusa senha atual errada, senha fraca e senha repetida sem mudar nada", async () => {
    const { owner } = await seedTenant(ctx.db);
    const c = await login(ctx.app, owner.email);
    for (const [currentPassword, newPassword] of [["errada-errada-1", NEW], [PASSWORD, "curta"], [PASSWORD, PASSWORD]]) {
      const res = await c.request({ method: "POST", url: "/api/v1/auth/password", payload: { currentPassword, newPassword } });
      expect(res.statusCode).toBe(400);
    }
    await login(ctx.app, owner.email);
  });

  it("senha atual errada demais bloqueia novas tentativas", async () => {
    const { owner } = await seedTenant(ctx.db);
    const c = await login(ctx.app, owner.email);
    await ctx.db.user.update({ where: { id: owner.userId }, data: { failedLoginCount: 9 } });
    const change = (currentPassword: string) => c.request({ method: "POST", url: "/api/v1/auth/password", payload: { currentPassword, newPassword: NEW } });
    await change("errada-errada-1");
    const res = await change(PASSWORD);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("Muitas tentativas");
  });
});

describe("link de nova senha", () => {
  it("vale uma vez, desbloqueia a conta e encerra todas as sessões", async () => {
    const { owner, tenantId } = await seedTenant(ctx.db);
    const c = await login(ctx.app, owner.email);
    await ctx.db.user.update({ where: { id: owner.userId }, data: { lockedUntil: new Date(Date.now() + 60_000) } });
    const token = await tokenFor(owner.userId);
    const spare = await tokenFor(owner.userId);
    expect((await reset(token, "curta")).statusCode).toBe(400);
    expect((await reset(token, NEW)).statusCode).toBe(204);
    expect((await c.request({ method: "GET", url: "/api/v1/auth/me" })).statusCode).toBe(401);
    await login(ctx.app, owner.email, NEW);
    for (const t of [token, spare]) expect((await reset(t, "Terceira-Senha-789!")).statusCode).toBe(410);
    expect(await ctx.db.auditLog.count({ where: { tenantId, action: "auth.password_reset" } })).toBe(1);
  });

  it("dois usos ao mesmo tempo: só um vale", async () => {
    const { owner } = await seedTenant(ctx.db);
    const token = await tokenFor(owner.userId);
    const codes = (await Promise.all([reset(token, NEW), reset(token, "Terceira-Senha-789!")])).map((r) => r.statusCode);
    expect(codes.sort()).toEqual([204, 410]);
  });

  it("recusa link vencido, adulterado, de outro usuário e de usuário desativado", async () => {
    const { owner, tenantId } = await seedTenant(ctx.db);
    const other = await addUser(ctx.db, tenantId, "OPERATOR");
    const token = await tokenFor(owner.userId);
    const [, expires, mac] = token.split(".");
    const bad = [await tokenFor(owner.userId, Date.now() - 2 * 3600_000), `${owner.userId}.${Number(expires) + 1}.${mac}`, `${other.userId}.${expires}.${mac}`, "x".repeat(40)];
    for (const t of bad) expect((await reset(t, NEW)).statusCode).toBe(410);
    await ctx.db.user.update({ where: { id: owner.userId }, data: { status: "DISABLED" } });
    expect((await reset(token, NEW)).statusCode).toBe(410);
  });

  it("o comando do servidor cria um link que a API aceita", async () => {
    const { owner } = await seedTenant(ctx.db);
    const { env } = ctx.app.config;
    const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const run = (email: string) =>
      spawnSync(process.execPath, ["--import", tsxLoader, "src/cli/password-reset-link.ts", "--email", email], {
        cwd: apiDir,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          SYSTEMROOT: process.env.SYSTEMROOT,
          DATABASE_URL: inject("databaseUrl"),
          APP_URL: env.APP_URL,
          SESSION_SECRET: env.SESSION_SECRET,
          TOKEN_ENCRYPTION_KEY: env.TOKEN_ENCRYPTION_KEY,
        },
      });
    expect(run("ninguem@example.test").status).toBe(3);
    const out = run(owner.email.toUpperCase());
    expect(out.status, out.stderr).toBe(0);
    const token = /\/nova-senha#token=(\S+)/.exec(out.stdout)![1]!;
    expect((await reset(token, NEW)).statusCode).toBe(204);
    await login(ctx.app, owner.email, NEW);
  });
});

describe("configurações de operação", () => {
  const url = "/api/v1/tenant/settings";

  it("mostra o padrão do servidor, grava só o que mudou e fica na própria organização", async () => {
    const a = await seedTenant(ctx.db);
    const b = await seedTenant(ctx.db);
    const c = await login(ctx.app, a.owner.email);
    const defaults = { pollIntervalSeconds: 120, fileRetentionDays: 7, initialImportDays: 7 };
    expect((await c.request({ method: "GET", url })).json()).toEqual(defaults);
    await c.request({ method: "PATCH", url, payload: { fileRetentionDays: 30 } });
    const res = await c.request({ method: "PATCH", url, payload: { pollIntervalSeconds: 600 } });
    expect(res.json()).toEqual({ ...defaults, fileRetentionDays: 30, pollIntervalSeconds: 600 });
    expect((await (await login(ctx.app, b.owner.email)).request({ method: "GET", url })).json()).toEqual(defaults);
    // O prazo novo vale para o próximo arquivo exportado.
    const { fileId } = (await c.request({ method: "POST", url: "/api/v1/reports/export", payload: { type: "orders" } })).json();
    const file = await ctx.db.fileArtifact.findUniqueOrThrow({ where: { id: fileId } });
    expect(Math.round((file.expiresAt!.getTime() - Date.now()) / 86_400_000)).toBe(30);
  });

  it("recusa valores fora do limite e quem não é administrador", async () => {
    const { owner, tenantId } = await seedTenant(ctx.db);
    const c = await login(ctx.app, owner.email);
    for (const payload of [{ pollIntervalSeconds: 59 }, { fileRetentionDays: 91 }, { initialImportDays: 0 }, { fileRetentionDays: 1.5 }]) {
      const res = await c.request({ method: "PATCH", url, payload });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect(res.statusCode).toBeLessThan(500);
    }
    const operator = await login(ctx.app, (await addUser(ctx.db, tenantId, "OPERATOR")).email);
    expect((await operator.request({ method: "GET", url })).statusCode).toBe(403);
    expect((await operator.request({ method: "PATCH", url, payload: { fileRetentionDays: 1 } })).statusCode).toBe(403);
  });
});
