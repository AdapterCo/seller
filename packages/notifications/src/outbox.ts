import type { Db, MessageKind, Prisma } from "@adapter/db";
import type { Storage } from "@adapter/storage";
import { WhatsAppError, type WhatsAppProvider } from "@adapter/whatsapp";

/**
 * Outbox persistente de WhatsApp (instrucao.md §9):
 * - chave idempotente por organização (lote/destinatário/tipo) → nunca duplica mensagem;
 * - claim com FOR UPDATE SKIP LOCKED + lease → vários workers sem envio duplo;
 * - retries limitados com backoff apenas quando o envio comprovadamente não ocorreu;
 * - timeout ambíguo com provedor sem idempotência → UNKNOWN (exige reconciliação manual);
 * - envio interrompido (lease expirado) → UNKNOWN, nunca reenviado automaticamente;
 * - SENT = aceito pelo provedor (não significa entregue/lido);
 * - permissões do destinatário revalidadas no momento do envio.
 */
export type OutboxPayload = { type: "text"; text: string } | { type: "document"; fileId: string; caption?: string };

export interface EnqueueInput {
  tenantId: string;
  recipientId: string;
  kind: MessageKind;
  idempotencyKey: string;
  payload: OutboxPayload;
  batchId?: string | null;
  scheduleRunId?: string | null;
}

type DbLike = Pick<Db, "outboxMessage">;

/** Idempotente: a mesma chave devolve a mensagem existente. */
export async function enqueueMessage(db: DbLike, input: EnqueueInput): Promise<{ id: string; created: boolean }> {
  const res = await db.outboxMessage.createMany({
    data: [
      {
        tenantId: input.tenantId,
        recipientId: input.recipientId,
        kind: input.kind,
        idempotencyKey: input.idempotencyKey,
        payload: input.payload as unknown as Prisma.InputJsonObject,
        batchId: input.batchId ?? null,
        scheduleRunId: input.scheduleRunId ?? null,
      },
    ],
    skipDuplicates: true,
  });
  const row = await db.outboxMessage.findUniqueOrThrow({
    where: { tenantId_idempotencyKey: { tenantId: input.tenantId, idempotencyKey: input.idempotencyKey } },
    select: { id: true },
  });
  return { id: row.id, created: res.count === 1 };
}

export interface DispatchDeps {
  db: Db;
  storage: Storage;
  provider: WhatsAppProvider;
  now?: () => Date;
  leaseMs?: number;
  backoffBaseMs?: number;
  /** Só despacha mensagens desta organização (provedor com conexão própria por organização). */
  tenantId?: string;
  /** Limite por chamada (WhatsApp tem limites de taxa por número). */
  batchSize?: number;
}

export interface DispatchResult {
  sent: number;
  retried: number;
  failed: number;
  unknown: number;
  cancelled: number;
  skippedProviderDisabled: boolean;
}

/** Envios interrompidos (worker caiu durante a chamada) viram UNKNOWN: podem ter saído. */
export async function recoverStuckMessages(db: Db, now = new Date()): Promise<number> {
  const stuck = await db.outboxMessage.findMany({ where: { status: "SENDING", lockedUntil: { lt: now } }, select: { id: true, tenantId: true, attempts: true } });
  for (const m of stuck) {
    await db.$transaction([
      db.outboxMessage.update({
        where: { id: m.id },
        data: { status: "UNKNOWN", lockedUntil: null, lastError: "Envio interrompido sem confirmação do provedor; verifique antes de reenviar" },
      }),
      db.deliveryAttempt.updateMany({ where: { outboxId: m.id, attempt: m.attempts, finishedAt: null }, data: { status: "UNKNOWN", finishedAt: now, error: "interrompido" } }),
    ]);
  }
  return stuck.length;
}

