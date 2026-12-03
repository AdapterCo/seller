import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addUser, createTestApp, login, seedTenant, type TestContext } from "./helpers";

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestApp({ WHATSAPP_PROVIDER: "mock" });
});
afterAll(async () => {
  await ctx.close();
});

let n = 0;
const phone = () => `(11) 9${String(80000000 + ++n)}`;

describe("destinatários de WhatsApp", () => {
  it("cadastro normaliza E.164, etiquetas desligadas por padrão, verificação com atestação auditada", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const p = phone();
    const res = await owner.request({ method: "POST", url: "/api/v1/recipients", payload: { name: "Expedição", phone: p } });
    expect(res.statusCode).toBe(201);
    const r = res.json();
    expect(r).toMatchObject({ phoneE164: `+5511${p.replace(/\D/g, "").slice(2)}`, status: "PENDING_VERIFICATION", canReceiveLabels: false, canReceiveReports: true });
    expect((await owner.request({ method: "POST", url: "/api/v1/recipients", payload: { name: "Dup", phone: p } })).statusCode).toBe(409);
    expect((await owner.request({ method: "POST", url: "/api/v1/recipients", payload: { name: "Ruim", phone: "123" } })).statusCode).toBe(400);

    expect((await owner.request({ method: "POST", url: `/api/v1/recipients/${r.id}/verify`, payload: { consentNote: "curto" } })).statusCode).toBe(400);
    const v = await owner.request({ method: "POST", url: `/api/v1/recipients/${r.id}/verify`, payload: { consentNote: "Funcionário autorizou por escrito em 01/12" } });
    expect(v.json()).toMatchObject({ status: "VERIFIED" });
    const audit = await ctx.db.auditLog.findFirstOrThrow({ where: { tenantId: t.tenantId, action: "recipient.verify" } });
    expect(JSON.stringify(audit.metadata)).not.toContain(r.phoneE164);
  });

  it("mensagem de teste: só verificado, só OWNER da organização e sem repetir no mesmo minuto", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const r = (await owner.request({ method: "POST", url: "/api/v1/recipients", payload: { name: "Expedição", phone: phone() } })).json();
    const url = `/api/v1/recipients/${r.id}/test`;
    expect((await owner.request({ method: "POST", url })).statusCode).toBe(409);
    await owner.request({ method: "POST", url: `/api/v1/recipients/${r.id}/verify`, payload: { consentNote: "Autorizou por telefone em 03/12" } });

    const operator = await login(ctx.app, (await addUser(ctx.db, t.tenantId, "OPERATOR")).email);
    expect((await operator.request({ method: "POST", url })).statusCode).toBe(403);
    const other = await login(ctx.app, (await seedTenant(ctx.db)).owner.email);
    expect((await other.request({ method: "POST", url })).statusCode).toBe(404);
    expect(await ctx.db.outboxMessage.count({ where: { tenantId: t.tenantId } })).toBe(0);

    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    try {
      const first = await owner.request({ method: "POST", url });
      expect(first.statusCode, first.body).toBe(202);
      expect(first.json()).toEqual({ created: true });
      expect((await owner.request({ method: "POST", url })).json()).toEqual({ created: false });
    } finally {
      vi.useRealTimers();
    }
    const { items } = (await owner.request({ method: "GET", url: "/api/v1/deliveries" })).json();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "TEST", status: "PENDING" });
    const audit = await ctx.db.auditLog.findMany({ where: { tenantId: t.tenantId, action: "recipient.test" } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0]!.metadata)).not.toContain(r.phoneE164);

    await owner.request({ method: "PATCH", url: `/api/v1/recipients/${r.id}`, payload: { canReceiveReports: false } });
    expect((await owner.request({ method: "POST", url })).statusCode).toBe(409);
  });

  it("papéis e isolamento", async () => {
    const a = await seedTenant(ctx.db);
    const b = await seedTenant(ctx.db);
    const ownerA = await login(ctx.app, a.owner.email);
    const ownerB = await login(ctx.app, b.owner.email);
    const rBres = await ownerB.request({ method: "POST", url: "/api/v1/recipients", payload: { name: "Loja B", phone: phone() } });
    expect(rBres.statusCode, rBres.body).toBe(201);
    const rB = rBres.json();
    expect((await ownerA.request({ method: "PATCH", url: `/api/v1/recipients/${rB.id}`, payload: { canReceiveLabels: true } })).statusCode).toBe(404);
    expect((await ownerA.request({ method: "POST", url: `/api/v1/recipients/${rB.id}/verify`, payload: { consentNote: "tentativa cruzada indevida" } })).statusCode).toBe(404);
    expect((await ownerA.request({ method: "GET", url: "/api/v1/recipients" })).json().items).toHaveLength(0);

    const viewer = await login(ctx.app, (await addUser(ctx.db, a.tenantId, "VIEWER")).email);
    const operator = await login(ctx.app, (await addUser(ctx.db, a.tenantId, "OPERATOR")).email);
    expect((await viewer.request({ method: "GET", url: "/api/v1/recipients" })).statusCode).toBe(403);
    expect((await operator.request({ method: "GET", url: "/api/v1/recipients" })).statusCode).toBe(200);
    expect((await operator.request({ method: "POST", url: "/api/v1/recipients", payload: { name: "Xavier", phone: phone() } })).statusCode).toBe(403);
  });

  it("status do provedor e envio de lote inexistente", async () => {
    const t = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const s = (await owner.request({ method: "GET", url: "/api/v1/whatsapp/status" })).json();
    expect(s).toMatchObject({ provider: "mock", enabled: true, pending: 0 });
    const res = await owner.request({ method: "POST", url: "/api/v1/batches/00000000-0000-7000-8000-000000000000/send", payload: {} });
    expect(res.statusCode).toBe(404);
  });
});

