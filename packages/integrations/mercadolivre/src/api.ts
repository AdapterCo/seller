import type { NormalizedOrder, NormalizedShipment, OrderPage, SellerProfile } from "@adapter/shared/marketplace";
import type { MlHttpClient } from "./http";
import { mapOrder, mapShipment } from "./mappers";

/**
 * Recursos de leitura (contratos validados em 2026-12-01):
 * - GET /users/me → id, nickname, site_id.
 * - GET /orders/search?seller=…&order.date_last_updated.from/to (ISO; a API considera até a
 *   hora e descarta minutos/segundos), paginação offset/limit, resposta { results, paging }.
 * - GET /orders/{id}.
 * - GET /shipments/{id} com header obrigatório `x-format-new: true` (desde 2025-10-12; o
 *   recurso não retorna mais order_id — vínculo vem de order.shipping.id).
 */
const isoForMl = (d: Date) => d.toISOString().replace("Z", "-00:00");

export class MlApi {
  private readonly http: MlHttpClient;

  constructor(http: MlHttpClient) {
    this.http = http;
  }

  async getSeller(token: string): Promise<SellerProfile> {
    const raw = (await this.http.request("GET", "/users/me", { token })) as Record<string, unknown>;
    if (raw?.id === undefined) throw new Error("Resposta de /users/me sem id");
    return {
      sellerId: String(raw.id),
      nickname: typeof raw.nickname === "string" ? raw.nickname : null,
      siteId: typeof raw.site_id === "string" ? raw.site_id : null,
    };
  }

  async searchOrdersUpdated(
    token: string,
    sellerId: string,
    window: { from: Date; to: Date },
    page: { offset: number; limit: number },
  ): Promise<OrderPage> {
    const raw = (await this.http.request("GET", "/orders/search", {
      token,
      query: {
        seller: sellerId,
        "order.date_last_updated.from": isoForMl(window.from),
        "order.date_last_updated.to": isoForMl(window.to),
        sort: "date_asc",
        offset: page.offset,
        limit: page.limit,
      },
    })) as { results?: unknown[]; paging?: { total?: unknown } };
    const results = Array.isArray(raw?.results) ? raw.results : [];
    return { orders: results.map(mapOrder), total: Number(raw?.paging?.total ?? results.length) };
  }

  async getOrder(token: string, orderId: string): Promise<NormalizedOrder> {
    return mapOrder(await this.http.request("GET", `/orders/${encodeURIComponent(orderId)}`, { token }));
  }

  async getShipment(token: string, shipmentId: string): Promise<NormalizedShipment> {
    return mapShipment(
      await this.http.request("GET", `/shipments/${encodeURIComponent(shipmentId)}`, {
        token,
        headers: { "x-format-new": "true" },
      }),
    );
  }
}
