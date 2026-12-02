import { afterAll, describe, expect, it, vi } from "vitest";
import { ago, getDb, setupAccount } from "./helpers";

afterAll(async () => {
  await getDb().$disconnect();
});

const item = (sku: string, qty = 1, price = "10.00") => ({ itemId: `MLB${sku}`, sku, qty, price });

describe("sincronização por polling", () => {
  it("importação inicial pagina 120 pedidos (50/50/20) e avança o cursor", async () => {
    const env = await setupAccount();
    for (let i = 0; i < 120; i++) {
      env.fake.addOrder({ id: String(5000000000 + i), shipmentId: String(9000000000 + i), lastUpdated: ago(60 * 24 + i), items: [item("A")] });
      env.fake.addShipment(String(9000000000 + i));
    }
    // Fora da janela de 7 dias: não importado.
    env.fake.addOrder({ id: "4999999999", lastUpdated: ago(60 * 24 * 10), items: [item("A")] });

    const res = await env.sync();
    expect(res).toMatchObject({ result: "SUCCEEDED", orders: 120, shipments: 120, pages: 3, initial: true });
    const searchCalls = env.fake.calls.filter((c) => c.path === "/orders/search");
    expect(searchCalls.map((c) => c.query.get("offset"))).toEqual(["0", "50", "100"]);
    expect(await env.db.order.count({ where: { accountId: env.accountId } })).toBe(120);
    const state = await env.db.syncState.findUniqueOrThrow({ where: { accountId: env.accountId } });
    expect(state.initialImportDone).toBe(true);
    expect(state.cursorAt).not.toBeNull();
    expect(state.lockedUntil).toBeNull();
    // Shipments sempre com x-format-new.
    expect(env.fake.calls.filter((c) => c.path.startsWith("/shipments/")).every((c) => c.headers["x-format-new"] === "true")).toBe(true);
  });

  it("falha em uma página não avança o cursor; retomada completa sem duplicar", async () => {
    const env = await setupAccount();
    for (let i = 0; i < 70; i++) env.fake.addOrder({ id: String(6000000000 + i), lastUpdated: ago(100 + i), items: [item("B")] });
    // 1 tentativa + 3 retries do cliente = 4 falhas consumidas; a próxima execução encontra a API saudável.
    env.fake.failNext(/offset=50/, { status: 500, times: 4 });

    const failed = await env.sync();
    expect(failed).toMatchObject({ result: "FAILED", errorCode: "fixture_failure", retryable: true });
    let state = await env.db.syncState.findUniqueOrThrow({ where: { accountId: env.accountId } });
    expect(state.cursorAt).toBeNull();
    expect(state.initialImportDone).toBe(false);
    expect(state.lockedUntil).toBeNull();
    expect(state.lastErrorCode).toBe("fixture_failure");
    const run = await env.db.syncRun.findFirstOrThrow({ where: { accountId: env.accountId }, orderBy: { startedAt: "desc" } });
    expect(run.status).toBe("FAILED");

    const ok = await env.sync();
    expect(ok).toMatchObject({ result: "SUCCEEDED", orders: 70 });
    state = await env.db.syncState.findUniqueOrThrow({ where: { accountId: env.accountId } });
    expect(state.cursorAt).not.toBeNull();
    expect(state.lastErrorCode).toBeNull();
    expect(await env.db.order.count({ where: { accountId: env.accountId } })).toBe(70);
  });

  it("429 com Retry-After é reagendado dentro do cliente e conclui", async () => {
    const env = await setupAccount();
    env.fake.addOrder({ id: "7000000001", lastUpdated: ago(30), items: [item("C")] });
    env.fake.failNext(/orders\/search/, { status: 429, retryAfter: "0", times: 2 });
    expect(await env.sync()).toMatchObject({ result: "SUCCEEDED", orders: 1 });
  });

  it("idempotente; atualização e cancelamento posteriores são aplicados e invalidam o envio", async () => {
    const env = await setupAccount();
    env.fake.addOrder({ id: "7100000001", shipmentId: "8100000001", lastUpdated: ago(120), items: [item("D", 2, "14.290000000000001")], total: "28.58" });
    env.fake.addShipment("8100000001");
    await env.sync();
    await env.sync();
    expect(await env.db.order.count({ where: { accountId: env.accountId } })).toBe(1);
    expect(await env.db.orderItem.count({ where: { order: { accountId: env.accountId } } })).toBe(1);
    let ship = await env.db.shipment.findFirstOrThrow({ where: { accountId: env.accountId } });
    expect(ship.labelState).toBe("ELIGIBLE");
    const it1 = await env.db.orderItem.findFirstOrThrow({ where: { order: { accountId: env.accountId } } });
    expect(it1.unitPrice.toString()).toBe("14.29");

    // Pedido muda: item trocado e depois cancelado.
    env.fake.addOrder({ id: "7100000001", shipmentId: "8100000001", status: "cancelled", lastUpdated: ago(1), items: [item("E", 1, "5.00")] });
    env.fake.addShipment("8100000001", { status: "cancelled", substatus: null });
    expect(await env.sync()).toMatchObject({ result: "SUCCEEDED", initial: false });
    const order = await env.db.order.findFirstOrThrow({ where: { accountId: env.accountId }, include: { items: true } });
    expect(order.status).toBe("cancelled");
    expect(order.cancelledAt).not.toBeNull();
    expect(order.items.map((i) => i.sku)).toEqual(["E"]);
    ship = await env.db.shipment.findFirstOrThrow({ where: { accountId: env.accountId } });
    expect(ship.labelState).toBe("INVALIDATED");
    expect(ship.invalidatedAt).not.toBeNull();
  });

  it("dois pedidos (pack) no mesmo envio geram um envio; Full e não liberados ficam fora", async () => {
    const env = await setupAccount();
    env.fake.addOrder({ id: "7200000001", packId: "2000000000000000001", shipmentId: "8200000001", lastUpdated: ago(50), items: [item("F")] });
    env.fake.addOrder({ id: "7200000002", packId: "2000000000000000001", shipmentId: "8200000001", lastUpdated: ago(49), items: [item("G", 3)] });
    env.fake.addShipment("8200000001");
    env.fake.addOrder({ id: "7200000003", shipmentId: "8200000002", lastUpdated: ago(48), items: [item("H")] });
    env.fake.addShipment("8200000002", { type: "fulfillment" });
    env.fake.addOrder({ id: "7200000004", shipmentId: "8200000003", lastUpdated: ago(47), items: [item("I")] });
    env.fake.addShipment("8200000003", { status: "pending", substatus: null });
    env.fake.addOrder({ id: "7200000005", shipmentId: "8200000004", status: "payment_in_process", lastUpdated: ago(46), items: [item("J")] });
    env.fake.addShipment("8200000004");

    await env.sync();
    const shipments = await env.db.shipment.findMany({
      where: { accountId: env.accountId },
      include: { orders: true },
      orderBy: { externalId: "asc" },
    });
    expect(shipments.map((s) => [s.externalId, s.orders.length, s.labelApplicable, s.labelState])).toEqual([
      ["8200000001", 2, true, "ELIGIBLE"],
      ["8200000002", 1, false, "WAITING"],
      ["8200000003", 1, true, "WAITING"],
      ["8200000004", 1, true, "WAITING"],
    ]);
    expect(env.fake.count(/shipments\/8200000001/)).toBe(1);
    const packOrders = await env.db.order.findMany({ where: { packId: "2000000000000000001" } });
    expect(packOrders).toHaveLength(2);
  });

  it("preserva IDs externos maiores que 2^53", async () => {
    const env = await setupAccount();
    env.fake.addOrder({ id: "20000035088971961234", shipmentId: "40000000000000000001", lastUpdated: ago(10), items: [item("K")] });
    env.fake.addShipment("40000000000000000001");
    await env.sync();
    const order = await env.db.order.findFirstOrThrow({ where: { accountId: env.accountId }, include: { shipments: { include: { shipment: true } } } });
    expect(order.externalId).toBe("20000035088971961234");
    expect(order.shipments[0]!.shipment.externalId).toBe("40000000000000000001");
  });

  it("lease impede execução concorrente da mesma conta", async () => {
    const env = await setupAccount();
    env.fake.addOrder({ id: "7300000001", lastUpdated: ago(10), items: [item("L")] });
    let release!: () => void;
    env.fake.gate = new Promise<void>((r) => (release = r));
    const first = env.sync("AUTO", {}, "w1");
    // Aguarda a primeira execução estar dentro da chamada à API (lease já adquirido).
    await vi.waitFor(() => expect(env.fake.count(/orders\/search/)).toBe(1));
    const others = await Promise.all([env.sync("AUTO", {}, "w2"), env.sync("AUTO", {}, "w3")]);
    expect(others.map((r) => r.result)).toEqual(["SKIPPED_LOCKED", "SKIPPED_LOCKED"]);
    release();
    expect((await first).result).toBe("SUCCEEDED");
  });

  it("lease expirado (job interrompido) é recuperado", async () => {
    const env = await setupAccount();
    await env.db.syncState.create({
      data: { tenantId: env.tenantId, accountId: env.accountId, lockOwner: "morto", lockedUntil: new Date(Date.now() - 1000) },
    });
    expect((await env.sync()).result).toBe("SUCCEEDED");
  });

  it("divide janelas com muitos resultados em vez de depender de offsets altos", async () => {
    const env = await setupAccount();
    for (let i = 0; i < 60; i++) env.fake.addOrder({ id: String(7400000000 + i), lastUpdated: ago(60 * 24 * 3 + i * 60), items: [item("M")] });
    const res = await env.sync("AUTO", { maxWindowResults: 20, pageSize: 10 });
    expect(res).toMatchObject({ result: "SUCCEEDED" });
    expect(await env.db.order.count({ where: { accountId: env.accountId } })).toBe(60);
    const maxOffset = Math.max(...env.fake.calls.filter((c) => c.path === "/orders/search").map((c) => Number(c.query.get("offset"))));
    expect(maxOffset).toBeLessThan(20);
  });

  it("incremental usa sobreposição a partir do cursor arredondado à hora", async () => {
    const env = await setupAccount();
    await env.sync();
    const state = await env.db.syncState.findUniqueOrThrow({ where: { accountId: env.accountId } });
    env.fake.calls.length = 0;
    await env.sync();
    const from = Date.parse(env.fake.calls.find((c) => c.path === "/orders/search")!.query.get("order.date_last_updated.from")!);
    expect(from).toBeLessThanOrEqual(state.cursorAt!.getTime() - 15 * 60_000);
    expect(from % 3600_000).toBe(0);
  });

  it("reconciliação consulta envios e pedidos abertos por ID", async () => {
    const env = await setupAccount();
    env.fake.addOrder({ id: "7500000001", shipmentId: "8500000001", status: "payment_in_process", lastUpdated: ago(60 * 24 * 20), items: [item("N")] });
    env.fake.addShipment("8500000001", { status: "pending", substatus: null });
    // Estado local antigo (fora da janela de atualização).
    const order = await env.db.order.create({
      data: { tenantId: env.tenantId, accountId: env.accountId, externalId: "7500000001", status: "payment_in_process", currency: "BRL", totalAmount: "10.00", dateCreated: new Date(Date.now() - 20 * 86400_000) },
    });
    const ship = await env.db.shipment.create({ data: { tenantId: env.tenantId, accountId: env.accountId, externalId: "8500000001", status: "pending" } });
    await env.db.orderShipment.create({ data: { tenantId: env.tenantId, orderId: order.id, shipmentId: ship.id } });

    // Na API, o pedido foi pago e a etiqueta liberada, sem entrar na janela recente.
    env.fake.addOrder({ id: "7500000001", shipmentId: "8500000001", status: "paid", lastUpdated: ago(60 * 24 * 20), items: [item("N")] });
    env.fake.addShipment("8500000001");

    expect((await env.sync("RECONCILE")).result).toBe("SUCCEEDED");
    expect((await env.db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("paid");
    expect((await env.db.shipment.findUniqueOrThrow({ where: { id: ship.id } })).labelState).toBe("ELIGIBLE");
    const st = await env.db.syncState.findUniqueOrThrow({ where: { accountId: env.accountId } });
    expect(st.lastReconcileAt).not.toBeNull();
  });

  it("escreve somente na organização dona da conta", async () => {
    const a = await setupAccount();
    const b = await setupAccount();
    a.fake.addOrder({ id: "7600000001", lastUpdated: ago(5), items: [item("O")] });
    await a.sync();
    expect(await a.db.order.count({ where: { tenantId: b.tenantId } })).toBe(0);
    expect(await a.db.order.count({ where: { tenantId: a.tenantId } })).toBe(1);
  });
});

describe("cancelamento após inclusão em lote", () => {
  it("invalida o item do lote, libera a reserva e sinaliza o lote para revisão", async () => {
    const env = await setupAccount();
    env.fake.addOrder({ id: "7900000001", shipmentId: "8900000001", lastUpdated: ago(30), items: [item("Z")] });
    env.fake.addShipment("8900000001");
    await env.sync();
    const ship = await env.db.shipment.findFirstOrThrow({ where: { accountId: env.accountId } });
    const batch = await env.db.labelBatch.create({ data: { tenantId: env.tenantId, accountId: env.accountId, status: "READY", idempotencyKey: `k-${ship.id}` } });
    await env.db.labelBatchItem.create({ data: { tenantId: env.tenantId, batchId: batch.id, shipmentId: ship.id, position: 1, status: "GENERATED", reservationActive: true } });
    await env.db.shipment.update({ where: { id: ship.id }, data: { labelState: "GENERATED" } });

    env.fake.addOrder({ id: "7900000001", shipmentId: "8900000001", status: "cancelled", lastUpdated: ago(1), items: [item("Z")] });
    env.fake.addShipment("8900000001", { status: "cancelled", substatus: null });
    await env.sync();

    const it2 = await env.db.labelBatchItem.findFirstOrThrow({ where: { batchId: batch.id } });
    expect(it2).toMatchObject({ status: "INVALIDATED", reservationActive: false, errorCode: "CANCELLED_AFTER_BATCH" });
    expect((await env.db.labelBatch.findUniqueOrThrow({ where: { id: batch.id } })).errorSummary).toContain("revisar");
    expect(await env.db.auditLog.count({ where: { action: "batch.shipment_invalidated", targetId: batch.id } })).toBe(1);
  });
});
