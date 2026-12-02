/**
 * Contrato neutro de marketplace. O MVP implementa apenas Mercado Livre
 * (packages/integrations/mercadolivre); novos provedores implementam esta interface.
 * IDs externos e valores monetários trafegam como string (sem perda de precisão).
 */
export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  scope: string | null;
  /** ID do vendedor dono do token. */
  userId: string;
}

export interface SellerProfile {
  sellerId: string;
  nickname: string | null;
  siteId: string | null;
}

export interface NormalizedOrderItem {
  /** Chave estável por pedido: item + variação (+ sufixo se repetido). */
  lineKey: string;
  itemId: string;
  variationId: string | null;
  sku: string | null;
  title: string;
  variationLabel: string | null;
  quantity: number;
  /** Decimal em string. */
  unitPrice: string;
}

export interface NormalizedOrder {
  externalId: string;
  packId: string | null;
  status: string;
  statusDetail: string | null;
  paymentStatus: string | null;
  currency: string;
  totalAmount: string;
  paidAmount: string | null;
  tags: string[];
  dateCreated: Date;
  dateClosed: Date | null;
  dateUpdated: Date | null;
  shipmentExternalId: string | null;
  items: NormalizedOrderItem[];
}

export interface NormalizedShipment {
  externalId: string;
  status: string | null;
  substatus: string | null;
  logisticType: string | null;
  mode: string | null;
  dateCreated: Date | null;
  lastUpdated: Date | null;
}

export interface OrderPage {
  orders: NormalizedOrder[];
  total: number;
}

export interface MarketplaceProvider {
  readonly provider: "MERCADOLIVRE";
  buildAuthorizationUrl(params: { state: string; codeChallenge?: string }): string;
  exchangeCode(code: string, codeVerifier?: string): Promise<TokenSet>;
  refresh(refreshToken: string): Promise<TokenSet>;
  getSeller(accessToken: string): Promise<SellerProfile>;
  searchOrdersUpdated(
    accessToken: string,
    sellerId: string,
    window: { from: Date; to: Date },
    page: { offset: number; limit: number },
  ): Promise<OrderPage>;
  getOrder(accessToken: string, orderId: string): Promise<NormalizedOrder>;
  getShipment(accessToken: string, shipmentId: string): Promise<NormalizedShipment>;
}
