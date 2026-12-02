import type { NormalizedOrder, NormalizedOrderItem, NormalizedShipment } from "@adapter/shared/marketplace";

/**
 * Normalização das respostas (já parseadas com números preservados como string).
 * Dados pessoais do comprador (nome, documento, endereço, telefone) são descartados aqui
 * e nunca chegam ao banco.
 */
type Raw = Record<string, unknown>;

const str = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

function date(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const DECIMAL_RE = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;

/** Decimal em string com 2 casas, arredondamento half-up sem passar por float. */
export function toMoney(v: unknown): string | null {
  const s = str(v);
  if (s === null) return null;
  if (!DECIMAL_RE.test(s)) throw new Error("Valor monetário inválido na resposta da API");
  if (/[eE]/.test(s)) return Number(s).toFixed(2);
  const negative = s.startsWith("-");
  const [intPart = "0", frac = ""] = s.replace("-", "").split(".");
  let cents = BigInt(intPart) * 100n + BigInt((frac + "00").slice(0, 2));
  if ((frac[2] ?? "0") >= "5") cents += 1n;
  const abs = `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
  return negative && cents !== 0n ? `-${abs}` : abs;
}

export function mapOrder(input: unknown): NormalizedOrder {
  const o = input as Raw;
  const externalId = str(o?.id);
  const created = date(o?.date_created);
  if (!externalId || !created) throw new Error("Pedido sem id ou data de criação");

  const seen = new Map<string, number>();
  const items: NormalizedOrderItem[] = (Array.isArray(o.order_items) ? (o.order_items as Raw[]) : []).map((line) => {
    const item = (line.item ?? {}) as Raw;
    const itemId = str(item.id) ?? "desconhecido";
    const variationId = str(item.variation_id);
    const base = `${itemId}|${variationId ?? "-"}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const attrs = Array.isArray(item.variation_attributes) ? (item.variation_attributes as Raw[]) : [];
    const variationLabel =
      attrs
        .map((a) => [str(a.name), str(a.value_name)].filter(Boolean).join(": "))
        .filter(Boolean)
        .join(", ") || null;
    const quantity = Number(line.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("Quantidade inválida no pedido");
    return {
      lineKey: n === 1 ? base : `${base}#${n}`,
      itemId,
      variationId,
      sku: str(item.seller_sku) ?? str(item.seller_custom_field),
      title: str(item.title) ?? "(sem título)",
      variationLabel,
      quantity,
      unitPrice: toMoney(line.unit_price) ?? "0.00",
    };
  });

  const payments = Array.isArray(o.payments) ? (o.payments as Raw[]) : [];
  const paymentStatus = payments.some((p) => p.status === "approved") ? "approved" : str(payments.at(-1)?.status);
  const shipping = (o.shipping ?? {}) as Raw;

  return {
    externalId,
    packId: str(o.pack_id),
    status: str(o.status) ?? "unknown",
    statusDetail: typeof o.status_detail === "string" ? o.status_detail : null,
    paymentStatus,
    currency: (str(o.currency_id) ?? "BRL").slice(0, 3),
    totalAmount: toMoney(o.total_amount) ?? "0.00",
    paidAmount: toMoney(o.paid_amount),
    tags: Array.isArray(o.tags) ? (o.tags as unknown[]).map(String) : [],
    dateCreated: created,
    dateClosed: date(o.date_closed),
    dateUpdated: date(o.last_updated),
    shipmentExternalId: str(shipping.id),
    items,
  };
}

export function mapShipment(input: unknown): NormalizedShipment {
  const s = input as Raw;
  const externalId = str(s?.id);
  if (!externalId) throw new Error("Envio sem id");
  const logistic = (s.logistic ?? {}) as Raw;
  return {
    externalId,
    status: str(s.status),
    substatus: str(s.substatus),
    logisticType: str(logistic.type) ?? str(s.logistic_type),
    mode: str(logistic.mode) ?? str(s.mode),
    dateCreated: date(s.date_created),
    lastUpdated: date(s.last_updated),
  };
}
