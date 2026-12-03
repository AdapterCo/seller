/**
 * Cliente HTTP da API interna. Usa cookie de sessão HttpOnly (mesma origem) e envia o
 * token CSRF em mutações. O token CSRF fica apenas em memória.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  /** Identificador do servidor para localizar a falha nos registros. */
  readonly requestId: string | null;

  constructor(status: number, code: string, message: string, details?: unknown, requestId: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

let csrfToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface RequestOptions {
  body?: unknown;
  signal?: AbortSignal;
  /** Não dispara o handler global de 401 (ex.: verificação inicial de sessão, login). */
  silent401?: boolean;
  headers?: Record<string, string>;
}

export async function api<T>(method: Method, path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json", ...opts.headers };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && csrfToken) headers["X-CSRF-Token"] = csrfToken;

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers,
      credentials: "same-origin",
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK_ERROR", "Não foi possível conectar ao servidor. Verifique sua conexão.");
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; details?: unknown; requestId?: string } } | null)?.error;
    if (res.status === 401 && !opts.silent401) onUnauthorized?.();
    const retryAfter = res.status === 429 ? Number(res.headers.get("Retry-After")) : 0;
    const message = err?.message ?? `Erro ${res.status}`;
    throw new ApiError(
      res.status,
      err?.code ?? "HTTP_ERROR",
      retryAfter > 0 ? `${message.replace(/\.$/, "")}. Tente de novo em ${retryAfter} s.` : message,
      err?.details,
      res.status >= 500 ? (err?.requestId ?? null) : null,
    );
  }
  return data as T;
}

// ───── Tipos de resposta ─────

export type Role = "OWNER" | "OPERATOR" | "VIEWER";

export interface Me {
  user: { id: string; email: string; name: string };
  tenant: { id: string; name: string; slug: string; timezone: string; currency: string };
  role: Role;
  permissions: string[];
  memberships: { tenantId: string; tenantName: string; role: Role }[];
  csrfToken: string;
}

export interface Member {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: Role;
  createdAt: string;
}

export interface Invite {
  id: string;
  email: string;
  role: Role;
  status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
  expiresAt: string;
  createdAt: string;
}

export interface AuditItem {
  id: string;
  action: string;
  actorUserId: string | null;
  actorName: string | null;
  targetType: string | null;
  targetId: string | null;
  ip: string | null;
  metadata: unknown;
  createdAt: string;
}

export type LabelState = "WAITING" | "ELIGIBLE" | "RESERVED" | "GENERATED" | "FAILED" | "INVALIDATED";

export interface MarketplaceAccount {
  id: string;
  provider: "MERCADOLIVRE";
  sellerId: string;
  nickname: string | null;
  status: "ACTIVE" | "RECONNECT_REQUIRED" | "DISCONNECTED";
  statusReason: string | null;
  connectedAt: string;
  sync: {
    initialImportDone: boolean;
    running: boolean;
    lastSuccessAt: string | null;
    lastAttemptAt: string | null;
    lastReconcileAt: string | null;
    lagSeconds: number | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
  };
}

export interface ShipmentSummary {
  id: string;
  externalId: string;
  status: string | null;
  substatus: string | null;
  logisticType: string | null;
  labelApplicable: boolean;
  labelState: LabelState;
  labelReason: string | null;
  printStatus: "NOT_CONFIRMED" | "CONFIRMED";
}

export interface Order {
  id: string;
  accountId: string;
  externalId: string;
  packId: string | null;
  status: string;
  paymentStatus: string | null;
  currency: string;
  totalAmount: string;
  dateCreated: string;
  dateUpdated: string | null;
  cancelledAt: string | null;
  items: { itemId: string; variationId: string | null; sku: string | null; title: string; variationLabel: string | null; quantity: number; unitPrice: string }[];
  shipments: ShipmentSummary[];
}

export type BatchStatus = "PENDING" | "PROCESSING" | "READY" | "PARTIAL" | "FAILED" | "INVALIDATED";

export interface BatchSummary {
  id: string;
  number: number | null;
  kind: "NORMAL" | "REPRINT";
  status: BatchStatus;
  accountId: string;
  accountName: string;
  shipmentCount: number;
  counts: { pending: number; generated: number; failed: number; invalidated: number };
  errorSummary: string | null;
  reprintOfId: string | null;
  reprintReason: string | null;
  createdByName: string | null;
  origin: "MANUAL" | "SCHEDULED";
  createdAt: string;
  finishedAt: string | null;
}

export interface BatchDetail extends BatchSummary {
  items: {
    shipmentId: string;
    shipmentExternalId: string;
    position: number;
    status: "PENDING" | "GENERATED" | "FAILED" | "INVALIDATED";
    errorCode: string | null;
    errorMessage: string | null;
    pageStart: number | null;
    pageCount: number | null;
    printStatus: "NOT_CONFIRMED" | "CONFIRMED";
    orderExternalIds: string[];
    units: number;
  }[];
  files: { id: string; kind: string; fileName: string; bytes: number; pages: number | null; volume: number | null; expiresAt: string | null; available: boolean; canDownload: boolean }[];
}

