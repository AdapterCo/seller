import { DeliveryError, enqueueMessage, NotificationError, queueBatchDelivery, resolveDelivery } from "@adapter/notifications";
import { AppError, can, Errors } from "@adapter/shared";
import { maskPhone, normalizePhone } from "@adapter/whatsapp";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { preHandlerAsyncHookHandler } from "fastify";
import { z } from "zod";
import { auditFromRequest } from "../audit/service";
import { pageArgs, pageQuery, toPage } from "../lib/pagination";
import { authOf } from "../plugins/auth";
import { whatsappAvailability, whatsappConnectionRoutes } from "./connection";

function mapError(err: unknown): never {
  if (err instanceof NotificationError || err instanceof DeliveryError) {
    throw new AppError(err.code === "NOT_FOUND" ? 404 : 409, err.code, err.message, (err as NotificationError).details);
  }
  throw err;
}

/** Prefixo da chave das mensagens de teste (a fila não tem um tipo próprio para elas). */
const TEST_KEY = "test:";

const recipientResponse = z.object({
  id: z.string(),
  name: z.string(),
  phoneE164: z.string(),
  status: z.enum(["PENDING_VERIFICATION", "VERIFIED", "DISABLED"]),
  canReceiveReports: z.boolean(),
  canReceiveLabels: z.boolean(),
  verifiedAt: z.date().nullable(),
  consentNote: z.string().nullable(),
  createdAt: z.date(),
});

const phone = z.string().trim().min(8).max(25).transform((v, ctx) => {
  const n = normalizePhone(v);
  if (!n) ctx.addIssue({ code: "custom", message: "Telefone inválido (use DDD + número ou formato internacional)" });
  return n ?? "";
});

