/**
 * Testes de segurança por VARREDURA da OpenAPI: toda rota nova entra automaticamente na verificação
 * (e o teste falha se ela não estiver classificada abaixo).
 * - Autenticação: rotas não públicas exigem sessão (401).
 * - CSRF e Origin: mutações exigem token CSRF e origem da aplicação (403).
 * - Isolamento: IDs de outra organização (no caminho, filtros e corpo) respondem 404/4xx e não alteram nada.
 * - Cabeçalhos de segurança e CORS restrito.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addUser, APP_ORIGIN, createTestApp, login, seedTenant, type Client, type SeededTenant, type TestContext } from "./helpers";

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});

type Route = { method: string; path: string; key: string; params: string[] };

function routes(): Route[] {
  const spec = ctx.app.swagger() as { paths: Record<string, Record<string, unknown>> };
  return Object.entries(spec.paths).flatMap(([path, ops]) =>
    Object.keys(ops).map((m) => {
      const method = m.toUpperCase();
      const short = path.replace("/api/v1", "");
      return { method, path, key: `${method} ${short}`, params: [...path.matchAll(/\{(\w+)\}/g)].map((x) => x[1]!) };
    }),
  );
}

/** Rotas acessíveis sem sessão (por definição). */
const PUBLIC = new Set([
  "GET /health/live",
  "GET /health/ready",
  "POST /auth/login",
  "POST /auth/logout",
  "POST /auth/password-reset",
  "POST /invites/preview",
  "POST /invites/accept",
  "GET /public/info",
  "POST /signup",
  "GET /oauth/mercadolivre/callback",
]);

const UNSAFE = new Set(["POST", "PATCH", "PUT", "DELETE"]);
const phone = () => `+55119${randomBytes(4).readUInt32BE(0).toString().padStart(8, "0").slice(0, 8)}`;

/** Corpo válido de cada mutação autenticada (para a validação passar e a regra testada decidir). */
const BODIES: Record<string, object | undefined> = {
  "POST /auth/tenant": { tenantId: randomUUID() },
  "POST /auth/password": { currentPassword: "senha-qualquer-1", newPassword: "senha-qualquer-2" },
  "PATCH /tenant/settings": { fileRetentionDays: 1 },
  "PATCH /tenant": { name: "Tentativa" },
  "PATCH /members/{membershipId}": { role: "OWNER" },
  "DELETE /members/{membershipId}": undefined,
  "POST /invites": { email: "x@example.test", role: "VIEWER" },
  "DELETE /invites/{inviteId}": undefined,
  "POST /accounts/mercadolivre/connect": undefined,
  "POST /accounts/{accountId}/sync": {},
  "DELETE /accounts/{accountId}": undefined,
  "POST /batches": { accountId: randomUUID() },
  "POST /batches/{batchId}/retry": undefined,
  "POST /batches/{batchId}/reprint": { reason: "tentativa cruzada" },
  "POST /batches/{batchId}/confirm-print": {},
  "POST /recipients": { name: "Tentativa", phone: "(11) 91234-5678" },
  "POST /whatsapp/connection": { acknowledgeRisk: true },
  "DELETE /whatsapp/connection": undefined,
  "PATCH /recipients/{recipientId}": { canReceiveLabels: true },
  "POST /recipients/{recipientId}/test": undefined,
  "POST /recipients/{recipientId}/verify": { consentNote: "tentativa cruzada indevida" },
  "POST /batches/{batchId}/send": { acknowledgeReview: true },
  "POST /deliveries/{deliveryId}/resolve": { action: "resend" },
  "POST /schedules": { name: "Tentativa", times: ["08:00"], weekdays: [1] },
  "PATCH /schedules/{scheduleId}": { enabled: true },
  "DELETE /schedules/{scheduleId}": undefined,
  "POST /schedules/{scheduleId}/run": {},
  "POST /reports/export": { type: "products" },
};

