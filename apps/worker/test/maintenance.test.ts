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
    expect(result).toMatchObject({ sessions: 2, oauthStates: 1, invites: 1 });

    const sessionIds = (await db.session.findMany({ where: { tenantId: tenant.id } })).map((s) => s.id).sort();
    expect(sessionIds).toEqual([active.id, recentRevoked.id].sort());
    expect(await db.invite.findMany({ where: { tenantId: tenant.id } })).toEqual([expect.objectContaining({ id: pending.id })]);
    expect(await db.oAuthState.findMany({ where: { tenantId: tenant.id } })).toEqual([expect.objectContaining({ id: liveState.id })]);

    expect(await purgeExpired(db, now)).toMatchObject({ sessions: 0, oauthStates: 0, invites: 0 });
  });

  it("aplica retenção de logs operacionais e auditoria sem tocar no histórico recente", async () => {
    const now = new Date();
    const tenant = await db.tenant.create({ data: { name: "Loja Retenção", slug: `ret-${randomUUID()}` } });
    const account = await db.marketplaceAccount.create({ data: { tenantId: tenant.id, provider: "MERCADOLIVRE", sellerId: `s-${randomUUID()}` } });
    const old = new Date(now.getTime() - 31 * DAY);
    const run = { tenantId: tenant.id, accountId: account.id, kind: "INCREMENTAL" as const, status: "SUCCEEDED" as const };
    await db.syncRun.create({ data: { ...run, startedAt: old } });
    const recentRun = await db.syncRun.create({ data: { ...run, startedAt: now } });
    const recipient = await db.recipient.create({ data: { tenantId: tenant.id, name: "Fixture", phoneE164: `+55119${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}` } });
    const msg = await db.outboxMessage.create({
      data: { tenantId: tenant.id, recipientId: recipient.id, kind: "SUMMARY", idempotencyKey: `ret:${randomUUID()}`, payload: { text: "fixture" } },
    });
    await db.deliveryAttempt.create({ data: { tenantId: tenant.id, outboxId: msg.id, attempt: 1, status: "SENT", startedAt: old } });
    const recentAttempt = await db.deliveryAttempt.create({ data: { tenantId: tenant.id, outboxId: msg.id, attempt: 2, status: "SENT", startedAt: now } });
    await db.auditLog.create({ data: { tenantId: tenant.id, action: "fixture.old", createdAt: new Date(now.getTime() - 400 * DAY) } });
    const keptAudit = await db.auditLog.create({ data: { tenantId: tenant.id, action: "fixture.recent", createdAt: old } });

    const result = await purgeExpired(db, now, { operationalDays: 30, auditDays: 365 });
    expect(result.syncRuns).toBeGreaterThanOrEqual(1);
    expect(result.deliveryAttempts).toBeGreaterThanOrEqual(1);
    expect(result.auditLogs).toBeGreaterThanOrEqual(1);
    expect((await db.syncRun.findMany({ where: { tenantId: tenant.id } })).map((r) => r.id)).toEqual([recentRun.id]);
    expect((await db.deliveryAttempt.findMany({ where: { tenantId: tenant.id } })).map((r) => r.id)).toEqual([recentAttempt.id]);
    expect((await db.auditLog.findMany({ where: { tenantId: tenant.id } })).map((r) => r.id)).toEqual([keptAudit.id]);
    // Mensagem da outbox (histórico de envio) permanece.
    expect(await db.outboxMessage.count({ where: { id: msg.id } })).toBe(1);
  });
});
