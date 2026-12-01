import { Prisma } from "@adapter/db";
import { AppError, type ErrorBody } from "@adapter/shared";
import type { FastifyError, FastifyInstance } from "fastify";
import { hasZodFastifySchemaValidationErrors, isResponseSerializationError } from "fastify-type-provider-zod";

/** Respostas de erro estruturadas: { error: { code, message, details?, requestId } }. */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | AppError | Error, req, reply) => {
    const requestId = req.id;
    const send = (status: number, code: string, message: string, details?: unknown) => {
      const body: ErrorBody = { error: { code, message, requestId, ...(details !== undefined ? { details } : {}) } };
      return reply.status(status).send(body);
    };

    if (err instanceof AppError) {
      if (err.statusCode >= 500) req.log.error({ err }, "erro de aplicação");
      return send(err.statusCode, err.code, err.message, err.details);
    }

    if (hasZodFastifySchemaValidationErrors(err)) {
      const details = err.validation.map((v) => ({
        path: v.instancePath || "",
        message: v.message,
      }));
      return send(400, "VALIDATION_ERROR", "Dados inválidos", details);
    }

    if (isResponseSerializationError(err)) {
      req.log.error({ err: { message: err.message, method: err.method, url: err.url } }, "resposta fora do contrato");
      return send(500, "INTERNAL_ERROR", "Erro interno");
    }

    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === "P2002") return send(409, "CONFLICT", "Registro já existe");
      if (err.code === "P2025") return send(404, "NOT_FOUND", "Recurso não encontrado");
    }

    const status = (err as FastifyError).statusCode;
    if (status && status >= 400 && status < 500) {
      const code = status === 429 ? "RATE_LIMITED" : status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST";
      return send(status, code, status === 429 ? "Muitas requisições" : err.message);
    }

    req.log.error({ err }, "erro não tratado");
    return send(500, "INTERNAL_ERROR", "Erro interno");
  });

  app.setNotFoundHandler((req, reply) => {
    const body: ErrorBody = { error: { code: "NOT_FOUND", message: "Rota não encontrada", requestId: req.id } };
    return reply.status(404).send(body);
  });
}
