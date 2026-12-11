import type { BatchDetail, DashboardSummary, Delivery, MarketplaceAccount, Me, Order, Picking, Recipient, SalesReport, Schedule, ShipmentRow } from "../src/services/api";

/** Dados sintéticos, só para os testes de navegador: Mercado Livre e WhatsApp são simulados. */
const at = "2026-11-20T13:00:00Z";
export const me: Me = {
  user: { id: "u1", email: "pessoa@exemplo.test", name: "Pessoa Teste" },
  tenant: { id: "t1", name: "Organização de Teste", slug: "t1", timezone: "America/Sao_Paulo", currency: "BRL" },
  role: "OWNER",
  permissions: ["org:manage", "members:manage", "accounts:manage", "accounts:sync", "sales:read", "shipping:operate", "labels:read", "labels:reprint", "recipients:manage", "schedules:manage", "audit:read"],
  memberships: [{ tenantId: "t1", tenantName: "Organização de Teste", role: "OWNER" }],
  csrfToken: "csrf",
};
const account: MarketplaceAccount = {
  id: "a1", provider: "MERCADOLIVRE", sellerId: "100", nickname: "LOJA_TESTE_COM_NOME_COMPRIDO", status: "ACTIVE", statusReason: null, connectedAt: at,
  sync: { initialImportDone: true, running: false, lastSuccessAt: at, lastAttemptAt: at, lastReconcileAt: at, lagSeconds: 60, lastErrorCode: null, lastErrorMessage: null },
};
const title = "Adaptador de tomada universal bivolt para viagem com duas portas USB";
const shipment = (n: number): ShipmentRow => ({
  id: `s${n}`, externalId: `4500000000${n}`, status: "ready_to_ship", substatus: "ready_to_print", logisticType: "cross_docking", labelApplicable: true,
  labelState: "ELIGIBLE", labelReason: null, printStatus: "NOT_CONFIRMED", accountId: "a1", orderExternalIds: [`200000000000${n}`], units: n,
  products: [{ sku: `SKU-${n}`, title, variationLabel: "Preto", quantity: n }], updatedAt: at,
});
const batch: BatchDetail = {
  id: "b1", number: 7, kind: "NORMAL", status: "READY", accountId: "a1", accountName: account.nickname!, shipmentCount: 2, counts: { pending: 0, generated: 2, failed: 0, invalidated: 0 },
  errorSummary: null, reprintOfId: null, reprintReason: null, createdByName: "Pessoa Teste", origin: "MANUAL", createdAt: at, finishedAt: at,
  items: [1, 2].map((n) => ({ shipmentId: `s${n}`, shipmentExternalId: `4500000000${n}`, position: n, status: "GENERATED", errorCode: null, errorMessage: null, pageStart: n, pageCount: 1, printStatus: "NOT_CONFIRMED", orderExternalIds: [`200000000000${n}`], units: n })),
  files: ["LABELS_PDF", "PICKING_PDF", "PICKING_CSV"].map((kind, i) => ({ id: `f${i}`, kind, fileName: `lote-7-${i}.pdf`, bytes: 20480, pages: 2, volume: null, expiresAt: null, available: true, canDownload: true })),
};
const order: Order = {
  id: "o1", accountId: "a1", externalId: "2000000000001", packId: null, status: "paid", paymentStatus: "approved", currency: "BRL", totalAmount: "1234.50", dateCreated: at, dateUpdated: at, cancelledAt: null,
  items: [{ itemId: "MLB1", variationId: null, sku: "SKU-1", title, variationLabel: "Preto", quantity: 2, unitPrice: "617.25" }], shipments: [shipment(1)],
};
const brl = (amount: string) => [{ currency: "BRL", amount }];
const days = Array.from({ length: 7 }, (_, i) => ({ day: `2026-11-${14 + i}`, orders: i + 2, units: i + 3, gross: brl(`${(i + 1) * 310}.00`) }));
const period = { from: "2026-11-14", to: "2026-11-20", timezone: "America/Sao_Paulo" };
const dashboard: DashboardSummary = {
  period,
  sales: {
    orders: 35, units: 42, gross: brl("8680.00"), cancelled: 1, awaitingPayment: 2, fullOrders: 3, distinctProducts: 4, byDay: days,
    byHour: Array.from({ length: 24 }, (_, hour) => ({ hour, orders: hour % 5, gross: brl(`${(hour % 5) * 100}.00`) })),
    previous: { orders: 30, units: 36, gross: brl("8000.00") }, topProducts: [{ sku: "SKU-1", title, variationLabel: "Preto", units: 20, orders: 18 }],
  },
  backlog: { available: 3, waiting: 1, reserved: 0, failed: 1, generated: 5, generatedNotPrinted: 2, notApplicable: 3 },
  accounts: [{ id: "a1", name: account.nickname!, status: "ACTIVE", lastSuccessAt: at, lagSeconds: 60, lastErrorMessage: null }],
  lastSyncAt: at, batches: { attention: 1, recent: [{ id: "b1", number: 7, status: "READY", kind: "NORMAL", shipmentCount: 2, createdAt: at }] },
  deliveries: { enabled: true, pending: 1, unknown: 1, failed: 0 },
};
const report: SalesReport = {
  period, orders: 35, awaitingPayment: 2, fullOrders: 3, units: 42, distinctProducts: 1, gross: brl("8680.00"), cancelled: 1,
  labels: { available: 3, waiting: 1, reserved: 0, generated: 5, printConfirmed: 3, failed: 1, invalidated: 0, notApplicable: 3 }, byDay: days,
  byAccount: [{ accountId: "a1", name: account.nickname!, orders: 35, units: 42, gross: brl("8680.00") }],
  products: [{ key: "p1", sku: "SKU-1", itemId: "MLB1", variationId: null, title, variationLabel: "Preto", currency: "BRL", units: 42, orders: 35, gross: "8680.00" }], productsTruncated: false,
};
const picking: Picking = {
  lines: [{ key: "p1", sku: "SKU-1", itemId: "MLB1", variationId: null, title, variationLabel: "Preto", units: 3, orders: ["2000000000001", "2000000000002"], shipments: ["45000000001", "45000000002"] }],
  totalUnits: 3, totalShipments: 2, totalOrders: 2,
};
const recipient: Recipient = { id: "r1", name: "Expedição", phoneE164: "+5500000000000", status: "VERIFIED", canReceiveReports: true, canReceiveLabels: true, verifiedAt: at, consentNote: null };
const delivery: Delivery = { id: "d1", kind: "SUMMARY", status: "UNKNOWN", recipientName: "Expedição", recipientPhone: "+5500000000000", batchId: "b1", attempts: 1, lastError: "Sem confirmação", provider: "baileys", sentAt: null, createdAt: at };
const schedule: Schedule = {
  id: "g1", name: "Etiquetas da manhã", accountId: "a1", times: ["08:00", "14:30"], weekdays: [1, 2, 3, 4, 5], generateLabels: true, sendDocuments: true, sendWhenEmpty: false, enabled: true, activeSince: at,
  recipientIds: ["r1"], nextRunAt: "2026-11-21T11:00:00Z", lastRun: { status: "SUCCEEDED", occurrenceAt: at, errorMessage: null },
};
const list = (...items: unknown[]) => ({ items, nextCursor: null });

