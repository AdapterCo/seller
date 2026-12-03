import { Ban, Clock, HelpCircle, LoaderCircle, type LucideIcon } from "lucide-react";

export type Tone = "success" | "warning" | "danger" | "info" | "neutral";
export interface Status {
  label: string;
  tone: Tone;
  icon?: LucideIcon;
}
type StatusMap = Record<string, Status>;

/** Estado novo do servidor nunca é tratado como sucesso. */
const UNKNOWN: Status = { label: "Estado desconhecido", tone: "neutral", icon: HelpCircle };
const get =
  (map: StatusMap) =>
  (key: string | null | undefined): Status =>
    (key && map[key]) || UNKNOWN;

const waiting = (label: string): Status => ({ label, tone: "warning", icon: Clock });
const queued = (label: string): Status => ({ label, tone: "neutral", icon: Clock });
const running = (label: string): Status => ({ label, tone: "info", icon: LoaderCircle });
const ok = (label: string): Status => ({ label, tone: "success" });
const warn = (label: string): Status => ({ label, tone: "warning" });
const bad = (label: string): Status => ({ label, tone: "danger" });
const blocked = (label: string): Status => ({ label, tone: "danger", icon: Ban });
const off = (label: string): Status => ({ label, tone: "neutral", icon: Ban });

export const ORDER_STATUS: StatusMap = {
  confirmed: waiting("Confirmado, não pago"),
  payment_required: waiting("Aguardando pagamento"),
  payment_in_process: waiting("Pagamento em processamento"),
  partially_paid: warn("Parcialmente pago"),
  paid: ok("Pago"),
  partially_refunded: warn("Parcialmente reembolsado"),
  pending_cancel: waiting("Cancelamento pendente"),
  cancelled: blocked("Cancelado"),
  invalid: blocked("Inválido"),
};
export const orderStatus = get(ORDER_STATUS);

export const labelStatus = get({
  WAITING: waiting("Aguardando"),
  ELIGIBLE: ok("Disponível"),
  RESERVED: running("Em lote"),
  GENERATED: { label: "Gerada", tone: "info" },
  FAILED: bad("Falhou"),
  INVALIDATED: blocked("Invalidada"),
});

export const BATCH_STATUS: StatusMap = {
  PENDING: queued("Na fila"),
  PROCESSING: running("Gerando"),
  READY: ok("Pronto"),
  PARTIAL: warn("Parcial"),
  FAILED: bad("Falhou"),
  INVALIDATED: blocked("Invalidado"),
};
export const batchStatus = get(BATCH_STATUS);
export const batchItemStatus = get({ PENDING: queued("Pendente"), GENERATED: ok("Gerada"), FAILED: bad("Falhou"), INVALIDATED: blocked("Invalidada") });
export const accountStatus = get({ ACTIVE: ok("Ativa"), RECONNECT_REQUIRED: warn("Reconexão necessária"), DISCONNECTED: off("Desconectada") });
export const deliveryStatus = get({
  PENDING: queued("Na fila"),
  SENDING: running("Enviando"),
  SENT: ok("Aceita pelo WhatsApp"),
  FAILED: bad("Falhou"),
  UNKNOWN: { label: "Resultado incerto", tone: "warning", icon: HelpCircle },
  CANCELLED: off("Cancelada"),
});
export const recipientStatus = get({ PENDING_VERIFICATION: waiting("Aguardando verificação"), VERIFIED: ok("Verificado"), DISABLED: off("Desativado") });
export const runStatus = get({
  PENDING: queued("Pendente"),
  RUNNING: running("Executando"),
  SUCCEEDED: ok("Concluída"),
  FAILED: bad("Falhou"),
  MISSED: warn("Perdida"),
  SKIPPED: { label: "Nada a enviar", tone: "neutral" },
});
export const inviteStatus = get({ PENDING: waiting("Pendente"), ACCEPTED: ok("Aceito"), REVOKED: off("Revogado"), EXPIRED: off("Expirado") });
export const printStatus = get({ CONFIRMED: ok("Confirmada"), NOT_CONFIRMED: queued("Não confirmada") });
