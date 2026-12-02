import type { Db } from "@adapter/db";
import { AppError } from "@adapter/shared";
import { decryptSecret } from "@adapter/shared/crypto";
import { maskPhone, type WhatsAppProvider } from "@adapter/whatsapp";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import QRCode from "qrcode";
import { z } from "zod";
import { auditFromRequest } from "../audit/service";
import { authOf } from "../plugins/auth";

/** CONNECTED só vale com o worker ativo: ele renova o lease a cada poucos segundos. */
const isLive = (s: { status: string; wanted: boolean; lockedUntil: Date | null }) => s.status === "CONNECTED" && s.wanted && !!s.lockedUntil && s.lockedUntil > new Date();

/** No Baileys a conexão é de cada organização; nos outros provedores é da instalação. */
export async function whatsappAvailability(db: Db, provider: WhatsAppProvider, tenantId: string): Promise<{ enabled: boolean; detail: string }> {
  if (provider.name === "baileys") {
    const s = await db.whatsAppSession.findUnique({ where: { tenantId }, select: { status: true, wanted: true, lockedUntil: true } });
    const enabled = !!s && isLive(s);
    return { enabled, detail: enabled ? "WhatsApp conectado." : "WhatsApp não conectado. As mensagens ficam na fila." };
  }
  const health = await provider.healthCheck().catch(() => ({ ok: false, detail: "Falha ao consultar o provedor" }));
  return { enabled: provider.enabled, detail: provider.disabledReason ?? health.detail };
}

function shownStatus(s: { status: "DISCONNECTED" | "CONNECTING" | "QR" | "CONNECTED"; wanted: boolean; lockedUntil: Date | null }) {
  if (!s.wanted) return s.status === "DISCONNECTED" ? ("DISCONNECTED" as const) : ("DISCONNECTING" as const);
  if (s.status === "QR" || isLive(s)) return s.status;
  return "CONNECTING" as const;
}

const connectionResponse = z.object({
  available: z.boolean(),
  status: z.enum(["DISCONNECTED", "CONNECTING", "QR", "CONNECTED", "DISCONNECTING"]),
  phone: z.string().nullable(),
  qr: z.string().nullable(),
  lastError: z.string().nullable(),
  connectedAt: z.date().nullable(),
});

/** Conexão por QR Code. A API grava o pedido; quem conecta é o worker. */
export const whatsappConnectionRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app;
  const preHandler = app.requirePermission("recipients:manage");
  const path = "/whatsapp/connection";
  const available = () => app.whatsapp.name === "baileys";

  app.get(path, { preHandler, schema: { tags: ["whatsapp"], response: { 200: connectionResponse } } }, async (req, reply) => {
    const { tenantId } = authOf(req);
    void reply.header("cache-control", "no-store");
    const s = await db.whatsAppSession.findUnique({ where: { tenantId } });
    let qr: string | null = null;
    if (s?.wanted && s.status === "QR" && s.qrEnc && s.qrExpiresAt && s.qrExpiresAt > new Date()) {
      qr = await QRCode.toDataURL(decryptSecret(config.keyRing, s.qrEnc, `wa-qr:${tenantId}`), { margin: 2, width: 528 });
    }
    return {
      available: available(),
      status: s ? shownStatus(s) : ("DISCONNECTED" as const),
      phone: s?.phone ? maskPhone(s.phone) : null,
      qr,
      lastError: s?.lastError ?? null,
      connectedAt: s?.connectedAt ?? null,
    };
  });

  app.post(
    path,
    {
      preHandler,
      schema: { tags: ["whatsapp"], body: z.object({ acknowledgeRisk: z.literal(true) }), response: { 202: z.object({ ok: z.literal(true) }) } },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const { tenantId } = authOf(req);
      if (!available()) throw new AppError(409, "WHATSAPP_PROVIDER", "A conexão por QR Code não está ativada neste servidor.");
      const s = await db.whatsAppSession.findUnique({ where: { tenantId } });
      // Enquanto o worker encerra a anterior, um novo pedido manteria a conexão antiga.
      if (s && !s.wanted && s.status !== "DISCONNECTED") throw new AppError(409, "WHATSAPP_DISCONNECTING", "Aguarde o fim da desconexão e tente de novo.");
      if (!s?.wanted) {
        await db.whatsAppSession.upsert({
          where: { tenantId },
          create: { tenantId, wanted: true, status: "CONNECTING" },
          update: { wanted: true, status: "CONNECTING", lastError: null, phone: null, connectedAt: null },
        });
        await auditFromRequest(db, req, { action: "whatsapp.connect", targetType: "whatsapp_session", targetId: tenantId, metadata: { acknowledgedRisk: true } });
      }
      return reply.status(202).send({ ok: true as const });
    },
  );

  app.delete(path, { preHandler, schema: { tags: ["whatsapp"], response: { 202: z.object({ ok: z.literal(true) }) } } }, async (req, reply) => {
    const { tenantId } = authOf(req);
    const { count } = await db.whatsAppSession.updateMany({ where: { tenantId, wanted: true }, data: { wanted: false, qrEnc: null, qrExpiresAt: null } });
    if (count) await auditFromRequest(db, req, { action: "whatsapp.disconnect", targetType: "whatsapp_session", targetId: tenantId });
    return reply.status(202).send({ ok: true as const });
  });
};