export const whatsappRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  await app.register(whatsappConnectionRoutes);

  /** Operadores escolhem destinatários ao enviar lotes; OWNER administra. */
  const canListRecipients: preHandlerAsyncHookHandler = async (req) => {
    if (!req.auth) throw Errors.unauthorized();
    if (!can(req.auth.role, "recipients:manage") && !can(req.auth.role, "shipping:operate")) throw Errors.forbidden();
  };

  app.get(
    "/whatsapp/status",
    {
      preHandler: app.requirePermission("sales:read"),
      schema: {
        tags: ["whatsapp"],
        response: { 200: z.object({ provider: z.string(), enabled: z.boolean(), detail: z.string(), pending: z.number(), unknown: z.number(), failed: z.number() }) },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const count = (status: "PENDING" | "UNKNOWN" | "FAILED") => db.outboxMessage.count({ where: { tenantId, status } });
      return {
        provider: app.whatsapp.name,
        ...(await whatsappAvailability(db, app.whatsapp, tenantId)),
        pending: await count("PENDING"),
        unknown: await count("UNKNOWN"),
        failed: await count("FAILED"),
      };
    },
  );

  app.get(
    "/recipients",
    { preHandler: canListRecipients, schema: { tags: ["whatsapp"], response: { 200: z.object({ items: z.array(recipientResponse) }) } } },
    async (req) => {
      const { tenantId } = authOf(req);
      const items = await db.recipient.findMany({ where: { tenantId }, orderBy: [{ status: "asc" }, { name: "asc" }] });
      return { items };
    },
  );

  app.post(
    "/recipients",
    {
      preHandler: app.requirePermission("recipients:manage"),
      schema: {
        tags: ["whatsapp"],
        body: z.object({
          name: z.string().trim().min(2).max(120),
          phone,
          canReceiveReports: z.boolean().default(true),
          canReceiveLabels: z.boolean().default(false),
        }),
        response: { 201: recipientResponse },
      },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const exists = await db.recipient.findUnique({ where: { tenantId_phoneE164: { tenantId, phoneE164: req.body.phone } } });
      if (exists) throw Errors.conflict("Número já cadastrado nesta organização");
      const r = await db.recipient.create({
        data: { tenantId, name: req.body.name, phoneE164: req.body.phone, canReceiveReports: req.body.canReceiveReports, canReceiveLabels: req.body.canReceiveLabels },
      });
      await auditFromRequest(db, req, { action: "recipient.create", targetType: "recipient", targetId: r.id, metadata: { phone: maskPhone(r.phoneE164), labels: r.canReceiveLabels } });
      return reply.status(201).send(r);
    },
  );

  const idParams = z.object({ recipientId: z.uuid() });

  app.patch(
    "/recipients/:recipientId",
    {
      preHandler: app.requirePermission("recipients:manage"),
      schema: {
        tags: ["whatsapp"],
        params: idParams,
        body: z.object({
          name: z.string().trim().min(2).max(120).optional(),
          canReceiveReports: z.boolean().optional(),
          canReceiveLabels: z.boolean().optional(),
          status: z.enum(["DISABLED", "PENDING_VERIFICATION"]).optional(),
        }),
        response: { 200: recipientResponse },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const current = await db.recipient.findFirst({ where: { id: req.params.recipientId, tenantId } });
      if (!current) throw Errors.notFound("Destinatário não encontrado");
      const reactivating = req.body.status === "PENDING_VERIFICATION";
      const r = await db.recipient.update({
        where: { id: current.id },
        data: {
          ...req.body,
          // Reativar exige nova verificação/atestação.
          ...(reactivating ? { verifiedAt: null, verifiedById: null } : {}),
        },
      });
      await auditFromRequest(db, req, { action: "recipient.update", targetType: "recipient", targetId: r.id, metadata: { fields: Object.keys(req.body), labels: r.canReceiveLabels, status: r.status } });
      return r;
    },
  );

  app.post(
    "/recipients/:recipientId/verify",
    {
      preHandler: app.requirePermission("recipients:manage"),
      schema: {
        tags: ["whatsapp"],
        params: idParams,
        body: z.object({ consentNote: z.string().trim().min(10).max(500) }),
        response: { 200: recipientResponse },
      },
    },
    async (req) => {
      const auth = authOf(req);
      const current = await db.recipient.findFirst({ where: { id: req.params.recipientId, tenantId: auth.tenantId } });
      if (!current) throw Errors.notFound("Destinatário não encontrado");
      if (current.status === "DISABLED") throw Errors.conflict("Reative o destinatário antes de verificar");
      const r = await db.recipient.update({
        where: { id: current.id },
        data: { status: "VERIFIED", verifiedAt: new Date(), verifiedById: auth.userId, consentNote: req.body.consentNote },
      });
      await auditFromRequest(db, req, { action: "recipient.verify", targetType: "recipient", targetId: r.id, metadata: { phone: maskPhone(r.phoneE164) } });
      return r;
    },
  );

  app.post(
    "/recipients/:recipientId/test",
    {
      preHandler: app.requirePermission("recipients:manage"),
      schema: { tags: ["whatsapp"], params: idParams, response: { 202: z.object({ created: z.boolean() }) } },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const r = await db.recipient.findFirst({ where: { id: req.params.recipientId, tenantId } });
      if (!r) throw Errors.notFound("Destinatário não encontrado");
      if (r.status !== "VERIFIED") throw Errors.conflict("Verifique o destinatário antes de enviar o teste");
      if (!r.canReceiveReports && !r.canReceiveLabels) throw Errors.conflict("Marque Relatórios ou Etiquetas para este destinatário");
      // Sem conexão a mensagem ficaria na fila e sairia mais tarde, sem aviso.
      if (!(await whatsappAvailability(db, app.whatsapp, tenantId)).enabled) throw Errors.conflict("O WhatsApp não está conectado");
      const res = await enqueueMessage(db, {
        tenantId,
        recipientId: r.id,
        kind: "SUMMARY",
        // No máximo um teste por minuto: clique duplo não repete a mensagem.
        idempotencyKey: `${TEST_KEY}${r.id}:${Math.floor(Date.now() / 60_000)}`,
        payload: { type: "text", text: "Mensagem de teste do Adapter Seller. Se você recebeu, o envio está funcionando." },
      });
      if (res.created) await auditFromRequest(db, req, { action: "recipient.test", targetType: "recipient", targetId: r.id, metadata: { phone: maskPhone(r.phoneE164) } });
      return reply.status(202).send({ created: res.created });
    },
  );

  app.post(
    "/batches/:batchId/send",
    {
      preHandler: app.requirePermission("shipping:operate"),
      schema: {
        tags: ["whatsapp"],
        params: z.object({ batchId: z.uuid() }),
        body: z.object({ recipientIds: z.array(z.uuid()).min(1).max(50).optional(), acknowledgeReview: z.boolean().default(false) }).default({ acknowledgeReview: false }),
        response: { 202: z.object({ messages: z.number(), created: z.number(), providerEnabled: z.boolean() }) },
      },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      const res = await queueBatchDelivery(db, { tenantId, batchId: req.params.batchId, recipientIds: req.body.recipientIds, acknowledgeReview: req.body.acknowledgeReview }).catch(mapError);
      await auditFromRequest(db, req, {
        action: "batch.send_whatsapp",
        targetType: "label_batch",
        targetId: req.params.batchId,
        metadata: { messages: res.messages, created: res.created, acknowledgedReview: req.body.acknowledgeReview },
      });
      return reply.status(202).send({ ...res, providerEnabled: (await whatsappAvailability(db, app.whatsapp, tenantId)).enabled });
    },
  );

  const deliveryItem = z.object({
    id: z.string(),
    kind: z.enum(["TEST", "SUMMARY", "LABELS", "PICKING", "REPORT"]),
    status: z.enum(["PENDING", "SENDING", "SENT", "FAILED", "UNKNOWN", "CANCELLED"]),
    recipientName: z.string(),
    recipientPhone: z.string(),
    batchId: z.string().nullable(),
    scheduleRunId: z.string().nullable(),
    attempts: z.number(),
    lastError: z.string().nullable(),
    provider: z.string().nullable(),
    sentAt: z.date().nullable(),
    createdAt: z.date(),
  });

  app.get(
    "/deliveries",
    {
      preHandler: canListRecipients,
      schema: {
        tags: ["whatsapp"],
        querystring: pageQuery.extend({
          status: z.enum(["PENDING", "SENDING", "SENT", "FAILED", "UNKNOWN", "CANCELLED"]).optional(),
          batchId: z.uuid().optional(),
        }),
        response: { 200: z.object({ items: z.array(deliveryItem), nextCursor: z.string().nullable() }) },
      },
    },
    async (req) => {
      const { tenantId } = authOf(req);
      const rows = await db.outboxMessage.findMany({
        where: { tenantId, ...(req.query.status ? { status: req.query.status } : {}), ...(req.query.batchId ? { batchId: req.query.batchId } : {}) },
        include: { recipient: { select: { name: true, phoneE164: true } } },
        orderBy: { id: "desc" },
        ...pageArgs(req.query),
      });
      const page = toPage(rows, req.query.limit);
      return {
        nextCursor: page.nextCursor,
        items: page.items.map((m) => ({
          id: m.id,
          kind: m.idempotencyKey.startsWith(TEST_KEY) ? ("TEST" as const) : m.kind,
          status: m.status,
          recipientName: m.recipient.name,
          recipientPhone: maskPhone(m.recipient.phoneE164),
          batchId: m.batchId,
          scheduleRunId: m.scheduleRunId,
          attempts: m.attempts,
          lastError: m.lastError,
          provider: m.provider,
          sentAt: m.sentAt,
          createdAt: m.createdAt,
        })),
      };
    },
  );

  app.post(
    "/deliveries/:deliveryId/resolve",
    {
      preHandler: app.requirePermission("recipients:manage"),
      schema: {
        tags: ["whatsapp"],
        params: z.object({ deliveryId: z.uuid() }),
        body: z.object({ action: z.enum(["mark_sent", "resend", "cancel"]) }),
        response: { 204: z.null() },
      },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      await resolveDelivery(db, tenantId, req.params.deliveryId, req.body.action).catch(mapError);
      await auditFromRequest(db, req, { action: "delivery.resolve", targetType: "outbox_message", targetId: req.params.deliveryId, metadata: { action: req.body.action } });
      return reply.status(204).send(null);
    },
  );
};