export async function dispatchOutbox(deps: DispatchDeps): Promise<DispatchResult> {
  const { db, storage, provider } = deps;
  const now = deps.now ?? (() => new Date());
  const result: DispatchResult = { sent: 0, retried: 0, failed: 0, unknown: 0, cancelled: 0, skippedProviderDisabled: false };
  if (!provider.enabled) {
    // Sem provedor: mensagens permanecem PENDING sem consumir tentativas.
    result.skippedProviderDisabled = true;
    return result;
  }
  const leaseMs = deps.leaseMs ?? 2 * 60_000;
  const base = deps.backoffBaseMs ?? 30_000;
  // Datas em SQL bruto vão como ISO UTC explícito: o driver envia Date sem fuso e o Postgres
  // interpretaria no fuso da sessão.
  const claimed = await db.$queryRaw<{ id: string }[]>`
    UPDATE outbox_messages
       SET status = 'SENDING'::"OutboxStatus",
           locked_until = ${new Date(now().getTime() + leaseMs).toISOString()}::timestamptz,
           attempts = attempts + 1,
           provider = ${provider.name},
           updated_at = now()
     WHERE id IN (
       SELECT id FROM outbox_messages
        WHERE status = 'PENDING'::"OutboxStatus" AND next_attempt_at <= ${now().toISOString()}::timestamptz
          AND (${deps.tenantId ?? null}::uuid IS NULL OR tenant_id = ${deps.tenantId ?? null}::uuid)
        ORDER BY next_attempt_at, id
        LIMIT ${deps.batchSize ?? 20}
        FOR UPDATE SKIP LOCKED)
    RETURNING id`;

  for (const { id } of claimed) {
    const msg = await db.outboxMessage.findUniqueOrThrow({ where: { id }, include: { recipient: true } });
    const attempt = await db.deliveryAttempt.create({ data: { tenantId: msg.tenantId, outboxId: id, attempt: msg.attempts, status: "SENDING" } });
    const finish = async (status: "SENT" | "PENDING" | "FAILED" | "UNKNOWN" | "CANCELLED", extra: Prisma.OutboxMessageUpdateInput, error?: string, providerStatus?: string) => {
      await db.$transaction([
        db.outboxMessage.update({ where: { id }, data: { status, lockedUntil: null, ...extra } }),
        db.deliveryAttempt.update({
          where: { id: attempt.id },
          data: { status: status === "PENDING" ? "FAILED" : status, finishedAt: now(), error: error?.slice(0, 300) ?? null, providerStatus: providerStatus ?? null, providerMessageId: (extra.providerMessageId as string | undefined) ?? null },
        }),
      ]);
    };

    // Revalidação de autorização no momento do envio.
    const r = msg.recipient;
    const allowed = r.status === "VERIFIED" && (msg.kind === "LABELS" ? r.canReceiveLabels : r.canReceiveReports || r.canReceiveLabels);
    if (!allowed) {
      await finish("CANCELLED", { lastError: "Destinatário não verificado ou sem permissão para este conteúdo" }, "sem permissão");
      result.cancelled++;
      continue;
    }

    try {
      const payload = msg.payload as unknown as OutboxPayload;
      let res;
      if (payload.type === "text") {
        res = await provider.sendText({ to: r.phoneE164, text: payload.text, idempotencyKey: msg.idempotencyKey });
      } else {
        const file = await db.fileArtifact.findFirst({ where: { id: payload.fileId, tenantId: msg.tenantId } });
        if (!file || file.deletedAt || (file.expiresAt && file.expiresAt <= now())) {
          await finish("FAILED", { lastError: "Arquivo expirado ou indisponível" }, "arquivo indisponível");
          result.failed++;
          continue;
        }
        if (file.bytes > provider.maxDocumentBytes) {
          await finish("FAILED", { lastError: "Arquivo acima do limite do provedor; use o download autenticado" }, "arquivo grande");
          result.failed++;
          continue;
        }
        const data = await storage.read(file.storageKey);
        res = await provider.sendDocument({ to: r.phoneE164, fileName: file.fileName, mimeType: file.mimeType, data, caption: payload.caption, idempotencyKey: msg.idempotencyKey });
      }
      await finish("SENT", { providerMessageId: res.providerMessageId, sentAt: now(), lastError: null }, undefined, res.providerStatus);
      result.sent++;
    } catch (err) {
      const e = err instanceof WhatsAppError ? err : new WhatsAppError("ambiguous", "INTERNAL", (err as Error)?.name ?? "erro");
      if (e.kind === "permanent") {
        await finish("FAILED", { lastError: `${e.code}: ${e.message}` }, e.code);
        result.failed++;
      } else if (e.kind === "ambiguous" && !provider.supportsIdempotency) {
        await finish("UNKNOWN", { lastError: "Resultado incerto (timeout após envio); confirme no WhatsApp antes de reenviar" }, e.code);
        result.unknown++;
      } else if (msg.attempts >= msg.maxAttempts) {
        await finish("FAILED", { lastError: `${e.code}: tentativas esgotadas` }, e.code);
        result.failed++;
      } else {
        const delay = Math.min(3600_000, base * 2 ** (msg.attempts - 1));
        await finish("PENDING", { nextAttemptAt: new Date(now().getTime() + delay), lastError: `${e.code}: nova tentativa agendada` }, e.code);
        result.retried++;
      }
    }
  }
  return result;
}

export class DeliveryError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "DeliveryError";
    this.code = code;
  }
}

/**
 * Reconciliação manual de mensagens UNKNOWN/FAILED:
 * - mark_sent: operador confirmou que chegou (não reenvia);
 * - resend: volta à fila (mesma chave idempotente) com novas tentativas;
 * - cancel: encerra sem envio.
 */
export async function resolveDelivery(db: Db, tenantId: string, id: string, action: "mark_sent" | "resend" | "cancel"): Promise<void> {
  const msg = await db.outboxMessage.findFirst({ where: { id, tenantId } });
  if (!msg) throw new DeliveryError("NOT_FOUND", "Mensagem não encontrada");
  if (msg.status !== "UNKNOWN" && msg.status !== "FAILED") throw new DeliveryError("INVALID_STATE", "Somente mensagens com resultado incerto ou falha podem ser resolvidas");
  const data: Prisma.OutboxMessageUpdateInput =
    action === "mark_sent"
      ? { status: "SENT", sentAt: new Date(), lastError: "Marcada como enviada manualmente" }
      : action === "cancel"
        ? { status: "CANCELLED", lastError: "Cancelada manualmente" }
        : { status: "PENDING", nextAttemptAt: new Date(), maxAttempts: msg.attempts + 3, lastError: null };
  await db.outboxMessage.update({ where: { id }, data });
}
