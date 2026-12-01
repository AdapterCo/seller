import { createPrisma } from "@adapter/db";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, inject } from "vitest";
import { createTestApp, type TestContext } from "./helpers";

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});

describe("health e OpenAPI", () => {
  it("live e ready sem segredos", async () => {
    const live = await ctx.app.inject({ method: "GET", url: "/api/v1/health/live" });
    expect(live.json()).toEqual({ status: "ok" });
    const ready = await ctx.app.inject({ method: "GET", url: "/api/v1/health/ready" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ status: "ok", checks: { database: "ok", redis: "skipped" } });
  });

  it("publica OpenAPI e aplica cabeçalhos de segurança", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/v1/openapi.json" });
    expect(res.statusCode).toBe(200);
    const doc = res.json();
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(["/api/v1/auth/login", "/api/v1/invites/accept"]));
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("erros têm formato estruturado e rota inexistente é 404", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/v1/nao-existe" });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toMatchObject({ code: "NOT_FOUND" });
    expect(res.json().error.requestId).toBeTruthy();
  });
});

describe("bootstrap do primeiro OWNER (CLI)", () => {
  const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  const run = (args: string[], password?: string) =>
    spawnSync(process.execPath, ["--import", tsxLoader, "src/cli/bootstrap-owner.ts", ...args], {
      cwd: apiDir,
      encoding: "utf8",
      input: "",
      env: {
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT,
        DATABASE_URL: inject("bootstrapDatabaseUrl"),
        ...(password ? { BOOTSTRAP_OWNER_PASSWORD: password } : {}),
      },
    });

  it("exige senha forte, cria OWNER uma única vez e recusa reexecução", async () => {
    const args = ["--email", "Dono@Example.test", "--name", "Dono Teste", "--org", "Organização Ação"];
    const weak = run(args, "123");
    expect(weak.status).toBe(2);

    const first = run(args, "Senha-Bootstrap-Forte-1");
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);

    const second = run(["--email", "outro@example.test", "--name", "Outro", "--org", "Outra"], "Senha-Bootstrap-Forte-1");
    expect(second.status).toBe(3);

    const db = createPrisma({ connectionString: inject("bootstrapDatabaseUrl"), maxConnections: 1 });
    try {
      const owners = await db.membership.findMany({ where: { role: "OWNER" }, include: { user: true, tenant: true } });
      expect(owners).toHaveLength(1);
      expect(owners[0]!.user.email).toBe("dono@example.test");
      expect(owners[0]!.user.passwordHash).toMatch(/^\$argon2id\$/);
      expect(owners[0]!.tenant.slug).toBe("organizacao-acao");
      expect(await db.auditLog.count({ where: { action: "bootstrap.owner_created" } })).toBe(1);
    } finally {
      await db.$disconnect();
    }
  });

  it("valida argumentos", () => {
    const res = run(["--email", "invalido", "--name", "X", "--org", "Y"], "Senha-Bootstrap-Forte-1");
    expect(res.status).toBe(2);
  });
});
