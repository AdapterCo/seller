import type { Db } from "@adapter/db";
import { BatchError, createNormalBatch } from "@adapter/expedition";
import { localParts, localTimeToUtc } from "@adapter/shared/time";
import { buildDailySummaryText, NotificationError, queueBatchDelivery } from "./messages";
import { enqueueMessage } from "./outbox";

/**
 * Agendamentos (instrucao.md §10): horários locais por organização, dias da semana,
 * destinatários e ações. Scheduler persistente:
 * - ocorrência única por (agendamento, instante UTC) — deduplicada pelo índice único;
 * - recuperação após reinício: ocorrência perdida há até 60 min é executada; mais antiga fica MISSED;
 * - só considera ocorrências após a ativação (active_since);
 * - não envia resumo vazio, salvo `sendWhenEmpty`.
 */
export const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function occurrencesBetween(s: { times: string[]; weekdays: number[] }, tz: string, from: Date, to: Date): Date[] {
  const out: Date[] = [];
  const days = new Set<string>();
  for (let t = from.getTime() - 86400_000; t <= to.getTime() + 86400_000; t += 3600_000 * 12) days.add(localParts(new Date(t), tz).day);
  for (const day of [...days].sort()) {
    const weekday = localParts(localTimeToUtc(day, 12, 0, tz), tz).isoWeekday;
    if (!s.weekdays.includes(weekday)) continue;
    for (const time of s.times) {
      const m = TIME_RE.exec(time);
      if (!m) continue;
      const at = localTimeToUtc(day, Number(m[1]), Number(m[2]), tz);
      if (at > from && at <= to) out.push(at);
    }
  }
  return out.sort((a, b) => a.getTime() - b.getTime());
}

export interface PlanOptions {
  lateToleranceMs?: number;
  lookbackMs?: number;
}

/** Cria as ocorrências devidas (idempotente). Retorna IDs de execuções PENDING a processar. */
export async function planScheduleRuns(db: Db, now = new Date(), opts: PlanOptions = {}): Promise<{ id: string; tenantId: string }[]> {
  const tolerance = opts.lateToleranceMs ?? 60 * 60_000;
  const lookback = opts.lookbackMs ?? 24 * 3600_000;
  const schedules = await db.schedule.findMany({ where: { enabled: true, activeSince: { not: null } }, include: { tenant: { select: { timezone: true } } } });
  for (const s of schedules) {
    const from = new Date(Math.max(s.activeSince!.getTime(), now.getTime() - lookback));
    const occ = occurrencesBetween(s, s.tenant.timezone, from, now);
    if (occ.length === 0) continue;
    await db.scheduleRun.createMany({
      data: occ.map((at) => ({
        tenantId: s.tenantId,
        scheduleId: s.id,
        occurrenceAt: at,
        status: now.getTime() - at.getTime() <= tolerance ? ("PENDING" as const) : ("MISSED" as const),
        ...(now.getTime() - at.getTime() > tolerance ? { errorMessage: "Ocorrência perdida (servidor indisponível por mais de 60 min)" } : {}),
      })),
      skipDuplicates: true,
    });
  }
  return db.scheduleRun.findMany({
    where: { status: "PENDING", OR: [{ manual: true }, { occurrenceAt: { gte: new Date(now.getTime() - tolerance) } }] },
    select: { id: true, tenantId: true },
    orderBy: { occurrenceAt: "asc" },
    take: 100,
  });
}

/** Disparo manual (POST /schedules/:id/run). */
export async function createManualRun(db: Db, tenantId: string, scheduleId: string): Promise<string> {
  const s = await db.schedule.findFirst({ where: { id: scheduleId, tenantId } });
  if (!s) throw new NotificationError("NOT_FOUND", "Agendamento não encontrado");
  const run = await db.scheduleRun.create({ data: { tenantId, scheduleId, occurrenceAt: new Date(), manual: true } });
  return run.id;
}

export interface RunDeps {
  db: Db;
  /** Processa um lote recém-criado (worker: processBatch com lease). */
  processBatch: (tenantId: string, batchId: string) => Promise<unknown>;
  now?: () => Date;
}

