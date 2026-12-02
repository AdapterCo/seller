import { encryptSecret } from "@adapter/shared/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addUser, createTestApp, login, seedTenant, type TestContext } from "./helpers";

const url = "/api/v1/whatsapp/connection";
let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestApp({ WHATSAPP_PROVIDER: "baileys" });
});
afterAll(async () => {
  await ctx.close();
});

describe("conexão do WhatsApp por QR Code", () => {
  it("só o administrador, com aceite do risco; pedido e auditoria uma única vez", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const operator = await login(ctx.app, (await addUser(ctx.db, t.tenantId, "OPERATOR")).email);
    expect((await operator.request({ method: "GET", url })).statusCode).toBe(403);
    expect((await operator.request({ method: "POST", url, payload: { acknowledgeRisk: true } })).statusCode).toBe(403);
    expect((await operator.request({ method: "DELETE", url })).statusCode).toBe(403);

    expect((await owner.request({ method: "GET", url })).json()).toMatchObject({ available: true, status: "DISCONNECTED", qr: null });
    expect((await owner.request({ method: "POST", url, payload: { acknowledgeRisk: false } })).statusCode).toBe(400);
    for (let i = 0; i < 2; i++) expect((await owner.request({ method: "POST", url, payload: { acknowledgeRisk: true } })).statusCode).toBe(202);
    expect((await owner.request({ method: "GET", url })).json()).toMatchObject({ status: "CONNECTING" });
    expect(await ctx.db.auditLog.count({ where: { tenantId: t.tenantId, action: "whatsapp.connect" } })).toBe(1);
  });

  it("QR só para a própria organização, sem cache e só enquanto vale", async () => {
    const a = await seedTenant(ctx.db);
    const b = await seedTenant(ctx.db);
    const ownerA = await login(ctx.app, a.owner.email);
    const ownerB = await login(ctx.app, b.owner.email);
    await ctx.db.whatsAppSession.create({
      data: {
        tenantId: a.tenantId,
        wanted: true,
        status: "QR",
        qrEnc: encryptSecret(ctx.app.config.keyRing, "qr-ficticio", `wa-qr:${a.tenantId}`),
        qrExpiresAt: new Date(Date.now() + 30_000),
      },
    });
    const res = await ownerA.request({ method: "GET", url });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json().qr).toMatch(/^data:image\/png;base64,/);
    expect((await ownerB.request({ method: "GET", url })).json()).toMatchObject({ status: "DISCONNECTED", qr: null });
    await ctx.db.whatsAppSession.update({ where: { tenantId: a.tenantId }, data: { qrExpiresAt: new Date(Date.now() - 1) } });
    expect((await ownerA.request({ method: "GET", url })).json().qr).toBeNull();
  });

  it("conectado: telefone mascarado, por organização e só com o worker ativo; desconectar", async () => {
    const a = await seedTenant(ctx.db);
    const b = await seedTenant(ctx.db);
    const ownerA = await login(ctx.app, a.owner.email);
    const ownerB = await login(ctx.app, b.owner.email);
    const data = { wanted: true, status: "CONNECTED" as const, phone: "+5511987654321", lockedBy: "w", lockedUntil: new Date(Date.now() + 60_000) };
    await ctx.db.whatsAppSession.create({ data: { tenantId: a.tenantId, ...data } });
    const enabled = async (u: typeof ownerA) => (await u.request({ method: "GET", url: "/api/v1/whatsapp/status" })).json().enabled;
    const res = await ownerA.request({ method: "GET", url });
    expect(res.json().status).toBe("CONNECTED");
    expect(res.body).not.toContain("987654321");
    expect([await enabled(ownerA), await enabled(ownerB)]).toEqual([true, false]);

    await ctx.db.whatsAppSession.update({ where: { tenantId: a.tenantId }, data: { lockedUntil: new Date(Date.now() - 1) } });
    expect(await enabled(ownerA)).toBe(false);
    expect((await ownerA.request({ method: "GET", url })).json().status).toBe("CONNECTING");

    expect((await ownerA.request({ method: "DELETE", url })).statusCode).toBe(202);
    expect((await ownerA.request({ method: "GET", url })).json().status).toBe("DISCONNECTING");
    expect((await ownerA.request({ method: "POST", url, payload: { acknowledgeRisk: true } })).statusCode).toBe(409);
  });

  it("recusa conectar quando o provedor é outro", async () => {
    const other = await createTestApp({ WHATSAPP_PROVIDER: "disabled" });
    try {
      const t = await seedTenant(other.db);
      const owner = await login(other.app, t.owner.email);
      expect((await owner.request({ method: "GET", url })).json().available).toBe(false);
      expect((await owner.request({ method: "POST", url, payload: { acknowledgeRisk: true } })).statusCode).toBe(409);
    } finally {
      await other.close();
    }
  });
});
