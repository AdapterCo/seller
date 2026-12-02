/** Erro de aplicação com código estável, convertido em resposta estruturada pela API. */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const Errors = {
  badRequest: (message = "Requisição inválida", details?: unknown) =>
    new AppError(400, "BAD_REQUEST", message, details),
  unauthorized: (message = "Autenticação necessária") => new AppError(401, "UNAUTHORIZED", message),
  forbidden: (message = "Acesso negado") => new AppError(403, "FORBIDDEN", message),
  notFound: (message = "Recurso não encontrado") => new AppError(404, "NOT_FOUND", message),
  conflict: (message = "Conflito", details?: unknown) => new AppError(409, "CONFLICT", message, details),
  gone: (message = "Recurso expirado") => new AppError(410, "GONE", message),
  tooMany: (message = "Muitas requisições") => new AppError(429, "RATE_LIMITED", message),
  unavailable: (message = "Serviço indisponível") => new AppError(503, "UNAVAILABLE", message),
} as const;

export interface ErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}
