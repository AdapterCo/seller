import { useCallback, useEffect, useState, type FormEvent } from "react";
import { DayBars } from "../components/DayBars";
import { Alert, Button, Card, Empty, Field, Loading, SelectField, formatDateTime } from "../components/ui";
import {
  api,
  fileUrl,
  formatMoney,
  formatMoneyList,
  localDay,
  ORDER_STATUS_LABEL,
  type MarketplaceAccount,
  type SalesReport,
} from "../services/api";
import { useAuth } from "../services/auth";

interface Filters {
  accountId: string;
  from: string;
  to: string;
  status: string;
}

interface ExportItem {
  id: string;
  fileName: string;
  bytes: number;
  createdAt: string;
  expiresAt: string | null;
  available: boolean;
}

const sizeText = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

/**
 * Relatório de vendas: todos os pedidos válidos do período (inclusive Full). Diferente da lista de
 * separação, que só contém os envios de um lote.
 */
export function ReportsPage() {
  const { me } = useAuth();
  const tz = me?.tenant.timezone ?? "America/Sao_Paulo";
  const [accounts, setAccounts] = useState<MarketplaceAccount[] | null>(null);
  const [draft, setDraft] = useState<Filters>(() => ({ accountId: "", from: localDay(-6, tz), to: localDay(0, tz), status: "" }));
  const [filters, setFilters] = useState<Filters>(draft);
  const [report, setReport] = useState<SalesReport | null>(null);
  const [exports, setExports] = useState<ExportItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState<"products" | "orders" | null>(null);
  const [exported, setExported] = useState<{ id: string; fileName: string; rows: number } | null>(null);

  useEffect(() => {
    api<{ items: MarketplaceAccount[] }>("GET", "/accounts")
      .then((r) => setAccounts(r.items))
      .catch(() => setAccounts([]));
  }, []);

  const loadExports = useCallback(() => {
    api<{ items: ExportItem[] }>("GET", "/reports/exports")
      .then((r) => setExports(r.items))
      .catch(() => setExports([]));
  }, []);

  const query = useCallback(() => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
    return qs;
  }, [filters]);

  useEffect(() => {
    setLoading(true);
    setError(null);
    api<SalesReport>("GET", `/reports/sales?${query()}`)
      .then(setReport)
      .catch((err: Error) => {
        setReport(null);
        setError(err.message);
      })
      .finally(() => setLoading(false));
  }, [query]);

  useEffect(loadExports, [loadExports]);

  function apply(e: FormEvent) {
    e.preventDefault();
    setExported(null);
    setFilters(draft);
  }

  async function exportCsv(type: "products" | "orders") {
    setExporting(type);
    setError(null);
    try {
      const body = { type, ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) };
      const res = await api<{ fileId: string; fileName: string; rows: number }>("POST", "/reports/export", { body });
      setExported({ id: res.fileId, fileName: res.fileName, rows: res.rows });
      loadExports();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExporting(null);
    }
  }

  const r = report;
  return (
    <div className="page page-wide">
      <h1>Relatórios</h1>
      <Card>
        <form className="form-grid" onSubmit={apply}>
          <SelectField id="r-account" label="Conta" value={draft.accountId} onChange={(e) => setDraft({ ...draft, accountId: e.target.value })}>
            <option value="">Todas</option>
            {accounts?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.nickname ?? a.sellerId}
              </option>
            ))}
          </SelectField>
          <Field id="r-from" label="De" type="date" required value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          <Field id="r-to" label="Até" type="date" required value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          <SelectField id="r-status" label="Status" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
            <option value="">Pedidos válidos (exceto cancelados e inválidos)</option>
            {Object.entries(ORDER_STATUS_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                Somente: {v}
              </option>
            ))}
          </SelectField>
          <div className="form-actions">
            <Button type="submit" loading={loading}>
              Atualizar
            </Button>
          </div>
        </form>
        <p className="muted small">
          Período pela data de criação do pedido, no fuso da organização ({tz}); máximo de 366 dias. Inclui vendas Full. Faturamento bruto é a soma do valor dos pedidos
          válidos, sem descontar tarifas, frete, impostos ou devoluções — não é lucro.
        </p>
      </Card>

      {error ? <Alert>{error}</Alert> : null}
      {loading && !r ? <Loading /> : null}

      {r ? (
        <>
          <div className="stats" aria-label="Resumo do período">
            {(
              [
                ["Pedidos válidos", r.orders],
                ["Unidades", r.units],
                ["Produtos distintos", r.distinctProducts],
                ["Faturamento bruto", formatMoneyList(r.gross)],
                ["Cancelados", r.cancelled],
                ["Aguardando pagamento", r.awaitingPayment],
                ["Pedidos Full", r.fullOrders],
                ["Etiquetas disponíveis", r.labels.available],
                ["Etiquetas pendentes", r.labels.waiting],
                ["Etiquetas impressas", r.labels.printConfirmed],
              ] as const
            ).map(([label, value]) => (
              <div className="stat" key={label}>
                <span className="stat-value">{value}</span>
                <span className="stat-label">{label}</span>
              </div>
            ))}
          </div>

          <Card title="Exportar CSV">
            <p className="muted small">Arquivo privado (download autenticado), expira pela política de retenção. Abre no Excel (separador “;”). Não contém dados de compradores.</p>
            <div className="form-actions">
              <Button variant="secondary" loading={exporting === "products"} disabled={!!exporting} onClick={() => void exportCsv("products")}>
                CSV por produto
              </Button>
              <Button variant="secondary" loading={exporting === "orders"} disabled={!!exporting} onClick={() => void exportCsv("orders")}>
                CSV por pedido (itens)
              </Button>
            </div>
            {exported ? (
              <Alert kind="success">
                {exported.rows} linha(s) exportada(s). <a href={fileUrl(exported.id)}>Baixar {exported.fileName}</a>
              </Alert>
            ) : null}
            {exports && exports.length > 0 ? (
              <details>
                <summary>Exportações recentes ({exports.length})</summary>
                <ul className="plain-list">
                  {exports.map((x) => (
                    <li key={x.id}>
                      {x.available ? <a href={fileUrl(x.id)}>{x.fileName}</a> : <span className="muted">{x.fileName} (expirado)</span>}{" "}
                      <span className="muted small">
                        {sizeText(x.bytes)} · {formatDateTime(x.createdAt, tz)}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </Card>

          {r.orders === 0 && r.cancelled === 0 ? (
            <Card>
              <Empty title="Nenhuma venda no período">Ajuste o período ou a conta.</Empty>
            </Card>
          ) : (
            <>
              <div className="dash-grid">
                {r.byDay.length > 1 ? (
                  <Card title="Pedidos válidos por dia">
                    <DayBars data={r.byDay} />
                  </Card>
                ) : null}
                <Card title="Por conta">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Conta</th>
                          <th className="num">Pedidos</th>
                          <th className="num">Unidades</th>
                          <th className="num">Faturamento bruto</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.byAccount.map((a) => (
                          <tr key={a.accountId}>
                            <td>{a.name}</td>
                            <td className="num">{a.orders}</td>
                            <td className="num">{a.units}</td>
                            <td className="num">{formatMoneyList(a.gross)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              </div>

              <Card title={`Produtos (${r.distinctProducts})`}>
                {r.productsTruncated ? <Alert kind="info">Exibindo os primeiros 1000 produtos. Use a exportação CSV para a lista completa.</Alert> : null}
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>SKU</th>
                        <th>Produto</th>
                        <th>Anúncio</th>
                        <th className="num">Unidades</th>
                        <th className="num">Pedidos</th>
                        <th className="num">Faturamento bruto</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.products.map((p) => (
                        <tr key={`${p.key}-${p.currency}`}>
                          <td>{p.sku ?? <span className="muted">sem SKU</span>}</td>
                          <td>
                            {p.title}
                            {p.variationLabel ? <span className="muted small"> · {p.variationLabel}</span> : null}
                          </td>
                          <td className="small">{p.variationId ? `${p.itemId}/${p.variationId}` : p.itemId}</td>
                          <td className="num">{p.units}</td>
                          <td className="num">{p.orders}</td>
                          <td className="num">{formatMoney(p.gross, p.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
