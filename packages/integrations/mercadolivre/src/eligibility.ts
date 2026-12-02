import type { NormalizedShipment } from "@adapter/shared/marketplace";

/**
 * Elegibilidade preliminar de etiqueta (refinada na etapa 3 com reserva/geração).
 * Baseada em status/substatus oficiais de /shipments (ready_to_ship + ready_to_print|printed)
 * e no status do pedido (paid). Não presume que todo pedido pago tem etiqueta.
 */
export type EligibilityState = "WAITING" | "ELIGIBLE" | "INVALIDATED";

export interface Eligibility {
  /** false: etiqueta não é impressa pelo vendedor (Full, outros modos, já despachado). */
  applicable: boolean;
  state: EligibilityState;
  reason: string;
}

const PAID = new Set(["paid", "partially_refunded"]);
const CANCELLED = new Set(["cancelled", "invalid"]);
const PRINTABLE_SUBSTATUS = new Set(["ready_to_print", "printed"]);
const DISPATCHED = new Set(["shipped", "delivered", "not_delivered"]);
/** developers.mercadolivre.com.br/pt_br/mercado-envios-2 (Imprimir etiquetas), consultado em 01/12/2026. */
export const SELLER_PRINTABLE_TYPES = new Set(["drop_off", "xd_drop_off", "cross_docking", "self_service"]);

export function evaluateShipment(shipment: NormalizedShipment, orderStatuses: string[]): Eligibility {
  if (shipment.logisticType === "fulfillment") {
    return { applicable: false, state: "WAITING", reason: "Full: etiqueta e envio feitos pelo Mercado Livre" };
  }
  if (shipment.mode && shipment.mode !== "me2") {
    return { applicable: false, state: "WAITING", reason: `Modo de envio ${shipment.mode} sem etiqueta do vendedor` };
  }
  // Tipos logísticos com etiqueta imprimível pelo vendedor segundo a documentação de etiquetas.
  if (shipment.logisticType && !SELLER_PRINTABLE_TYPES.has(shipment.logisticType)) {
    return { applicable: false, state: "WAITING", reason: `Tipo logístico ${shipment.logisticType} sem etiqueta do vendedor` };
  }
  if (shipment.status === "cancelled" || (orderStatuses.length > 0 && orderStatuses.every((s) => CANCELLED.has(s)))) {
    return { applicable: true, state: "INVALIDATED", reason: "Envio ou pedido cancelado" };
  }
  if (shipment.status && DISPATCHED.has(shipment.status)) {
    return { applicable: false, state: "WAITING", reason: "Envio já despachado" };
  }
  if (orderStatuses.length === 0 || !orderStatuses.every((s) => PAID.has(s) || CANCELLED.has(s))) {
    return { applicable: true, state: "WAITING", reason: "Pagamento ainda não confirmado" };
  }
  if (shipment.status === "ready_to_ship" && shipment.substatus && PRINTABLE_SUBSTATUS.has(shipment.substatus)) {
    return { applicable: true, state: "ELIGIBLE", reason: "Etiqueta liberada" };
  }
  if (shipment.status === "ready_to_ship" && shipment.substatus === "invoice_pending") {
    return { applicable: true, state: "WAITING", reason: "Aguardando nota fiscal" };
  }
  return {
    applicable: true,
    state: "WAITING",
    reason: `Aguardando liberação da etiqueta (${shipment.status ?? "?"}/${shipment.substatus ?? "-"})`,
  };
}
