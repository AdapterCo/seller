import { createManualRun, NotificationError, occurrencesBetween, TIME_RE } from "@adapter/notifications";
import { AppError, Errors } from "@adapter/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { auditFromRequest } from "../audit/service";
import { authOf } from "../plugins/auth";

const scheduleFields = z.object({
  name: z.string().trim().min(2).max(120),
  accountId: z.uuid().nullable(),
  times: z
    .array(z.string().regex(TIME_RE, "Horário no formato HH:MM"))
    .min(1)
    .max(12)
    .transform((t) => [...new Set(t)].sort()),
  weekdays: z
    .array(z.number().int().min(1).max(7))
    .min(1)
    .max(7)
    .transform((w) => [...new Set(w)].sort()),
  generateLabels: z.boolean(),
  sendDocuments: z.boolean(),
  sendWhenEmpty: z.boolean(),
  enabled: z.boolean(),
  recipientIds: z.array(z.uuid()).max(50),
});

/** Na criação, o que não for enviado fica desligado. Na alteração, o que não for enviado não muda. */
const scheduleBody = scheduleFields.extend({
  accountId: scheduleFields.shape.accountId.default(null),
  generateLabels: z.boolean().default(false),
  sendDocuments: z.boolean().default(false),
  sendWhenEmpty: z.boolean().default(false),
  enabled: z.boolean().default(false),
  recipientIds: scheduleFields.shape.recipientIds.default([]),
});

const scheduleResponse = z.object({
  id: z.string(),
  name: z.string(),
  accountId: z.string().nullable(),
  times: z.array(z.string()),
  weekdays: z.array(z.number()),
  generateLabels: z.boolean(),
  sendDocuments: z.boolean(),
  sendWhenEmpty: z.boolean(),
  enabled: z.boolean(),
  activeSince: z.date().nullable(),
  recipientIds: z.array(z.string()),
  /** Próxima ocorrência; nula se desativado. */
  nextRunAt: z.date().nullable(),
  lastRun: z.object({ status: z.string(), occurrenceAt: z.date(), errorMessage: z.string().nullable() }).nullable(),
});

const runResponse = z.object({
  id: z.string(),
  occurrenceAt: z.date(),
  status: z.enum(["PENDING", "RUNNING", "SUCCEEDED", "FAILED", "MISSED", "SKIPPED"]),
  manual: z.boolean(),
  batchId: z.string().nullable(),
  errorMessage: z.string().nullable(),
  startedAt: z.date().nullable(),
  finishedAt: z.date().nullable(),
  messages: z.number(),
});

/**
 * Agendamentos nascem desativados (horários de exemplo nunca são ativados sozinhos).
 * Ativar registra `activeSince`: ocorrências anteriores não são consideradas perdidas.
 */
