import { LocalStorage } from "@adapter/storage";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addUser, createTestApp, login, seedTenant, type TestContext } from "./helpers";
import { addDecimal } from "../src/reports/service";

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestApp({}, { storage: new LocalStorage(mkdtempSync(join(tmpdir(), "as-api-reports-"))) });
});
afterAll(async () => {
  await ctx.close();
});

let seq = 0;
const ext = () => String(70_000_000_000 + ++seq);

interface Line {
  sku?: string | null;
  itemId?: string;
  variationId?: string | null;
  title: string;
  quantity: number;
  unitPrice: string;
}

async function order(tenantId: string, accountId: string, o: { status: string; total: string; at: string; currency?: string; lines: Line[]; shipment?: { id: string } }) {
  const created = await ctx.db.order.create({
    data: {
      tenantId,
      accountId,
      externalId: ext(),
      status: o.status,
      currency: o.currency ?? "BRL",
      totalAmount: o.total,
      dateCreated: new Date(o.at),
      items: {
        create: o.lines.map((l, i) => ({
          lineKey: `${l.itemId ?? "MLB1"}|${l.variationId ?? "-"}|${i}`,
          itemId: l.itemId ?? "MLB1",
          variationId: l.variationId ?? null,
          sku: l.sku === undefined ? "SKU-A" : l.sku,
          title: l.title,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
        })),
      },
    },
  });
  if (o.shipment) await ctx.db.orderShipment.create({ data: { tenantId, orderId: created.id, shipmentId: o.shipment.id } });
  return created;
}

async function setup() {
  const t = await seedTenant(ctx.db);
  const account = await ctx.db.marketplaceAccount.create({ data: { tenantId: t.tenantId, provider: "MERCADOLIVRE", sellerId: `s-${randomUUID()}`, nickname: "Loja Relatório" } });
  const other = await ctx.db.marketplaceAccount.create({ data: { tenantId: t.tenantId, provider: "MERCADOLIVRE", sellerId: `s-${randomUUID()}`, nickname: "Loja B" } });
  const ship = (data: object) => ctx.db.shipment.create({ data: { tenantId: t.tenantId, accountId: account.id, externalId: ext(), ...data } });
  const shared = await ship({ logisticType: "drop_off", labelState: "ELIGIBLE" });
  const full = await ship({ logisticType: "fulfillment", labelApplicable: false, labelState: "WAITING" });
  const printed = await ship({ logisticType: "drop_off", labelState: "GENERATED", printStatus: "CONFIRMED" });

  // Período do teste: 2026-11-30 (America/Sao_Paulo = UTC-3).
  // Pack com dois pedidos no MESMO envio → 1 etiqueta.
  await order(t.tenantId, account.id, { status: "paid", total: "59.70", at: "2026-11-30T12:00:00Z", shipment: shared, lines: [{ title: "Suporte", quantity: 3, unitPrice: "19.90" }] });
  await order(t.tenantId, account.id, {
    status: "paid",
    total: "0.30",
    at: "2026-11-30T13:00:00Z",
    shipment: shared,
    lines: [
      { title: "Suporte", quantity: 1, unitPrice: "0.10" },
      { sku: null, itemId: "MLB9", variationId: "77", title: "Peça sem SKU", quantity: 2, unitPrice: "0.10" },
    ],
  });
  // Full entra no relatório de vendas (mas não gera etiqueta).
  await order(t.tenantId, account.id, { status: "paid", total: "100.00", at: "2026-11-30T15:00:00Z", shipment: full, lines: [{ sku: "SKU-B", title: "Cabo", quantity: 1, unitPrice: "100.00" }] });
  await order(t.tenantId, account.id, { status: "payment_required", total: "10.00", at: "2026-11-30T16:00:00Z", shipment: printed, lines: [{ sku: "=HYPERLINK(\"x\")", title: "+Perigoso", quantity: 1, unitPrice: "10.00" }] });
  await order(t.tenantId, account.id, { status: "cancelled", total: "999.00", at: "2026-11-30T17:00:00Z", lines: [{ title: "Suporte", quantity: 9, unitPrice: "111.00" }] });
  await order(t.tenantId, account.id, { status: "invalid", total: "999.00", at: "2026-11-30T18:00:00Z", lines: [{ title: "Suporte", quantity: 9, unitPrice: "111.00" }] });
  // 23:30 de 29/11 no horário local (02:30Z de 30/11): fora do dia 30.
  await order(t.tenantId, account.id, { status: "paid", total: "5.00", at: "2026-11-30T02:30:00Z", lines: [{ title: "Suporte", quantity: 1, unitPrice: "5.00" }] });
  // 23:59 local de 30/11 (02:59Z de 01/12): dentro do dia 30.
  await order(t.tenantId, other.id, { status: "paid", total: "7.25", at: "2026-12-01T02:59:00Z", lines: [{ sku: "SKU-C", title: "Capa", quantity: 1, unitPrice: "7.25" }] });

  const owner = await login(ctx.app, t.owner.email);
  return { t, account, other, owner };
}

