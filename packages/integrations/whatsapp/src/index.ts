import { randomUUID } from "node:crypto";

/**
 * Contrato neutro de envio por WhatsApp (instrucao.md §9).
 * - "accepted" significa ACEITO pelo provedor, não entregue/lido.
 * - Erros classificados para a outbox decidir retry/UNKNOWN:
 *   retryable  → não houve envio (rede antes do envio, 429, 5xx explícito);
 *   permanent  → não adianta repetir (número inválido, documento recusado);
 *   ambiguous  → pode ter sido enviado (timeout após requisição enviada).
 *
 * Integração real: o contrato do Adapter Connect ainda NÃO foi fornecido/validado. Por regra,
 * nenhum endpoint é inventado: o provedor "adapter_connect" fica bloqueado até o contrato existir.
 * Integrações não oficiais têm risco de bloqueio/desconexão do número (documentado).
 */
export interface SendResult {
  providerMessageId: string | null;
  status: "accepted";
  providerStatus?: string;
}

export interface WhatsAppProvider {
  readonly name: string;
  /** Pode enviar de fato? (false = mensagens ficam pendentes, sem consumir tentativas). */
  readonly enabled: boolean;
  /** Motivo quando desabilitado (exibido na interface). */
  readonly disabledReason: string | null;
  /** O provedor deduplica por chave idempotente? Se não, timeout ambíguo vira UNKNOWN. */
  readonly supportsIdempotency: boolean;
  readonly maxDocumentBytes: number;
  sendText(input: { to: string; text: string; idempotencyKey: string }): Promise<SendResult>;
  sendDocument(input: { to: string; fileName: string; mimeType: string; data: Buffer; caption?: string; idempotencyKey: string }): Promise<SendResult>;
  healthCheck(): Promise<{ ok: boolean; detail: string }>;
}

export type WhatsAppErrorKind = "retryable" | "permanent" | "ambiguous";

export class WhatsAppError extends Error {
  readonly kind: WhatsAppErrorKind;
  readonly code: string;
  constructor(kind: WhatsAppErrorKind, code: string, message: string) {
    super(message);
    this.name = "WhatsAppError";
    this.kind = kind;
    this.code = code;
  }
}

/** Normaliza para E.164. Aceita formatos brasileiros comuns ("(11) 99999-9999" → +5511999999999). */
export function normalizePhone(input: string, defaultCountry = "55"): string | null {
  const trimmed = input.trim();
  const digits = trimmed.replace(/\D/g, "");
  let e164: string;
  if (trimmed.startsWith("+")) e164 = `+${digits}`;
  else if (digits.length === 10 || digits.length === 11) e164 = `+${defaultCountry}${digits}`;
  else if (digits.startsWith(defaultCountry) && (digits.length === 12 || digits.length === 13)) e164 = `+${digits}`;
  else return null;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

/** Mascara telefone para logs/interfaces administrativas (+55 11 ****-1234). */
export function maskPhone(e164: string): string {
  return e164.length > 8 ? `${e164.slice(0, 5)}****${e164.slice(-4)}` : "****";
}

/**
 * Provedor simulado — SOMENTE desenvolvimento e testes (recusado em produção pelo factory).
 * Não envia nada; registra em memória (sem conteúdo nos logs) para inspeção em testes.
 */
export class MockWhatsAppProvider implements WhatsAppProvider {
  readonly name = "mock";
  readonly enabled = true;
  readonly disabledReason = null;
  readonly supportsIdempotency = true;
  readonly maxDocumentBytes = 100 * 1024 * 1024;
  readonly sent: { type: "text" | "document"; to: string; idempotencyKey: string; fileName?: string; bytes?: number; text?: string }[] = [];
  private readonly seen = new Map<string, string>();

  private accept(key: string): SendResult {
    // Idempotente: mesma chave devolve o mesmo id sem duplicar.
    const existing = this.seen.get(key);
    if (existing) return { providerMessageId: existing, status: "accepted", providerStatus: "duplicate" };
    const id = `mock-${randomUUID()}`;
    this.seen.set(key, id);
    return { providerMessageId: id, status: "accepted", providerStatus: "accepted" };
  }

  async sendText(input: { to: string; text: string; idempotencyKey: string }): Promise<SendResult> {
    const res = this.accept(input.idempotencyKey);
    if (res.providerStatus !== "duplicate") this.sent.push({ type: "text", to: input.to, idempotencyKey: input.idempotencyKey, text: input.text });
    return res;
  }

  async sendDocument(input: { to: string; fileName: string; data: Buffer; idempotencyKey: string }): Promise<SendResult> {
    const res = this.accept(input.idempotencyKey);
    if (res.providerStatus !== "duplicate") {
      this.sent.push({ type: "document", to: input.to, idempotencyKey: input.idempotencyKey, fileName: input.fileName, bytes: input.data.byteLength });
    }
    return res;
  }

  async healthCheck() {
    return { ok: true, detail: "Provedor simulado (desenvolvimento): nenhuma mensagem sai do servidor" };
  }
}

/** Provedor desabilitado: mantém mensagens pendentes e explica o motivo. */
export class DisabledWhatsAppProvider implements WhatsAppProvider {
  readonly name: string;
  readonly enabled = false;
  readonly disabledReason: string;
  readonly supportsIdempotency = false;
  readonly maxDocumentBytes = 0;
  constructor(name: string, reason: string) {
    this.name = name;
    this.disabledReason = reason;
  }
  async sendText(): Promise<SendResult> {
    throw new WhatsAppError("retryable", "PROVIDER_DISABLED", this.disabledReason);
  }
  async sendDocument(): Promise<SendResult> {
    throw new WhatsAppError("retryable", "PROVIDER_DISABLED", this.disabledReason);
  }
  async healthCheck() {
    return { ok: false, detail: this.disabledReason };
  }
}

export interface ProviderEnv {
  NODE_ENV: string;
  WHATSAPP_PROVIDER?: string;
}

export function createWhatsAppProvider(env: ProviderEnv): WhatsAppProvider {
  const kind = env.WHATSAPP_PROVIDER ?? "disabled";
  if (kind === "mock") {
    if (env.NODE_ENV === "production") {
      return new DisabledWhatsAppProvider("mock", "Provedor simulado não é permitido em produção");
    }
    return new MockWhatsAppProvider();
  }
  if (kind === "adapter_connect") {
    return new DisabledWhatsAppProvider(
      "adapter_connect",
      "Integração Adapter Connect aguardando contrato validado (URL, autenticação, instância e formato de envio). Mensagens ficam na fila.",
    );
  }
  if (kind === "baileys") {
    // A conexão é por organização e vive no worker (apps/worker/src/whatsapp).
    return new DisabledWhatsAppProvider("baileys", "WhatsApp não conectado. Mensagens ficam na fila.");
  }
  return new DisabledWhatsAppProvider(kind, "Nenhum provedor de WhatsApp configurado (WHATSAPP_PROVIDER). Mensagens ficam na fila.");
}