const HEADERS: Record<string, Record<string, string>> = {
  "POST /batches": { "idempotency-key": randomUUID() },
  "POST /batches/{batchId}/reprint": { "idempotency-key": randomUUID() },
};

interface Fixtures {
  t: SeededTenant;
  ids: Record<string, string>;
  shipmentId: string;
}

/** Organização com um recurso de cada tipo referenciável por ID. */
async function seedFull(): Promise<Fixtures> {
  const t = await seedTenant(ctx.db);
  const { tenantId } = t;
  const member = await addUser(ctx.db, tenantId, "OPERATOR");
  const invite = await ctx.db.invite.create({ data: { tenantId, email: "conv@example.test", role: "VIEWER", tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 86_400_000) } });
  const account = await ctx.db.marketplaceAccount.create({ data: { tenantId, provider: "MERCADOLIVRE", sellerId: `s-${randomUUID()}`, nickname: "Loja" } });
  const shipment = await ctx.db.shipment.create({ data: { tenantId, accountId: account.id, externalId: `${Date.now()}${Math.floor(Math.random() * 1e6)}`, labelState: "ELIGIBLE" } });
  const order = await ctx.db.order.create({
    data: { tenantId, accountId: account.id, externalId: randomUUID(), status: "paid", currency: "BRL", totalAmount: "1.00", dateCreated: new Date() },
  });
  const batch = await ctx.db.labelBatch.create({ data: { tenantId, accountId: account.id, status: "READY", idempotencyKey: randomUUID(), shipmentCount: 1 } });
  const file = await ctx.db.fileArtifact.create({
    data: { tenantId, batchId: batch.id, kind: "PICKING_CSV", storageKey: `picking/2026/12/${randomBytes(16).toString("hex")}`, fileName: "x.csv", mimeType: "text/csv", sha256: "0".repeat(64), bytes: 1 },
  });
  const recipient = await ctx.db.recipient.create({ data: { tenantId, name: "Destinatário", phoneE164: phone() } });
  const delivery = await ctx.db.outboxMessage.create({ data: { tenantId, recipientId: recipient.id, kind: "SUMMARY", idempotencyKey: `sec:${randomUUID()}`, status: "UNKNOWN", payload: { text: "fixture" } } });
  const schedule = await ctx.db.schedule.create({ data: { tenantId, name: "Agenda", times: ["08:00"], weekdays: [1] } });
  return {
    t,
    shipmentId: shipment.id,
    ids: {
      membershipId: member.membershipId,
      inviteId: invite.id,
      accountId: account.id,
      orderId: order.id,
      batchId: batch.id,
      fileId: file.id,
      recipientId: recipient.id,
      deliveryId: delivery.id,
      scheduleId: schedule.id,
    },
  };
}

function urlOf(r: Route, ids: Record<string, string>): string {
  return r.path.replace(/\{(\w+)\}/g, (_, p: string) => {
    const id = ids[p];
    if (!id) throw new Error(`parâmetro sem fixture: ${p} em ${r.key}`);
    return id;
  });
}

const call = (c: Client | null, r: Route, ids: Record<string, string>, extra: Record<string, string> = {}) => {
  const opts = { method: r.method as "GET", url: urlOf(r, ids), headers: { ...(HEADERS[r.key] ?? {}), ...extra }, ...(BODIES[r.key] !== undefined ? { payload: BODIES[r.key] } : {}) };
  return c ? c.request(opts) : ctx.app.inject({ ...opts, headers: { origin: APP_ORIGIN, ...opts.headers } });
};