describe("relatório de vendas", () => {
  it("soma decimais sem float", () => {
    expect(addDecimal("0.10", "0.20")).toBe("0.30");
    expect(addDecimal("59.70", "100.00")).toBe("159.70");
    expect(addDecimal("-1.05", "1.00")).toBe("-0.05");
  });

  it("calcula métricas no fuso da organização, inclui Full e separa cancelados", async () => {
    const { owner, account, other } = await setup();
    const res = await owner.request({ method: "GET", url: "/api/v1/reports/sales?from=2026-11-30&to=2026-11-30" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const r = res.json();
    expect(r.period).toMatchObject({ from: "2026-11-30", to: "2026-11-30", timezone: "America/Sao_Paulo", start: "2026-11-30T03:00:00.000Z", end: "2026-12-01T03:00:00.000Z" });
    // Válidos: 2 pagos (pack) + Full + aguardando pagamento + conta B = 5. Cancelado e inválido fora.
    expect(r.orders).toBe(5);
    expect(r.awaitingPayment).toBe(1);
    expect(r.fullOrders).toBe(1);
    expect(r.cancelled).toBe(1);
    expect(r.units).toBe(3 + 1 + 2 + 1 + 1 + 1);
    expect(r.gross).toEqual([{ currency: "BRL", amount: "177.25" }]);
    expect(r.labels).toMatchObject({ available: 1, generated: 1, printConfirmed: 1, notApplicable: 1, waiting: 0 });

    const bySku = Object.fromEntries(r.products.map((p: { key: string }) => [p.key, p]));
    expect(bySku["sku:SKU-A|-"]).toMatchObject({ units: 4, orders: 2, gross: "59.80" });
    expect(bySku["item:MLB9|77"]).toMatchObject({ sku: null, units: 2, gross: "0.20" });
    expect(r.distinctProducts).toBe(5);
    // Sem SKU por último.
    expect(r.products.at(-1).sku).toBeNull();

    expect(r.byDay).toEqual([{ day: "2026-11-30", orders: 5, units: 9, gross: [{ currency: "BRL", amount: "177.25" }] }]);
    expect(r.byAccount.map((a: { accountId: string; orders: number }) => [a.accountId, a.orders])).toEqual([
      [account.id, 4],
      [other.id, 1],
    ]);

    const filtered = (await owner.request({ method: "GET", url: `/api/v1/reports/sales?from=2026-11-29&to=2026-11-30&accountId=${account.id}` })).json();
    expect(filtered.orders).toBe(5); // 4 do dia 30 + 1 do dia 29 (23:30 local)
    expect(filtered.byDay.map((d: { day: string; orders: number }) => [d.day, d.orders])).toEqual([
      ["2026-11-29", 1],
      ["2026-11-30", 4],
    ]);
    const onlyCancelled = (await owner.request({ method: "GET", url: "/api/v1/reports/sales?from=2026-11-30&status=cancelled" })).json();
    expect(onlyCancelled.orders).toBe(1);
  });

  it("valida período e conta da organização", async () => {
    const { owner } = await setup();
    const foreign = await setup();
    expect((await owner.request({ method: "GET", url: "/api/v1/reports/sales?from=2026-12-02&to=2026-12-01" })).statusCode).toBe(400);
    expect((await owner.request({ method: "GET", url: "/api/v1/reports/sales?from=2025-01-01&to=2026-12-01" })).statusCode).toBe(400);
    expect((await owner.request({ method: "GET", url: "/api/v1/reports/sales?from=2026-02-30" })).statusCode).toBe(400);
    expect((await owner.request({ method: "GET", url: `/api/v1/reports/sales?accountId=${foreign.account.id}` })).statusCode).toBe(404);
    expect((await owner.request({ method: "GET", url: "/api/v1/reports/sales?status=a'b" })).statusCode).toBe(400);
  });

  it("exporta CSV privado (produtos e pedidos) com fórmulas escapadas, auditoria e isolamento", async () => {
    const { t, owner } = await setup();
    const viewer = await login(ctx.app, (await addUser(ctx.db, t.tenantId, "VIEWER")).email);

    const exp = await viewer.request({ method: "POST", url: "/api/v1/reports/export", payload: { type: "products", from: "2026-11-30", to: "2026-11-30" } });
    expect(exp.statusCode).toBe(201);
    const { fileId, fileName, rows } = exp.json();
    expect(fileName).toBe("relatorio_vendas_produtos_2026-11-30.csv");
    expect(rows).toBe(5);
    const dl = await viewer.request({ method: "GET", url: `/api/v1/files/${fileId}/download` });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["cache-control"]).toBe("no-store");
    const csv = dl.body;
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain(`"'=HYPERLINK(""x"")";'+Perigoso`);
    expect(csv).toContain("SKU-A;Suporte;;MLB1;BRL;4;2;59,80");
    expect(csv).toContain("TOTAL;5 pedidos válidos;;;BRL;9;5;177,25");

    const orders = await owner.request({ method: "POST", url: "/api/v1/reports/export", payload: { type: "orders", from: "2026-11-30" } });
    expect(orders.statusCode).toBe(201);
    const ordersCsv = (await owner.request({ method: "GET", url: `/api/v1/files/${orders.json().fileId}/download` })).body;
    const lines = ordersCsv.trim().split("\r\n");
    expect(lines).toHaveLength(1 + 6); // cabeçalho + 6 itens de 5 pedidos
    // Total do pedido só na primeira linha do pedido (2º item do pedido de 0,30 vem em branco).
    const pack = lines.filter((l) => l.includes(";0,10;"));
    expect(pack[0]).toContain(";BRL;0,30;");
    expect(pack[1]).toContain(";BRL;;");
    expect(ordersCsv).toContain("30/11/2026 23:59"); // horário local da conta B

    const list = (await owner.request({ method: "GET", url: "/api/v1/reports/exports" })).json().items;
    expect(list).toHaveLength(2);
    const audit = await ctx.db.auditLog.findMany({ where: { tenantId: t.tenantId, action: "report.export" } });
    expect(audit).toHaveLength(2);

    const stranger = await setup();
    expect((await stranger.owner.request({ method: "GET", url: `/api/v1/files/${fileId}/download` })).statusCode).toBe(404);
    expect((await stranger.owner.request({ method: "GET", url: "/api/v1/reports/exports" })).json().items).toHaveLength(0);
  });
});

describe("dashboard", () => {
  it("resume vendas, pendências atuais, contas e fila", async () => {
    const { owner, account } = await setup();
    await ctx.db.syncState.create({ data: { tenantId: account.tenantId, accountId: account.id, lastSuccessAt: new Date(Date.now() - 90_000) } });
    const res = await owner.request({ method: "GET", url: "/api/v1/dashboard/summary?from=2026-11-30&to=2026-11-30" });
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d.sales).toMatchObject({ orders: 5, units: 9, cancelled: 1, gross: [{ currency: "BRL", amount: "177.25" }] });
    expect(d.sales.topProducts[0]).toMatchObject({ sku: "SKU-A", units: 4 });
    expect(d.backlog).toMatchObject({ available: 1, generatedNotPrinted: 0, notApplicable: 1 });
    expect(d.accounts).toHaveLength(2);
    expect(d.accounts.find((a: { id: string }) => a.id === account.id).lagSeconds).toBeGreaterThanOrEqual(90);
    expect(new Date(d.lastSyncAt).getTime()).toBeGreaterThan(Date.now() - 120_000);
    expect(d.deliveries).toMatchObject({ pending: 0, unknown: 0, failed: 0 });

    // Por hora local: 12:00Z = 9 h em São Paulo. Dia anterior: só o pedido das 23:30 do dia 29.
    expect(d.sales.byHour).toHaveLength(24);
    expect(d.sales.byHour[9]).toEqual({ hour: 9, orders: 1, gross: [{ currency: "BRL", amount: "59.70" }] });
    expect(d.sales.previous).toEqual({ orders: 1, units: 1, gross: [{ currency: "BRL", amount: "5.00" }] });

    // Sem período: padrão é hoje no fuso da organização.
    const today = (await owner.request({ method: "GET", url: "/api/v1/dashboard/summary" })).json();
    expect(today.period.from).toBe(today.period.to);
  });
});

