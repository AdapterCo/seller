import { can, Errors } from "@adapter/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { auditFromRequest } from "../audit/service";
import { authOf } from "../plugins/auth";

/** Nome seguro para Content-Disposition (ASCII + filename* UTF-8). */
function contentDisposition(name: string): string {
  const ascii = name.normalize("NFD").replace(/[^\x20-\x7E]/g, "").replace(/["\\]/g, "_") || "arquivo";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Download autenticado de arquivos privados. Autorização por organização e por tipo:
 * etiquetas (dados pessoais do destinatário) exigem labels:read; VIEWER não baixa etiquetas.
 * Sem link público permanente; Cache-Control no-store; auditoria de cada download.
 */
export const fileRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  app.get(
    "/files/:fileId/download",
    {
      preHandler: app.requireAuth,
      schema: { tags: ["files"], params: z.object({ fileId: z.uuid() }) },
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const auth = authOf(req);
      const file = await db.fileArtifact.findFirst({ where: { id: req.params.fileId, tenantId: auth.tenantId } });
      if (!file) throw Errors.notFound("Arquivo não encontrado");
      const needed = file.kind === "LABELS_PDF" ? "labels:read" : "sales:read";
      if (!can(auth.role, needed)) throw Errors.forbidden("Seu papel não permite baixar este arquivo");
      if (file.deletedAt || (file.expiresAt && file.expiresAt <= new Date())) {
        throw Errors.gone("Arquivo expirado pela política de retenção. Gere novamente ou reimprima.");
      }
      const size = await app.storage.size(file.storageKey);
      if (size === null || size !== file.bytes) {
        req.log.error({ fileId: file.id }, "arquivo ausente ou divergente no storage");
        throw Errors.gone("Arquivo indisponível no armazenamento");
      }
      await auditFromRequest(db, req, { action: "file.download", targetType: "file", targetId: file.id, metadata: { kind: file.kind, batchId: file.batchId } });
      return reply
        .header("Content-Type", file.mimeType)
        .header("Content-Length", String(file.bytes))
        .header("Content-Disposition", contentDisposition(file.fileName))
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .send(app.storage.stream(file.storageKey));
    },
  );
};
