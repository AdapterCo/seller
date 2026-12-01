import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_ORIGIN, PASSWORD, addUser, createTestApp, login, seedTenant, type TestContext } from "./helpers";

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});

const publicPost = (url: string, payload: object) =>
  ctx.app.inject({ method: "POST", url, payload, headers: { origin: APP_ORIGIN }, remoteAddress: randomIp() });

// IP distinto por chamada: os limites por IP dos endpoints públicos são testados em auth.test.ts.
const randomIp = () => `10.${rnd()}.${rnd()}.${rnd()}`;
const rnd = () => Math.floor(Math.random() * 250) + 1;

async function createInvite(email: string, role = "OPERATOR") {
  const t = await seedTenant(ctx.db);
  const owner = await login(ctx.app, t.owner.email);
  const res = await owner.request({ method: "POST", url: "/api/v1/invites", payload: { email, role } });
  expect(res.statusCode).toBe(201);
  return { ...t, owner, body: res.json() as { token: string; url: string; invite: { id: string } } };
}

describe("convites", () => {
  it("fluxo completo: criar, pré-visualizar, aceitar como novo usuário e entrar", async () => {
    const email = `novo-${Date.now()}@example.test`;
    const { body, tenantId } = await createInvite(email.toUpperCase());
    expect(body.url).toBe(`${APP_ORIGIN}/convite#token=${body.token}`);

    const stored = await ctx.db.invite.findUniqueOrThrow({ where: { id: body.invite.id } });
    expect(stored.tokenHash).not.toContain(body.token);
    expect(stored.email).toBe(email);

    const preview = await publicPost("/api/v1/invites/preview", { token: body.token });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ email, role: "OPERATOR", userExists: false });

    const weak = await publicPost("/api/v1/invites/accept", { token: body.token, name: "Nova Pessoa", password: "curta" });
    expect(weak.statusCode).toBe(400);

    const accepted = await publicPost("/api/v1/invites/accept", { token: body.token, name: "Nova Pessoa", password: PASSWORD });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ role: "OPERATOR", tenant: { id: tenantId } });

    const again = await publicPost("/api/v1/invites/accept", { token: body.token, name: "Outra Pessoa", password: PASSWORD });
    expect(again.statusCode).toBe(410);

    const operator = await login(ctx.app, email);
    expect((await operator.request({ method: "GET", url: "/api/v1/auth/me" })).json().role).toBe("OPERATOR");
  });

  it("aceites concorrentes do mesmo token: apenas um vence", async () => {
    const email = `corrida-${Date.now()}@example.test`;
    const { body, tenantId } = await createInvite(email);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => publicPost("/api/v1/invites/accept", { token: body.token, name: "Corrida", password: PASSWORD })),
    );
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 200)).toHaveLength(1);
    expect(codes.every((c) => c === 200 || c === 410 || c === 409)).toBe(true);
    expect(await ctx.db.membership.count({ where: { tenantId, user: { email } } })).toBe(1);
  });

  it("convite expirado ou revogado não pode ser usado", async () => {
    const a = await createInvite(`exp-${Date.now()}@example.test`);
    await ctx.db.invite.update({ where: { id: a.body.invite.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await publicPost("/api/v1/invites/preview", { token: a.body.token })).statusCode).toBe(410);

    const b = await createInvite(`rev-${Date.now()}@example.test`);
    const del = await b.owner.request({ method: "DELETE", url: `/api/v1/invites/${b.body.invite.id}` });
    expect(del.statusCode).toBe(204);
    expect((await publicPost("/api/v1/invites/accept", { token: b.body.token, name: "X Y", password: PASSWORD })).statusCode).toBe(410);
  });

  it("usuário existente confirma com a própria senha e ganha nova organização", async () => {
    const other = await seedTenant(ctx.db);
    const { body, tenantId } = await createInvite(other.owner.email, "VIEWER");
    const preview = await publicPost("/api/v1/invites/preview", { token: body.token });
    expect(preview.json().userExists).toBe(true);
    const bad = await publicPost("/api/v1/invites/accept", { token: body.token, password: "senha-errada-123" });
    expect(bad.statusCode).toBe(401);
    const ok = await publicPost("/api/v1/invites/accept", { token: body.token, password: PASSWORD });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().tenant.id).toBe(tenantId);
    expect(ok.json().memberships).toHaveLength(2);
  });

  it("não convida quem já é membro", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const res = await owner.request({ method: "POST", url: "/api/v1/invites", payload: { email: t.owner.email, role: "VIEWER" } });
    expect(res.statusCode).toBe(409);
  });
});

describe("papéis e membros", () => {
  it("OPERATOR e VIEWER não gerenciam membros nem convites", async () => {
    const t = await seedTenant(ctx.db);
    for (const role of ["OPERATOR", "VIEWER"] as const) {
      const u = await addUser(ctx.db, t.tenantId, role);
      const c = await login(ctx.app, u.email);
      expect((await c.request({ method: "GET", url: "/api/v1/members" })).statusCode).toBe(403);
      expect(
        (await c.request({ method: "POST", url: "/api/v1/invites", payload: { email: "x@example.test", role: "OWNER" } })).statusCode,
      ).toBe(403);
      expect((await c.request({ method: "GET", url: "/api/v1/audit" })).statusCode).toBe(403);
      expect((await c.request({ method: "PATCH", url: "/api/v1/tenant", payload: { name: "Nope" } })).statusCode).toBe(403);
    }
  });

  it("protege o último OWNER contra rebaixamento e remoção", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const demote = await owner.request({
      method: "PATCH",
      url: `/api/v1/members/${t.owner.membershipId}`,
      payload: { role: "VIEWER" },
    });
    expect(demote.statusCode).toBe(409);
    const remove = await owner.request({ method: "DELETE", url: `/api/v1/members/${t.owner.membershipId}` });
    expect(remove.statusCode).toBe(409);
  });

  it("mudança de papel vale imediatamente e remoção revoga sessões", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const op = await addUser(ctx.db, t.tenantId, "OPERATOR");
    const opClient = await login(ctx.app, op.email);

    const promote = await owner.request({ method: "PATCH", url: `/api/v1/members/${op.membershipId}`, payload: { role: "OWNER" } });
    expect(promote.statusCode).toBe(200);
    expect((await opClient.request({ method: "GET", url: "/api/v1/members" })).statusCode).toBe(200);

    const removed = await owner.request({ method: "DELETE", url: `/api/v1/members/${op.membershipId}` });
    expect(removed.statusCode).toBe(204);
    expect((await opClient.request({ method: "GET", url: "/api/v1/auth/me" })).statusCode).toBe(401);

    const audit = await owner.request({ method: "GET", url: "/api/v1/audit?limit=100" });
    const actions = (audit.json().items as { action: string }[]).map((i) => i.action);
    expect(actions).toEqual(expect.arrayContaining(["member.role_change", "member.remove", "auth.login"]));
  });

  it("auditoria pagina por cursor", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    for (let i = 0; i < 3; i++) await owner.request({ method: "PATCH", url: "/api/v1/tenant", payload: { name: `Nome ${i}` } });
    const p1 = (await owner.request({ method: "GET", url: "/api/v1/audit?limit=2" })).json();
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = (await owner.request({ method: "GET", url: `/api/v1/audit?limit=2&cursor=${p1.nextCursor}` })).json();
    expect(p2.items.length).toBeGreaterThan(0);
    const ids = new Set([...p1.items, ...p2.items].map((i: { id: string }) => i.id));
    expect(ids.size).toBe(p1.items.length + p2.items.length);
  });
});