export const responses: Record<string, unknown> = {
  "/auth/me": me,
  "/public/info": { signupEnabled: false, termsVersion: "2026-12-11", legal: null },
  "/tenant/settings": { pollIntervalSeconds: 120, fileRetentionDays: 7, initialImportDays: 7 },
  "/accounts": { items: [account], integrationConfigured: true },
  "/dashboard/summary": dashboard,
  "/orders": list(order),
  "/orders/o1": { ...order, accountName: account.nickname, batches: [] },
  "/shipments": list(shipment(1), shipment(2), shipment(3)),
  "/shipments/summary": { eligible: 3, waiting: 1, reserved: 0, generated: 5, failed: 1, invalidated: 0, notApplicable: 3, printConfirmed: 3, batchesToday: 1 },
  "/batches": list(batch),
  "/batches/b1": batch,
  "/batches/b1/picking": picking,
  "/deliveries": list(delivery),
  "/recipients": list(recipient),
  "/recipients/r1/test": { created: true },
  "/schedules": list(schedule),
  "/schedules/g1/runs": list(),
  "/whatsapp/status": { provider: "baileys", enabled: true, detail: "Conectado", pending: 1, unknown: 1, failed: 0 },
  "/whatsapp/connection": { available: true, status: "CONNECTED", phone: "+5500000000000", qr: null, lastError: null, connectedAt: at },
  "/reports/sales": report,
  "/reports/exports": list(),
  "/members": list({ id: "m1", userId: "u1", name: "Pessoa Teste", email: "pessoa@exemplo.test", role: "OWNER", createdAt: at }),
  "/invites": list({ id: "i1", email: "convidado@exemplo.test", role: "OPERATOR", status: "PENDING", expiresAt: at, createdAt: at }),
  "/audit": list({ id: "e1", action: "batch.create", actorUserId: "u1", actorName: "Pessoa Teste", targetType: "batch", targetId: "b1", ip: "127.0.0.1", metadata: { number: 7 }, createdAt: at }),
  "/audit/facets": { actions: ["batch.create"], actors: [{ userId: "u1", name: "Pessoa Teste" }] },
};