export async function executeScheduleRun(deps: RunDeps, runId: string): Promise<{ status: string; messages: number }> {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  // Claim atômico (execuções RUNNING abandonadas há 30 min podem ser retomadas; tudo é idempotente).
  const claimed = await db.scheduleRun.updateMany({
    where: { id: runId, OR: [{ status: "PENDING" }, { status: "RUNNING", startedAt: { lt: new Date(now().getTime() - 30 * 60_000) } }] },
    data: { status: "RUNNING", startedAt: now() },
  });
  if (claimed.count === 0) return { status: "SKIPPED_LOCKED", messages: 0 };
  const run = await db.scheduleRun.findUniqueOrThrow({ where: { id: runId }, include: { schedule: { include: { recipients: true } } } });
  const s = run.schedule;
  const tenantId = run.tenantId;
  try {
    const recipientIds = s.recipients.map((r) => r.recipientId);
    const recipients = await db.recipient.findMany({ where: { tenantId, id: { in: recipientIds }, status: "VERIFIED" } });
    const accounts = await db.marketplaceAccount.findMany({
      where: { tenantId, status: "ACTIVE", ...(s.accountId ? { id: s.accountId } : {}) },
      orderBy: { createdAt: "asc" },
    });
    let messages = 0;
    let firstBatch: string | null = null;
    const notes: string[] = [];

    for (const account of accounts) {
      let batchId: string | null = null;
      if (s.generateLabels) {
        try {
          // Chave por execução+conta: repetir a execução (retry) reaproveita o mesmo lote.
          batchId = (await createNormalBatch(db, { tenantId, accountId: account.id, userId: null, idempotencyKey: `schedule:${run.id}:${account.id}`, scheduleRunId: run.id })).batchId;
          await deps.processBatch(tenantId, batchId);
          firstBatch ??= batchId;
        } catch (err) {
          if (!(err instanceof BatchError && err.code === "NOTHING_TO_BATCH")) throw err;
        }
      }
      if (recipients.length === 0) continue;

      if (batchId && s.sendDocuments) {
        try {
          messages += (await queueBatchDelivery(db, { tenantId, batchId, recipientIds: recipients.map((r) => r.id), scheduleRunId: run.id })).messages;
          continue;
        } catch (err) {
          if (!(err instanceof NotificationError)) throw err;
          notes.push(`${account.nickname ?? account.sellerId}: ${err.message}`);
        }
      }
      const text = await buildDailySummaryText(db, tenantId, account.id, now());
      if (!text && !s.sendWhenEmpty) continue;
      const body = text ?? `📦 CENTRAL DE EXPEDIÇÃO — ${account.nickname ?? account.sellerId}\nSem pedidos ou etiquetas pendentes no momento.`;
      for (const r of recipients) {
        if (!r.canReceiveReports && !r.canReceiveLabels) continue;
        await enqueueMessage(db, {
          tenantId,
          recipientId: r.id,
          kind: "SUMMARY",
          idempotencyKey: `schedule:${run.id}:${r.id}:${account.id}:summary`,
          payload: { type: "text", text: body },
          scheduleRunId: run.id,
          batchId,
        });
        messages++;
      }
    }

    const status = messages > 0 || firstBatch ? "SUCCEEDED" : "SKIPPED";
    await db.scheduleRun.update({
      where: { id: run.id },
      data: {
        status,
        finishedAt: now(),
        batchId: firstBatch,
        errorMessage: notes.length ? notes.join("; ").slice(0, 500) : status === "SKIPPED" ? "Nada a enviar (resumo vazio ou sem destinatários verificados)" : null,
      },
    });
    return { status, messages };
  } catch (err) {
    await db.scheduleRun.update({
      where: { id: run.id },
      data: { status: "FAILED", finishedAt: now(), errorMessage: `Falha na execução (${(err as Error)?.name ?? "erro"}: ${(err as Error)?.message?.slice(0, 200) ?? ""})` },
    });
    throw err;
  }
}
