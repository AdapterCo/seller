import { WhatsAppError, type SendResult, type WhatsAppProvider } from "@adapter/whatsapp";
import { generateMessageIDV2, type AnyMessageContent } from "baileys";
import type { Socket } from "./sessions";

const CHECK_MS = 20_000;
const SEND_MS = 75_000;
const ACK_MS = 20_000;
const ACK_EVENT = "CB:ack,class:message";

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * Envio por uma conexão Baileys. "accepted" só depois da confirmação do servidor do WhatsApp.
 * Dúvida após começar o envio = ambiguous (a outbox marca UNKNOWN e não reenvia).
 */
export function createBaileysProvider(socket: Socket, isConnected: () => boolean, ackMs = ACK_MS): WhatsAppProvider {
  async function send(to: string, content: AnyMessageContent): Promise<SendResult> {
    if (!isConnected()) throw new WhatsAppError("retryable", "NOT_CONNECTED", "WhatsApp desconectado");
    // Também resolve o nono dígito: o WhatsApp devolve o endereço correto.
    const found = await withTimeout(socket.onWhatsApp(to.replace(/\D/g, "")), CHECK_MS).catch(() => undefined);
    if (!found) throw new WhatsAppError("retryable", "CHECK_FAILED", "Não foi possível conferir o número");
    const target = found.find((f) => f.exists);
    if (!target) throw new WhatsAppError("permanent", "NOT_ON_WHATSAPP", "O número não tem WhatsApp");
    if (!isConnected()) throw new WhatsAppError("retryable", "NOT_CONNECTED", "WhatsApp desconectado");

    const messageId = generateMessageIDV2(socket.user?.id);
    let onAck: (node: { attrs: Record<string, string> }) => void = () => undefined;
    const ack = new Promise<string | undefined>((resolve) => {
      onAck = (node) => {
        if (node.attrs.id === messageId) resolve(node.attrs.error);
      };
    });
    socket.ws.on(ACK_EVENT, onAck);
    try {
      let error: string | undefined;
      try {
        await withTimeout(socket.sendMessage(target.jid, content, { messageId }), SEND_MS);
        error = await withTimeout(ack, ackMs);
      } catch {
        throw new WhatsAppError("ambiguous", "NO_CONFIRMATION", "Envio sem confirmação do WhatsApp");
      }
      if (error) throw new WhatsAppError("permanent", `REJECTED_${error}`, "O WhatsApp recusou a mensagem");
      return { providerMessageId: messageId, status: "accepted", providerStatus: "server_ack" };
    } finally {
      socket.ws.off(ACK_EVENT, onAck);
    }
  }

  return {
    name: "baileys",
    get enabled() {
      return isConnected();
    },
    disabledReason: null,
    supportsIdempotency: false,
    maxDocumentBytes: 50 * 1024 * 1024,
    sendText: ({ to, text }) => send(to, { text, linkPreview: null }),
    sendDocument: ({ to, fileName, mimeType, data, caption }) => send(to, { document: data, fileName, mimetype: mimeType, caption }),
    healthCheck: async () => ({ ok: isConnected(), detail: isConnected() ? "Conectado" : "Desconectado" }),
  };
}