async function snapshotOf(f: Fixtures) {
  const { tenantId } = f.t;
  const [members, invites, accounts, batches, files, recipients, outbox, schedules, audit, shipments] = await Promise.all([
    ctx.db.membership.findMany({ where: { tenantId }, orderBy: { id: "asc" } }),
    ctx.db.invite.findMany({ where: { tenantId }, orderBy: { id: "asc" } }),
    ctx.db.marketplaceAccount.findMany({ where: { tenantId }, orderBy: { id: "asc" } }),
    ctx.db.labelBatch.findMany({ where: { tenantId }, orderBy: { id: "asc" } }),
    ctx.db.fileArtifact.findMany({ where: { tenantId }, orderBy: { id: "asc" } }),
    ctx.db.recipient.findMany({ where: { tenantId }, orderBy: { id: "asc" } }),
    ctx.db.outboxMessage.findMany({ where: { tenantId }, orderBy: { id: "asc" } }),
    ctx.db.schedule.findMany({ where: { tenantId }, orderBy: { id: "asc" } }),
    ctx.db.auditLog.count({ where: { tenantId } }),
    ctx.db.shipment.findMany({ where: { tenantId }, orderBy: { id: "asc" } }),
  ]);
  return JSON.stringify({ members, invites, accounts, batches, files, recipients, outbox, schedules, audit, shipments });
}

describe("classificação das rotas", () => {
  it("toda mutação autenticada tem corpo de teste e todo parâmetro tem fixture", () => {
    const all = routes();
    expect(all.length).toBeGreaterThan(40);
    const missing = all.filter((r) => UNSAFE.has(r.method) && !PUBLIC.has(r.key) && !(r.key in BODIES)).map((r) => r.key);
    expect(missing, "adicione a rota nova em BODIES (security.test.ts)").toEqual([]);
    const params = new Set(all.flatMap((r) => r.params));
    expect([...params].sort()).toEqual(["accountId", "batchId", "deliveryId", "fileId", "inviteId", "membershipId", "orderId", "recipientId", "scheduleId"]);
  });
});

describe("autenticação, CSRF e origem em todas as rotas", () => {
  it("sem sessão: 401 em toda rota não pública", async () => {
    const placeholder = Object.fromEntries(["accountId", "batchId", "deliveryId", "fileId", "inviteId", "membershipId", "orderId", "recipientId", "scheduleId"].map((p) => [p, randomUUID()]));
    const failures: string[] = [];
    for (const r of routes().filter((x) => !PUBLIC.has(x.key))) {
      const res = await call(null, r, placeholder);
      if (res.statusCode !== 401) failures.push(`${r.key} → ${res.statusCode}`);
    }
    expect(failures).toEqual([]);
  });

  it("com sessão: mutação sem CSRF ou de outra origem → 403", async () => {
    const f = await seedFull();
    const owner = await login(ctx.app, f.t.owner.email);
    const before = await snapshotOf(f);
    const failures: string[] = [];
    for (const r of routes().filter((x) => UNSAFE.has(x.method) && !PUBLIC.has(x.key) && x.key !== "POST /auth/logout")) {
      const noCsrf = await ctx.app.inject({
        method: r.method as "POST",
        url: urlOf(r, f.ids),
        headers: { origin: APP_ORIGIN, cookie: owner.cookie, ...(HEADERS[r.key] ?? {}) },
        ...(BODIES[r.key] !== undefined ? { payload: BODIES[r.key] } : {}),
      });
      if (noCsrf.statusCode !== 403) failures.push(`sem CSRF ${r.key} → ${noCsrf.statusCode}`);
      const evil = await call(owner, r, f.ids, { origin: "https://evil.example" });
      if (evil.statusCode !== 403) failures.push(`origem externa ${r.key} → ${evil.statusCode}`);
    }
    expect(failures).toEqual([]);
    expect(await snapshotOf(f)).toBe(before);
    // Login também recusa origem externa.
    const res = await ctx.app.inject({ method: "POST", url: "/api/v1/auth/login", headers: { origin: "https://evil.example" }, payload: { email: f.t.owner.email, password: "x" } });
    expect(res.statusCode).toBe(403);
  });
});

