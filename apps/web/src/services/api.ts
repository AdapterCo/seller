/**
 * Cliente HTTP da API interna. Usa cookie de sessão HttpOnly (mesma origem) e envia o
 * token CSRF em mutações. O token CSRF fica apenas em memória.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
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
    const err = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    if (res.status === 401 && !opts.silent401) onUnauthorized?.();
    throw new ApiError(res.status, err?.code ?? "HTTP_ERROR", err?.message ?? `Erro ${res.status}`, err?.details);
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

export const ORDER_STATUS_LABEL: Record<string, string> = {
  confirmed: "Confirmado (não pago)",
  payment_required: "Aguardando pagamento",
  payment_in_process: "Pagamento em processamento",
  partially_paid: "Parcialmente pago",
  paid: "Pago",
  partially_refunded: "Parcialmente reembolsado",
  pending_cancel: "Cancelamento pendente",
  cancelled: "Cancelado",
  invalid: "Inválido",
};

export const LABEL_STATE_LABEL: Record<LabelState, string> = {
  WAITING: "Aguardando",
  ELIGIBLE: "Etiqueta disponível",
  RESERVED: "Em lote",
  GENERATED: "Gerada",
  FAILED: "Falhou",
  INVALIDATED: "Invalidada",
};

/** Formata Decimal recebido como string sem passar por cálculos em float. */
export function formatMoney(value: string, currency = "BRL"): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(Number(value));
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
  updatedAt: string;
}

export const BATCH_STATUS_LABEL: Record<BatchStatus, string> = {
  PENDING: "Na fila",
  PROCESSING: "Gerando",
  READY: "Pronto",
  PARTIAL: "Parcial",
  FAILED: "Falhou",
  INVALIDATED: "Invalidado",
};

export const FILE_KIND_LABEL: Record<string, string> = {
  LABELS_PDF: "Etiquetas (PDF)",
  PICKING_PDF: "Lista de separação (PDF)",
  PICKING_CSV: "Lista de separação (CSV)",
};

export const fileUrl = (id: string) => `/api/v1/files/${id}/download`;

export const ROLE_LABEL: Record<Role, string> = {
  OWNER: "Administrador (OWNER)",
  OPERATOR: "Operador",
  VIEWER: "Consulta",
};
