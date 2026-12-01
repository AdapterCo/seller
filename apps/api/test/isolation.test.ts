import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addUser, createTestApp, login, seedTenant, type Client, type SeededTenant, type TestContext } from "./helpers";

/**
 * Isolamento entre organizações: um OWNER de A nunca lê, altera ou descobre dados de B,
 * mesmo conhecendo os IDs internos de B.
 */
let ctx: TestContext;
let a: SeededTenant;
let b: SeededTenant;
let ownerA: Client;
let bInviteId: string;
let bOperatorMembershipId: string;

beforeAll(async () => {
  ctx = await createTestApp();
  a = await seedTenant(ctx.db, "Loja A");
  b = await seedTenant(ctx.db, "Loja B");
  bOperatorMembershipId = (await addUser(ctx.db, b.tenantId, "OPERATOR")).membershipId;
  ownerA = await login(ctx.app, a.owner.email);
  const ownerB = await login(ctx.app, b.owner.email);
  const inv = await ownerB.request({ method: "POST", url: "/api/v1/invites", payload: { email: "b-convite@example.test", role: "VIEWER" } });
  bInviteId = inv.json().invite.id;
});
afterAll(async () => {
  await ctx.close();
});

describe("isolamento entre organizações", () => {
  it("listagens retornam apenas dados da própria organização", async () => {
    const members = (await ownerA.request({ method: "GET", url: "/api/v1/members" })).json().items as { userId: string }[];
    expect(members.map((m) => m.userId)).toEqual([a.owner.userId]);

    const invites = (await ownerA.request({ method: "GET", url: "/api/v1/invites" })).json().items as { id: string }[];
    expect(invites.map((i) => i.id)).not.toContain(bInviteId);

    const audit = (await ownerA.request({ method: "GET", url: "/api/v1/audit?limit=100" })).json().items as { actorUserId: string }[];
    expect(audit.every((e) => e.actorUserId === a.owner.userId)).toBe(true);

    const tenant = (await ownerA.request({ method: "GET", url: "/api/v1/tenant" })).json();
    expect(tenant.id).toBe(a.tenantId);
  });

  it("IDs de outra organização respondem 404 e não alteram nada", async () => {
    const patch = await ownerA.request({
      method: "PATCH",
      url: `/api/v1/members/${bOperatorMembershipId}`,
      payload: { role: "OWNER" },
    });
    expect(patch.statusCode).toBe(404);
    const del = await ownerA.request({ method: "DELETE", url: `/api/v1/members/${bOperatorMembershipId}` });
    expect(del.statusCode).toBe(404);
    const revoke = await ownerA.request({ method: "DELETE", url: `/api/v1/invites/${bInviteId}` });
    expect(revoke.statusCode).toBe(404);

    const membership = await ctx.db.membership.findUniqueOrThrow({ where: { id: bOperatorMembershipId } });
    expect(membership.role).toBe("OPERATOR");
    const invite = await ctx.db.invite.findUniqueOrThrow({ where: { id: bInviteId } });
    expect(invite.revokedAt).toBeNull();
  });

  it("não troca sessão para organização sem vínculo", async () => {
    const res = await ownerA.request({ method: "POST", url: "/api/v1/auth/tenant", payload: { tenantId: b.tenantId } });
    expect(res.statusCode).toBe(404);
    const me = (await ownerA.request({ method: "GET", url: "/api/v1/auth/me" })).json();
    expect(me.tenant.id).toBe(a.tenantId);
  });

  it("usuário com vínculo em duas organizações troca o contexto e o papel acompanha", async () => {
    const shared = await addUser(ctx.db, a.tenantId, "VIEWER", `multi-${Date.now()}@example.test`);
    await ctx.db.membership.create({ data: { tenantId: b.tenantId, userId: shared.userId, role: "OWNER" } });
    const c = await login(ctx.app, shared.email);
    expect((await c.request({ method: "GET", url: "/api/v1/members" })).statusCode).toBe(403);
    const sw = await c.request({ method: "POST", url: "/api/v1/auth/tenant", payload: { tenantId: b.tenantId } });
    expect(sw.statusCode).toBe(200);
    expect(sw.json().role).toBe("OWNER");
    const members = (await c.request({ method: "GET", url: "/api/v1/members" })).json().items as { userId: string }[];
    expect(members.map((m) => m.userId)).toContain(b.owner.userId);
    expect(members.map((m) => m.userId)).not.toContain(a.owner.userId);
  });

  it("o banco rejeita vínculos cruzados (FK composta por tenant)", async () => {
    const account = await ctx.db.marketplaceAccount.create({
      data: { tenantId: b.tenantId, provider: "MERCADOLIVRE", sellerId: `fixture-${Date.now()}` },
    });
    await expect(
      ctx.db.order.create({
        data: {
          tenantId: a.tenantId,
          accountId: account.id,
          externalId: "fixture-1",
          status: "paid",
          currency: "BRL",
          totalAmount: "10.00",
          dateCreated: new Date(),
        },
      }),
    ).rejects.toThrow();
  });
});