describe("agendamentos", () => {
  it("CRUD: nasce desativado, ativação registra vigência, valida referências e disparo manual", async () => {
    const t = await seedTenant(ctx.db);
    const other = await seedTenant(ctx.db);
    const owner = await login(ctx.app, t.owner.email);
    const ownerOther = await login(ctx.app, other.owner.email);
    const foreign = (await ownerOther.request({ method: "POST", url: "/api/v1/recipients", payload: { name: "Fora", phone: phone() } })).json();

    const bad = await owner.request({ method: "POST", url: "/api/v1/schedules", payload: { name: "Manhã", times: ["8:00"], weekdays: [1] } });
    expect(bad.statusCode).toBe(400);
    const cross = await owner.request({ method: "POST", url: "/api/v1/schedules", payload: { name: "Manhã", times: ["08:00"], weekdays: [1], recipientIds: [foreign.id] } });
    expect(cross.statusCode).toBe(409);

    const created = await owner.request({
      method: "POST",
      url: "/api/v1/schedules",
      payload: { name: "Manhã", times: ["18:00", "08:00", "08:00"], weekdays: [5, 1, 3], generateLabels: true, sendWhenEmpty: true },
    });
    expect(created.statusCode).toBe(201);
    const s = created.json();
    expect(s).toMatchObject({ enabled: false, activeSince: null, times: ["08:00", "18:00"], weekdays: [1, 3, 5] });

    const enabled = (await owner.request({ method: "PATCH", url: `/api/v1/schedules/${s.id}`, payload: { enabled: true } })).json();
    expect(enabled.enabled).toBe(true);
    expect(enabled.activeSince).toBeTruthy();
    // Ativar não pode apagar a configuração.
    const { enabled: _e, activeSince: _a, nextRunAt: _n, ...config } = s;
    expect(enabled).toMatchObject(config);

    const run = await owner.request({ method: "POST", url: `/api/v1/schedules/${s.id}/run` });
    expect(run.statusCode).toBe(202);
    const runs = (await owner.request({ method: "GET", url: `/api/v1/schedules/${s.id}/runs` })).json().items;
    expect(runs[0]).toMatchObject({ id: run.json().runId, manual: true, status: "PENDING" });
    expect((await owner.request({ method: "DELETE", url: `/api/v1/schedules/${s.id}` })).statusCode).toBe(409);

    expect((await ownerOther.request({ method: "POST", url: `/api/v1/schedules/${s.id}/run` })).statusCode).toBe(404);
    expect((await ownerOther.request({ method: "GET", url: `/api/v1/schedules/${s.id}/runs` })).statusCode).toBe(404);
    const viewer = await login(ctx.app, (await addUser(ctx.db, t.tenantId, "VIEWER")).email);
    expect((await viewer.request({ method: "PATCH", url: `/api/v1/schedules/${s.id}`, payload: { enabled: false } })).statusCode).toBe(403);
  });
});
