import { http, HttpResponse } from "msw";
import type { BatchDetail, Me, Role, ShipmentRow } from "../services/api";
import { server } from "./setup";

/** Dados sintéticos, usados só nos testes. */
const PERMISSIONS: Record<Role, string[]> = {
  OWNER: ["org:manage", "members:manage", "accounts:manage", "accounts:sync", "sales:read", "shipping:operate", "labels:read", "labels:reprint", "recipients:manage", "schedules:manage", "audit:read"],
  OPERATOR: ["accounts:sync", "sales:read", "shipping:operate", "labels:read", "labels:reprint"],
  VIEWER: ["sales:read"],
};

export const me = (role: Role = "OWNER", tenant = "t1"): Me => ({
  user: { id: "u1", email: "pessoa@exemplo.test", name: "Pessoa Teste" },
  tenant: { id: tenant, name: `Org ${tenant}`, slug: tenant, timezone: "America/Sao_Paulo", currency: "BRL" },
  role,
  permissions: PERMISSIONS[role],
  memberships: [
    { tenantId: "t1", tenantName: "Org t1", role },
    { tenantId: "t2", tenantName: "Org t2", role },
  ],
  csrfToken: "csrf",
});

export const account = (id = "a1") => ({
  id,
  provider: "MERCADOLIVRE",
  sellerId: "100",
  nickname: `Loja ${id}`,
  status: "ACTIVE",
  statusReason: null,
  connectedAt: "2026-11-01T10:00:00Z",
  sync: { initialImportDone: true, running: false, lastSuccessAt: "2026-11-01T10:00:00Z", lastAttemptAt: null, lastReconcileAt: null, lagSeconds: 60, lastErrorCode: null, lastErrorMessage: null },
});

export const shipment = (n: number): ShipmentRow => ({
  id: `s${n}`,
  externalId: `9000${n}`,
  status: "ready_to_ship",
  substatus: "ready_to_print",
  logisticType: "cross_docking",
  labelApplicable: true,
  labelState: "ELIGIBLE",
  labelReason: null,
  printStatus: "NOT_CONFIRMED",
  accountId: "a1",
  orderExternalIds: n === 1 ? ["701", "702"] : [`70${n + 1}`],
  units: n,
  products: [{ sku: `SKU-${n}`, title: `Produto ${n}`, variationLabel: null, quantity: n }],
  updatedAt: "2026-11-01T10:00:00Z",
});

export const batch = (over: Partial<BatchDetail> = {}): BatchDetail => ({
  id: "b1",
  number: 7,
  kind: "NORMAL",
  status: "READY",
  accountId: "a1",
  accountName: "Loja a1",
  shipmentCount: 2,
  counts: { pending: 0, generated: 2, failed: 0, invalidated: 0 },
  errorSummary: null,
  reprintOfId: null,
  reprintReason: null,
  createdByName: "Pessoa Teste",
  origin: "MANUAL",
  createdAt: "2026-11-01T10:00:00Z",
  finishedAt: "2026-11-01T10:01:00Z",
  items: [],
  files: [{ id: "f1", kind: "LABELS_PDF", fileName: "lote-7.pdf", bytes: 2048, pages: 2, volume: null, expiresAt: null, available: true, canDownload: true }],
  ...over,
});

export const api = (path: string) => `*/api/v1${path}`;

export function signedIn(role: Role = "OWNER") {
  server.use(
    http.get(api("/auth/me"), () => HttpResponse.json(me(role))),
    http.get(api("/accounts"), () => HttpResponse.json({ items: [account()], integrationConfigured: true })),
  );
}