export interface ShipmentRow extends ShipmentSummary {
  accountId: string;
  orderExternalIds: string[];
  units: number;
  products: { sku: string | null; title: string; variationLabel: string | null; quantity: number }[];
  updatedAt: string;
}

export const FILE_KIND_LABEL: Record<string, string> = {
  LABELS_PDF: "Etiquetas (PDF)",
  PICKING_PDF: "Lista de separação (PDF)",
  PICKING_CSV: "Lista de separação (CSV)",
};

export const fileUrl = (id: string) => `/api/v1/files/${id}/download`;

export const ROLE_LABEL: Record<Role, string> = {
  OWNER: "Administrador",
  OPERATOR: "Operador",
  VIEWER: "Consulta",
};

export interface Money {
  currency: string;
  amount: string;
}

export interface DaySeries {
  day: string;
  orders: number;
  units: number;
  gross: Money[];
}

export interface SalesReport {
  period: { from: string; to: string; timezone: string };
  orders: number;
  awaitingPayment: number;
  fullOrders: number;
  units: number;
  distinctProducts: number;
  gross: Money[];
  cancelled: number;
  labels: { available: number; waiting: number; reserved: number; generated: number; printConfirmed: number; failed: number; invalidated: number; notApplicable: number };
  byDay: DaySeries[];
  byAccount: { accountId: string; name: string; orders: number; units: number; gross: Money[] }[];
  products: { key: string; sku: string | null; itemId: string; variationId: string | null; title: string; variationLabel: string | null; currency: string; units: number; orders: number; gross: string }[];
  productsTruncated: boolean;
}

export interface DashboardSummary {
  period: { from: string; to: string; timezone: string };
  sales: {
    orders: number;
    units: number;
    gross: Money[];
    cancelled: number;
    awaitingPayment: number;
    fullOrders: number;
    distinctProducts: number;
    byDay: DaySeries[];
    byHour: { hour: number; orders: number; gross: Money[] }[];
    previous: { orders: number; units: number; gross: Money[] };
    topProducts: { sku: string | null; title: string; variationLabel: string | null; units: number; orders: number }[];
  };
  backlog: { available: number; waiting: number; reserved: number; failed: number; generated: number; generatedNotPrinted: number; notApplicable: number };
  accounts: { id: string; name: string; status: "ACTIVE" | "RECONNECT_REQUIRED" | "DISCONNECTED"; lastSuccessAt: string | null; lagSeconds: number | null; lastErrorMessage: string | null }[];
  lastSyncAt: string | null;
  batches: { attention: number; recent: { id: string; number: number | null; status: BatchStatus; kind: string; shipmentCount: number; createdAt: string }[] };
  deliveries: { enabled: boolean; pending: number; unknown: number; failed: number };
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface OrderDetail extends Order {
  accountName: string;
  batches: { id: string; number: number | null; status: BatchStatus; createdAt: string }[];
}

export interface ShipmentTotals {
  eligible: number;
  waiting: number;
  reserved: number;
  generated: number;
  failed: number;
  invalidated: number;
  notApplicable: number;
  printConfirmed: number;
  batchesToday: number;
}

export interface Picking {
  lines: { key: string; sku: string | null; itemId: string; variationId: string | null; title: string; variationLabel: string | null; units: number; orders: string[]; shipments: string[] }[];
  totalUnits: number;
  totalShipments: number;
  totalOrders: number;
}

export interface Recipient {
  id: string;
  name: string;
  phoneE164: string;
  status: "PENDING_VERIFICATION" | "VERIFIED" | "DISABLED";
  canReceiveReports: boolean;
  canReceiveLabels: boolean;
  verifiedAt: string | null;
  consentNote: string | null;
}

export interface Delivery {
  id: string;
  kind: string;
  status: "PENDING" | "SENDING" | "SENT" | "FAILED" | "UNKNOWN" | "CANCELLED";
  recipientName: string;
  recipientPhone: string;
  batchId: string | null;
  attempts: number;
  lastError: string | null;
  provider: string | null;
  sentAt: string | null;
  createdAt: string;
}

export interface WhatsAppStatus {
  provider: string;
  enabled: boolean;
  detail: string;
  pending: number;
  unknown: number;
  failed: number;
}

export interface Schedule {
  id: string;
  name: string;
  accountId: string | null;
  times: string[];
  weekdays: number[];
  generateLabels: boolean;
  sendDocuments: boolean;
  sendWhenEmpty: boolean;
  enabled: boolean;
  activeSince: string | null;
  recipientIds: string[];
  nextRunAt: string | null;
  lastRun: { status: string; occurrenceAt: string; errorMessage: string | null } | null;
}

export interface ScheduleRun {
  id: string;
  occurrenceAt: string;
  status: string;
  manual: boolean;
  batchId: string | null;
  errorMessage: string | null;
  messages: number;
}
