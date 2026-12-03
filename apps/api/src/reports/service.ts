import { Prisma, type Db } from "@adapter/db";
import { CSV_BOM, csvDecimal, csvLine, type CsvValue } from "@adapter/shared/csv";
import { daysBetweenInclusive, eachDay, formatLocalDateTime, localDayRangeUtc } from "@adapter/shared/time";

/**
 * Relatório de vendas: TODOS os pedidos válidos do período (inclusive Full), distinto da lista de
 * expedição (que só contém envios do lote). Definições (documentadas em docs/relatorios.md):
 * - Pedido válido: status diferente de `cancelled` e `invalid` (filtro de status substitui esta regra).
 * - Faturamento bruto: soma de `total_amount` dos pedidos válidos, por moeda. NÃO é lucro nem
 *   receita líquida: não desconta tarifas, frete, impostos ou devoluções.
 * - Cancelamentos: pedidos criados no período com status `cancelled`.
 * - Período: dias locais no fuso da organização, intervalo [início, fim) em UTC.
 */
export const EXCLUDED_ORDER_STATUSES = ["cancelled", "invalid"] as const;
export const AWAITING_PAYMENT_STATUSES = ["payment_required", "payment_in_process"] as const;
export const MAX_REPORT_DAYS = 366;
export const MAX_EXPORT_ROWS = 200_000;

export class ReportError extends Error {
  constructor(
    readonly code: "INVALID_PERIOD" | "TOO_LARGE",
    message: string,
  ) {
    super(message);
    this.name = "ReportError";
  }
}

export interface SalesReportQuery {
  tenantId: string;
  timezone: string;
  from: string;
  to: string;
  accountId?: string;
  status?: string;
}

export interface Money {
  currency: string;
  amount: string;
}

export interface ProductLine {
  key: string;
  sku: string | null;
  itemId: string;
  variationId: string | null;
  title: string;
  variationLabel: string | null;
  currency: string;
  units: number;
  orders: number;
  gross: string;
}

export interface LabelCounts {
  available: number;
  waiting: number;
  reserved: number;
  generated: number;
  printConfirmed: number;
  failed: number;
  invalidated: number;
  notApplicable: number;
}

export interface SalesReport {
  period: { from: string; to: string; timezone: string; start: Date; end: Date };
  orders: number;
  awaitingPayment: number;
  fullOrders: number;
  units: number;
  distinctProducts: number;
  gross: Money[];
  cancelled: number;
  labels: LabelCounts;
  byDay: { day: string; orders: number; units: number; gross: Money[] }[];
  byAccount: { accountId: string; name: string; orders: number; units: number; gross: Money[] }[];
  products: ProductLine[];
}

export function resolvePeriod(q: Pick<SalesReportQuery, "from" | "to" | "timezone">) {
  if (q.from > q.to) throw new ReportError("INVALID_PERIOD", "A data inicial deve ser anterior ou igual à final");
  if (daysBetweenInclusive(q.from, q.to) > MAX_REPORT_DAYS) {
    throw new ReportError("INVALID_PERIOD", `Período máximo de ${MAX_REPORT_DAYS} dias`);
  }
  try {
    return localDayRangeUtc(q.from, q.to, q.timezone);
  } catch {
    throw new ReportError("INVALID_PERIOD", "Período inválido");
  }
}

/**
 * Filtro SQL dos pedidos do relatório (alias `o`). Sempre restrito à organização.
 * Datas vão como ISO UTC explícito: o driver envia Date sem fuso (interpretado no fuso da sessão).
 */
function orderWhere(q: SalesReportQuery, range: { start: Date; end: Date }, opts: { status?: "valid" | "cancelled" } = {}): Prisma.Sql {
  const status =
    opts.status === "cancelled"
      ? Prisma.sql`AND o.status = 'cancelled'`
      : q.status
        ? Prisma.sql`AND o.status = ${q.status}`
        : Prisma.sql`AND o.status NOT IN ('cancelled', 'invalid')`;
  return Prisma.sql`o.tenant_id = ${q.tenantId}::uuid
    AND o.date_created >= ${range.start.toISOString()}::timestamptz AND o.date_created < ${range.end.toISOString()}::timestamptz
    ${q.accountId ? Prisma.sql`AND o.account_id = ${q.accountId}::uuid` : Prisma.empty}
    ${status}`;
}

const PRODUCT_KEY = Prisma.sql`CASE WHEN i.sku IS NOT NULL AND i.sku <> ''
  THEN 'sku:' || i.sku || '|' || COALESCE(i.variation_id, '-')
  ELSE 'item:' || i.item_id || '|' || COALESCE(i.variation_id, '-') END`;