describe("auditoria ampliada", () => {
  it("filtra por prefixo de ação, autor, alvo e período; facets só da organização", async () => {
    const { t, owner } = await setup();
    const other = await setup();
    await owner.request({ method: "POST", url: "/api/v1/reports/export", payload: { type: "products", from: "2026-11-30" } });
    await other.owner.request({ method: "POST", url: "/api/v1/reports/export", payload: { type: "products", from: "2026-11-30" } });

    const byPrefix = (await owner.request({ method: "GET", url: "/api/v1/audit?action=report." })).json().items;
    expect(byPrefix).toHaveLength(1);
    expect(byPrefix[0]).toMatchObject({ action: "report.export", actorUserId: t.owner.userId });
    const byActor = (await owner.request({ method: "GET", url: `/api/v1/audit?actorUserId=${t.owner.userId}&targetType=file` })).json().items;
    expect(byActor.length).toBeGreaterThan(0);
    expect(byActor.every((i: { targetType: string }) => i.targetType === "file")).toBe(true);
    const future = (await owner.request({ method: "GET", url: "/api/v1/audit?from=2099-01-01" })).json().items;
    expect(future).toHaveLength(0);
    expect((await owner.request({ method: "GET", url: "/api/v1/audit?action=DROP%20TABLE" })).statusCode).toBe(400);

    const facets = (await owner.request({ method: "GET", url: "/api/v1/audit/facets" })).json();
    expect(facets.actions).toContain("report.export");
    expect(facets.actors.map((a: { userId: string }) => a.userId)).toContain(t.owner.userId);
    expect(facets.actors.map((a: { userId: string }) => a.userId)).not.toContain(other.t.owner.userId);

    const viewer = await login(ctx.app, (await addUser(ctx.db, t.tenantId, "VIEWER")).email);
    expect((await viewer.request({ method: "GET", url: "/api/v1/audit/facets" })).statusCode).toBe(403);
  });
});

describe("instantes no banco", () => {
  it("grava timestamptz no instante correto, independente do fuso do servidor Postgres", async () => {
    const t = await seedTenant(ctx.db);
    const at = new Date("2026-12-01T02:59:00Z");
    const s = await ctx.db.session.create({ data: { tenantId: t.tenantId, userId: t.owner.userId, tokenHash: randomUUID(), expiresAt: at } });
    const [row] = await ctx.db.$queryRaw<{ ok: boolean; drift: number }[]>`
      SELECT expires_at = ${at.toISOString()}::timestamptz AS ok,
             abs(extract(epoch FROM (created_at - now())))::float AS drift
      FROM sessions WHERE id = ${s.id}::uuid`;
    expect(row).toMatchObject({ ok: true });
    expect(row!.drift).toBeLessThan(60);
  });
});