export const scheduleRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  async function validateRefs(tenantId: string, accountId: string | null | undefined, recipientIds: string[] | undefined) {
    if (accountId && !(await db.marketplaceAccount.findFirst({ where: { id: accountId, tenantId }, select: { id: true } }))) {
      throw Errors.notFound("Conta não encontrada");
    }
    if (recipientIds?.length) {
      const found = await db.recipient.count({ where: { tenantId, id: { in: recipientIds } } });
      if (found !== new Set(recipientIds).size) throw new AppError(409, "NOT_ELIGIBLE", "Destinatários inexistentes nesta organização");
    }
  }

  async function present(tenantId: string, id: string) {
    const s = await db.schedule.findFirstOrThrow({
      where: { id, tenantId },
      include: { tenant: { select: { timezone: true } }, recipients: true, runs: { orderBy: { occurrenceAt: "desc" }, take: 1 } },
    });
    const last = s.runs[0];
    const now = new Date();
    const next = s.enabled ? occurrencesBetween(s, s.tenant.timezone, now, new Date(now.getTime() + 8 * 86_400_000))[0] : undefined;
    return {
      id: s.id,
      name: s.name,
      accountId: s.accountId,
      times: s.times,
      weekdays: s.weekdays,
      generateLabels: s.generateLabels,
      sendDocuments: s.sendDocuments,
      sendWhenEmpty: s.sendWhenEmpty,
      enabled: s.enabled,
      activeSince: s.activeSince,
      recipientIds: s.recipients.map((r) => r.recipientId),
      nextRunAt: next ?? null,
      lastRun: last ? { status: last.status, occurrenceAt: last.occurrenceAt, errorMessage: last.errorMessage } : null,
    };
  }

  app.get(
    "/schedules",
    { preHandler: app.requirePermission("sales:read"), schema: { tags: ["schedules"], response: { 200: z.object({ items: z.array(scheduleResponse) }) } } },
    async (req) => {
      const { tenantId } = authOf(req);
      const ids = await db.schedule.findMany({ where: { tenantId }, select: { id: true }, orderBy: { createdAt: "asc" } });
      return { items: await Promise.all(ids.map((s) => present(tenantId, s.id))) };
    },
  );

  app.post(
    "/schedules",
    { preHandler: app.requirePermission("schedules:manage"), schema: { tags: ["schedules"], body: scheduleBody, response: { 201: scheduleResponse } } },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const b = req.body;
      await validateRefs(tenantId, b.accountId, b.recipientIds);
      const s = await db.schedule.create({
        data: {
          tenantId,
          name: b.name,
          accountId: b.accountId,
          times: b.times,
          weekdays: b.weekdays,
          generateLabels: b.generateLabels,
          sendDocuments: b.sendDocuments,
          sendWhenEmpty: b.sendWhenEmpty,
          enabled: b.enabled,
          activeSince: b.enabled ? new Date() : null,
          recipients: { create: [...new Set(b.recipientIds)].map((recipientId) => ({ recipientId })) },
        },
      });
      await auditFromRequest(db, req, { action: "schedule.create", targetType: "schedule", targetId: s.id, metadata: { enabled: s.enabled } });
      return reply.status(201).send(await present(tenantId, s.id));
    },
  );

  const idParams = z.object({ scheduleId: z.uuid() });

  app.patch(
    "/schedules/:scheduleId",
    {
      preHandler: app.requirePermission("schedules:manage"),
      schema: { tags: ["schedules"], params: idParams, body: scheduleFields.partial(), response: { 200: scheduleResponse } },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const current = await db.schedule.findFirst({ where: { id: req.params.scheduleId, tenantId } });
      if (!current) throw Errors.notFound("Agendamento não encontrado");
      const { recipientIds, ...b } = req.body;
      await validateRefs(tenantId, b.accountId, recipientIds);
      await db.$transaction(async (tx) => {
        await tx.schedule.update({
          where: { id: current.id },
          data: {
            ...b,
            ...(b.enabled === true && !current.enabled ? { activeSince: new Date() } : {}),
            ...(b.enabled === false ? { activeSince: null } : {}),
          },
        });
        if (recipientIds) {
          await tx.scheduleRecipient.deleteMany({ where: { scheduleId: current.id, tenantId } });
          await tx.scheduleRecipient.createMany({ data: [...new Set(recipientIds)].map((recipientId) => ({ tenantId, scheduleId: current.id, recipientId })) });
        }
      });
      await auditFromRequest(db, req, { action: "schedule.update", targetType: "schedule", targetId: current.id, metadata: { fields: Object.keys(req.body) } });
      return present(tenantId, current.id);
    },
  );

  app.delete(
    "/schedules/:scheduleId",
    { preHandler: app.requirePermission("schedules:manage"), schema: { tags: ["schedules"], params: idParams, response: { 204: z.null() } } },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const s = await db.schedule.findFirst({ where: { id: req.params.scheduleId, tenantId }, include: { _count: { select: { runs: true } } } });
      if (!s) throw Errors.notFound("Agendamento não encontrado");
      // Histórico de execuções é preservado: com execuções, apenas desativar.
      if (s._count.runs > 0) throw Errors.conflict("Agendamento com histórico de execuções: desative em vez de excluir");
      await db.schedule.delete({ where: { id: s.id } });
      await auditFromRequest(db, req, { action: "schedule.delete", targetType: "schedule", targetId: s.id });
      return reply.status(204).send(null);
    },
  );

  app.post(
    "/schedules/:scheduleId/run",
    {
      preHandler: app.requirePermission("shipping:operate"),
      schema: { tags: ["schedules"], params: idParams, response: { 202: z.object({ runId: z.string() }) } },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const runId = await createManualRun(db, tenantId, req.params.scheduleId).catch((err: unknown) => {
        if (err instanceof NotificationError && err.code === "NOT_FOUND") throw Errors.notFound(err.message);
        throw err;
      });
      await auditFromRequest(db, req, { action: "schedule.run_manual", targetType: "schedule", targetId: req.params.scheduleId, metadata: { runId } });
      // O worker processa execuções pendentes a cada minuto.
      return reply.status(202).send({ runId });
    },
  );

  app.get(
    "/schedules/:scheduleId/runs",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: { tags: ["schedules"], params: idParams, response: { 200: z.object({ items: z.array(runResponse) }) } },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      if (!(await db.schedule.findFirst({ where: { id: req.params.scheduleId, tenantId }, select: { id: true } }))) throw Errors.notFound("Agendamento não encontrado");
      const runs = await db.scheduleRun.findMany({
        where: { scheduleId: req.params.scheduleId, tenantId },
        include: { _count: { select: { outbox: true } } },
        orderBy: { occurrenceAt: "desc" },
        take: 50,
      });
      return {
        items: runs.map((r) => ({
          id: r.id,
          occurrenceAt: r.occurrenceAt,
          status: r.status,
          manual: r.manual,
          batchId: r.batchId,
          errorMessage: r.errorMessage,
          startedAt: r.startedAt,
          finishedAt: r.finishedAt,
          messages: r._count.outbox,
        })),
      };
    },
  );
};