/** Soma valores decimais em string sem float (centavos em BigInt). */
export function addDecimal(a: string, b: string): string {
  const cents = (v: string) => {
    const neg = v.startsWith("-");
    const [i, f = ""] = v.replace("-", "").split(".");
    const n = BigInt(i || "0") * 100n + BigInt((f + "00").slice(0, 2));
    return neg ? -n : n;
  };
  const total = cents(a) + cents(b);
  const abs = total < 0n ? -total : total;
  return `${total < 0n ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

function mergeMoney(list: Money[], currency: string, amount: string | null): void {
  if (amount === null) return;
  const found = list.find((m) => m.currency === currency);
  if (found) found.amount = addDecimal(found.amount, amount);
  else list.push({ currency, amount });
  list.sort((a, b) => a.currency.localeCompare(b.currency));
}

export async function salesReport(db: Db, q: SalesReportQuery): Promise<SalesReport> {
  const range = resolvePeriod(q);
  const where = orderWhere(q, range);
  const unitsOf = Prisma.sql`(SELECT COALESCE(SUM(i.quantity), 0) FROM order_items i WHERE i.order_id = o.id)`;

  const [totals, gross, units, products, days, accounts, cancelled, labels] = await Promise.all([
    db.$queryRaw<{ orders: number; awaiting: number; full_orders: number }[]>`
      SELECT COUNT(*)::int AS orders,
        COUNT(*) FILTER (WHERE o.status IN ('payment_required', 'payment_in_process'))::int AS awaiting,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM order_shipments os JOIN shipments s ON s.id = os.shipment_id
          WHERE os.order_id = o.id AND s.logistic_type = 'fulfillment'))::int AS full_orders
      FROM orders o WHERE ${where}`,
    db.$queryRaw<{ currency: string; amount: string }[]>`
      SELECT o.currency, SUM(o.total_amount)::text AS amount FROM orders o WHERE ${where} GROUP BY o.currency`,
    db.$queryRaw<{ units: number }[]>`
      SELECT COALESCE(SUM(i.quantity), 0)::int AS units FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${where}`,
    db.$queryRaw<
      { key: string; sku: string | null; item_id: string; variation_id: string | null; title: string; variation_label: string | null; currency: string; units: number; orders: number; gross: string }[]
    >`
      SELECT ${PRODUCT_KEY} AS key, MAX(i.sku) AS sku, MAX(i.item_id) AS item_id, MAX(i.variation_id) AS variation_id,
        MAX(i.title) AS title, MAX(i.variation_label) AS variation_label, o.currency,
        SUM(i.quantity)::int AS units, COUNT(DISTINCT o.id)::int AS orders, SUM(i.quantity * i.unit_price)::text AS gross
      FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE ${where}
      GROUP BY 1, o.currency`,
    db.$queryRaw<{ day: string; currency: string; orders: number; units: number; gross: string }[]>`
      SELECT to_char(o.date_created AT TIME ZONE ${q.timezone}, 'YYYY-MM-DD') AS day, o.currency,
        COUNT(*)::int AS orders, SUM(${unitsOf})::int AS units, SUM(o.total_amount)::text AS gross
      FROM orders o WHERE ${where} GROUP BY 1, 2`,
    db.$queryRaw<{ account_id: string; name: string; currency: string; orders: number; units: number; gross: string }[]>`
      SELECT o.account_id, COALESCE(a.nickname, a.seller_id) AS name, o.currency,
        COUNT(*)::int AS orders, SUM(${unitsOf})::int AS units, SUM(o.total_amount)::text AS gross
      FROM orders o JOIN marketplace_accounts a ON a.id = o.account_id AND a.tenant_id = o.tenant_id
      WHERE ${where} GROUP BY 1, 2, 3`,
    db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM orders o WHERE ${orderWhere(q, range, { status: "cancelled" })}`,
    db.$queryRaw<{ applicable: boolean; state: string; print: string; n: number }[]>`
      SELECT s.label_applicable AS applicable, s.label_state::text AS state, s.print_status::text AS print, COUNT(*)::int AS n
      FROM shipments s
      WHERE s.tenant_id = ${q.tenantId}::uuid AND s.id IN (
        SELECT os.shipment_id FROM order_shipments os JOIN orders o ON o.id = os.order_id WHERE ${where})
      GROUP BY 1, 2, 3`,
  ]);

  const labelCount = (pred: (r: (typeof labels)[number]) => boolean) => labels.filter(pred).reduce((n, r) => n + r.n, 0);
  const applicable = (state: string) => labelCount((r) => r.applicable && r.state === state);

  const byDayMap = new Map(eachDay(q.from, q.to).map((day) => [day, { day, orders: 0, units: 0, gross: [] as Money[] }]));
  for (const r of days) {
    const d = byDayMap.get(r.day);
    if (!d) continue;
    d.orders += r.orders;
    d.units += r.units;
    mergeMoney(d.gross, r.currency, r.gross);
  }

  const byAccount = new Map<string, SalesReport["byAccount"][number]>();
  for (const r of accounts) {
    const a = byAccount.get(r.account_id) ?? { accountId: r.account_id, name: r.name, orders: 0, units: 0, gross: [] };
    a.orders += r.orders;
    a.units += r.units;
    mergeMoney(a.gross, r.currency, r.gross);
    byAccount.set(r.account_id, a);
  }

  const grossList: Money[] = [];
  for (const g of gross) mergeMoney(grossList, g.currency, g.amount);

  const productLines: ProductLine[] = products.map((p) => ({
    key: p.key,
    sku: p.sku,
    itemId: p.item_id,
    variationId: p.variation_id,
    title: p.title,
    variationLabel: p.variation_label,
    currency: p.currency,
    units: p.units,
    orders: p.orders,
    gross: p.gross,
  }));
  productLines.sort(bySkuThenTitle);

  return {
    period: { from: q.from, to: q.to, timezone: q.timezone, ...range },
    orders: totals[0]?.orders ?? 0,
    awaitingPayment: totals[0]?.awaiting ?? 0,
    fullOrders: totals[0]?.full_orders ?? 0,
    units: units[0]?.units ?? 0,
    distinctProducts: new Set(productLines.map((p) => p.key)).size,
    gross: grossList,
    cancelled: cancelled[0]?.n ?? 0,
    labels: {
      available: applicable("ELIGIBLE"),
      waiting: applicable("WAITING"),
      reserved: applicable("RESERVED"),
      generated: applicable("GENERATED"),
      printConfirmed: labelCount((r) => r.applicable && r.state === "GENERATED" && r.print === "CONFIRMED"),
      failed: applicable("FAILED"),
      invalidated: applicable("INVALIDATED"),
      notApplicable: labelCount((r) => !r.applicable),
    },
    byDay: [...byDayMap.values()],
    byAccount: [...byAccount.values()].sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name)),
    products: productLines,
  };
}

