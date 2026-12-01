import { createPrisma, type Db } from "@adapter/db";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, inject } from "vitest";
import { purgeExpired } from "../src/processors/maintenance";

let db: Db;
beforeAll(() => {
  db = createPrisma({ connectionString: inject("databaseUrl"), maxConnections: 2 });
});
afterAll(async () => {
  await db.$disconnect();
});

const DAY = 24 * 3600_000;

describe("purgeExpired", () => {
  it("remove apenas credenciais efêmeras vencidas e é idempotente", async () => {
    const now = new Date();
    const tenant = await db.tenant.create({ data: { name: "Loja Fixture", slug: `fixture-${randomUUID()}` } });
    const user = await db.user.create({
      data: { email: `w-${randomUUID()}@example.test`, name: "Fixture", passwordHash: "fixture-hash" },
    });
    const base = { userId: user.id, tenantId: tenant.id };
    const old = new Date(now.getTime() - 8 * DAY);
    const active = await db.session.create({ data: { ...base, tokenHash: randomUUID(), expiresAt: new Date(now.getTime() + DAY) } });
    await db.session.create({ data: { ...base, tokenHash: randomUUID(), expiresAt: old } });
    await db.session.create({ data: { ...base, tokenHash: randomUUID(), expiresAt: new Date(now.getTime() + DAY), revokedAt: old } });
    const recentRevoked = await db.session.create({
      data: { ...base, tokenHash: randomUUID(), expiresAt: new Date(now.getTime() + DAY), revokedAt: now },
    });

    const inviteBase = { tenantId: tenant.id, role: "VIEWER" as const, email: "i@example.test" };
    const pending = await db.invite.create({
      data: { ...inviteBase, tokenHash: randomUUID(), expiresAt: new Date(now.getTime() + DAY) },
    });
    await db.invite.create({ data: { ...inviteBase, tokenHash: randomUUID(), expiresAt: new Date(now.getTime() - 31 * DAY) } });

    const stateBase = { tenantId: tenant.id, sessionId: active.id, userId: user.id, provider: "MERCADOLIVRE" as const };
    const liveState = await db.oAuthState.create({
      data: { ...stateBase, stateHash: randomUUID(), expiresAt: new Date(now.getTime() + 600_000) },
    });
    await db.oAuthState.create({ data: { ...stateBase, stateHash: randomUUID(), expiresAt: new Date(now.getTime() - 1000) } });

    const result = await purgeExpired(db, now);
    expect(result).toEqual({ sessions: 2, oauthStates: 1, invites: 1 });

    const sessionIds = (await db.session.findMany({ where: { tenantId: tenant.id } })).map((s) => s.id).sort();
    expect(sessionIds).toEqual([active.id, recentRevoked.id].sort());
    expect(await db.invite.findMany({ where: { tenantId: tenant.id } })).toEqual([expect.objectContaining({ id: pending.id })]);
    expect(await db.oAuthState.findMany({ where: { tenantId: tenant.id } })).toEqual([expect.objectContaining({ id: liveState.id })]);

    expect(await purgeExpired(db, now)).toEqual({ sessions: 0, oauthStates: 0, invites: 0 });
  });
});