describe("isolamento entre organizações (varredura)", () => {
  it("IDs de outra organização no caminho respondem 404 em todas as rotas e nada muda", async () => {
    const a = await seedFull();
    const b = await seedFull();
    const ownerA = await login(ctx.app, a.t.owner.email);
    const before = await snapshotOf(b);
    const failures: string[] = [];
    for (const r of routes().filter((x) => x.params.length > 0)) {
      const res = await call(ownerA, r, b.ids);
      if (res.statusCode !== 404) failures.push(`${r.key} → ${res.statusCode} ${res.body.slice(0, 120)}`);
    }
    expect(failures).toEqual([]);
    expect(await snapshotOf(b)).toBe(before);
    const leakedAudit = await ctx.db.auditLog.count({ where: { tenantId: a.t.tenantId, targetId: { in: Object.values(b.ids) } } });
    expect(leakedAudit).toBe(0);
  });

  it("IDs de outra organização em filtros e corpos são recusados", async () => {
    const a = await seedFull();
    const b = await seedFull();
    const ownerA = await login(ctx.app, a.t.owner.email);
    const before = await snapshotOf(b);
    const foreignAccount = b.ids.accountId!;
    const gets = ["/orders", "/shipments", "/shipments/summary", "/reports/sales", "/dashboard/summary"];
    for (const path of gets) {
      const res = await ownerA.request({ method: "GET", url: `/api/v1${path}?accountId=${foreignAccount}` });
      expect(res.statusCode, path).toBe(404);
    }
    const posts: [string, object, Record<string, string>?][] = [
      ["/batches", { accountId: foreignAccount }, { "idempotency-key": randomUUID() }],
      ["/batches", { accountId: a.ids.accountId!, shipmentIds: [b.shipmentId] }, { "idempotency-key": randomUUID() }],
      ["/reports/export", { type: "orders", accountId: foreignAccount }],
      ["/schedules", { name: "Cruzada", times: ["08:00"], weekdays: [1], accountId: foreignAccount }],
      ["/schedules", { name: "Cruzada", times: ["08:00"], weekdays: [1], recipientIds: [b.ids.recipientId!] }],
      ["/batches/" + a.ids.batchId + "/send", { recipientIds: [b.ids.recipientId!], acknowledgeReview: true }],
      ["/batches/" + a.ids.batchId + "/confirm-print", { shipmentIds: [b.shipmentId] }],
    ];
    for (const [path, payload, headers] of posts) {
      const res = await ownerA.request({ method: "POST", url: `/api/v1${path}`, payload, headers: headers ?? {} });
      expect(res.statusCode, `${path} ${JSON.stringify(payload)}`).toBeGreaterThanOrEqual(400);
      expect(res.statusCode).toBeLessThan(500);
    }
    expect(await snapshotOf(b)).toBe(before);
    // Nada da organização B aparece nas listagens de A.
    const lists = ["/members", "/invites", "/accounts", "/orders", "/shipments", "/batches", "/recipients", "/deliveries", "/schedules", "/audit?limit=100", "/reports/exports"];
    const bIds = [...Object.values(b.ids), b.shipmentId, b.t.owner.userId];
    for (const path of lists) {
      const body = (await ownerA.request({ method: "GET", url: `/api/v1${path}` })).body;
      for (const id of bIds) expect(body.includes(id), `${path} contém ID de outra organização`).toBe(false);
    }
  });
});

describe("cabeçalhos e CORS", () => {
  it("API envia cabeçalhos de segurança e recusa CORS de outra origem", async () => {
    const f = await seedFull();
    const owner = await login(ctx.app, f.t.owner.email);
    const me = await owner.request({ method: "GET", url: "/api/v1/auth/me" });
    expect(me.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(me.headers["x-content-type-options"]).toBe("nosniff");
    expect(me.headers["referrer-policy"]).toBe("no-referrer");
    expect(me.body).not.toMatch(/passwordHash|tokenHash|accessTokenEnc/);

    const preflight = await ctx.app.inject({
      method: "OPTIONS",
      url: "/api/v1/batches",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
    const ok = await ctx.app.inject({ method: "OPTIONS", url: "/api/v1/batches", headers: { origin: APP_ORIGIN, "access-control-request-method": "POST" } });
    expect(ok.headers["access-control-allow-origin"]).toBe(APP_ORIGIN);
  });
});