export interface PeriodTotals {
  orders: number;
  units: number;
  gross: Money[];
}

/**
 * Período anterior de mesma duração, cortado no mesmo ponto já decorrido do atual: "hoje até agora"
 * é comparado com "ontem até a mesma hora", nunca com o dia anterior inteiro.
 */
export async function previousTotals(db: Db, q: SalesReportQuery, now = new Date()): Promise<PeriodTotals> {
  const range = resolvePeriod(q);
  const elapsed = Math.max(0, Math.min(range.end.getTime(), now.getTime()) - range.start.getTime());
  const start = new Date(range.start.getTime() - (range.end.getTime() - range.start.getTime()));
  const where = orderWhere(q, { start, end: new Date(start.getTime() + elapsed) });
  const rows = await db.$queryRaw<{ currency: string; orders: number; units: number; gross: string }[]>`
    SELECT o.currency, COUNT(*)::int AS orders, SUM(o.total_amount)::text AS gross,
      SUM((SELECT COALESCE(SUM(i.quantity), 0) FROM order_items i WHERE i.order_id = o.id))::int AS units
    FROM orders o WHERE ${where} GROUP BY o.currency`;
  const out: PeriodTotals = { orders: 0, units: 0, gross: [] };
  for (const r of rows) {
    out.orders += r.orders;
    out.units += r.units;
    mergeMoney(out.gross, r.currency, r.gross);
  }
  return out;
}

/** Vendas por hora local (período de um único dia); vazio para períodos maiores. */
export async function salesByHour(db: Db, q: SalesReportQuery): Promise<{ hour: number; orders: number; gross: Money[] }[]> {
  if (q.from !== q.to) return [];
  const where = orderWhere(q, resolvePeriod(q));
  const rows = await db.$queryRaw<{ hour: number; currency: string; orders: number; gross: string }[]>`
    SELECT EXTRACT(HOUR FROM o.date_created AT TIME ZONE ${q.timezone})::int AS hour, o.currency,
      COUNT(*)::int AS orders, SUM(o.total_amount)::text AS gross
    FROM orders o WHERE ${where} GROUP BY 1, 2`;
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, gross: [] as Money[] }));
  for (const r of rows) {
    const h = hours[r.hour]!;
    h.orders += r.orders;
    mergeMoney(h.gross, r.currency, r.gross);
  }
  return hours;
}

/** Ordenação da especificação: SKU (sem SKU por último), depois nome. */
function bySkuThenTitle(a: ProductLine, b: ProductLine): number {
  if (a.sku && !b.sku) return -1;
  if (!a.sku && b.sku) return 1;
  return (a.sku ?? "").localeCompare(b.sku ?? "", "pt-BR") || a.title.localeCompare(b.title, "pt-BR") || a.currency.localeCompare(b.currency);
}

const itemRef = (itemId: string, variationId: string | null) => (variationId ? `${itemId}/${variationId}` : itemId);

/** CSV agregado por produto (mesma base do relatório). */
export function productsCsv(report: SalesReport): string {
  let out = CSV_BOM + csvLine(["SKU", "Produto", "Variação", "Anúncio", "Moeda", "Unidades", "Pedidos", "Faturamento bruto"]);
  for (const p of report.products) {
    out += csvLine([p.sku, p.title, p.variationLabel, itemRef(p.itemId, p.variationId), p.currency, p.units, p.orders, csvDecimal(p.gross)]);
  }
  for (const g of report.gross) {
    out += csvLine(["TOTAL", `${report.orders} pedidos válidos`, null, null, g.currency, report.units, report.orders, csvDecimal(g.amount)]);
  }
  return out;
}

const LABEL_STATE_PT: Record<string, string> = {
  WAITING: "Aguardando liberação",
  ELIGIBLE: "Disponível",
  RESERVED: "Em lote",
  GENERATED: "Gerada",
  FAILED: "Falhou",
  INVALIDATED: "Invalidada",
};

/**
 * CSV por item de pedido. O total do pedido aparece só na primeira linha de cada pedido (somar a
 * coluna não duplica valores). Não contém dados de compradores (não são armazenados).
 */
export async function ordersCsv(db: Db, q: SalesReportQuery): Promise<{ csv: string; rows: number }> {
  const range = resolvePeriod(q);
  const accounts = await db.marketplaceAccount.findMany({ where: { tenantId: q.tenantId }, select: { id: true, nickname: true, sellerId: true } });
  const names = new Map(accounts.map((a) => [a.id, a.nickname ?? a.sellerId]));
  const where: Prisma.OrderWhereInput = {
    tenantId: q.tenantId,
    dateCreated: { gte: range.start, lt: range.end },
    ...(q.accountId ? { accountId: q.accountId } : {}),
    status: q.status ? q.status : { notIn: [...EXCLUDED_ORDER_STATUSES] },
  };

  const chunks: string[] = [
    CSV_BOM,
    csvLine([
      "Data",
      "Pedido",
      "Pacote",
      "Conta",
      "Status",
      "Pagamento",
      "Moeda",
      "Total do pedido",
      "SKU",
      "Produto",
      "Variação",
      "Anúncio",
      "Quantidade",
      "Preço unitário",
      "Subtotal do item",
      "Envios",
      "Logística",
      "Etiqueta",
    ]),
  ];
  let rows = 0;
  let cursor: string | undefined;
  for (;;) {
    const page = await db.order.findMany({
      where,
      include: { items: { orderBy: { lineKey: "asc" } }, shipments: { include: { shipment: true } } },
      orderBy: [{ dateCreated: "asc" }, { id: "asc" }],
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    for (const o of page) {
      const ships = o.shipments.map((s) => s.shipment);
      const shipCells: CsvValue[] = [
        ships.map((s) => s.externalId).join(" "),
        [...new Set(ships.map((s) => s.logisticType ?? "-"))].join(" "),
        [...new Set(ships.map((s) => (s.labelApplicable ? (LABEL_STATE_PT[s.labelState] ?? s.labelState) : "Não se aplica")))].join(" "),
      ];
      const head: CsvValue[] = [formatLocalDateTime(o.dateCreated, q.timezone), o.externalId, o.packId, names.get(o.accountId) ?? null, o.status, o.paymentStatus, o.currency];
      const lines = o.items.length ? o.items : [null];
      lines.forEach((i, idx) => {
        chunks.push(
          csvLine([
            ...head,
            idx === 0 ? csvDecimal(o.totalAmount.toFixed(2)) : null,
            i?.sku ?? null,
            i?.title ?? null,
            i?.variationLabel ?? null,
            i ? itemRef(i.itemId, i.variationId) : null,
            i?.quantity ?? null,
            i ? csvDecimal(i.unitPrice.toFixed(2)) : null,
            i ? csvDecimal(i.unitPrice.mul(i.quantity).toFixed(2)) : null,
            ...shipCells,
          ]),
        );
        rows++;
      });
      if (rows > MAX_EXPORT_ROWS) throw new ReportError("TOO_LARGE", `Exportação excede ${MAX_EXPORT_ROWS} linhas; reduza o período`);
    }
    cursor = page[page.length - 1]!.id;
    if (page.length < 500) break;
  }
  return { csv: chunks.join(""), rows };
}
