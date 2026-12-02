import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { DayBars } from "../components/DayBars";
import { Alert, Card, Empty, Loading, SelectField, formatDateTime } from "../components/ui";
import { api, BATCH_STATUS_LABEL, formatMoneyList, localDay, type DashboardSummary, type MarketplaceAccount } from "../services/api";
import { useAuth } from "../services/auth";

const PERIODS = [
  { value: "0", label: "Hoje" },
  { value: "6", label: "Últimos 7 dias" },
  { value: "29", label: "Últimos 30 dias" },
] as const;

function lagText(seconds: number | null): string {
  if (seconds === null) return "nunca sincronizada";
  if (seconds < 90) return "agora há pouco";
  if (seconds < 3600) return `há ${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `há ${Math.round(seconds / 3600)} h`;
  return `há ${Math.round(seconds / 86400)} dias`;
}

/** Painel com métricas reais do período e pendências atuais. Atualiza a cada minuto. */
export function DashboardPage() {
  const { me, can } = useAuth();
  const tz = me?.tenant.timezone ?? "America/Sao_Paulo";
  const [accountId, setAccountId] = useState("");
  const [period, setPeriod] = useState<string>("0");
  const [accounts, setAccounts] = useState<MarketplaceAccount[] | null>(null);
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ items: MarketplaceAccount[] }>("GET", "/accounts")
      .then((r) => setAccounts(r.items))
      .catch(() => setAccounts([]));
  }, []);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ from: localDay(-Number(period), tz), to: localDay(0, tz) });
      if (accountId) qs.set("accountId", accountId);
      setData(await api<DashboardSummary>("GET", `/dashboard/summary?${qs}`));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [accountId, period, tz]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);

  const s = data?.sales;
  const reconnect = data?.accounts.filter((a) => a.status === "RECONNECT_REQUIRED") ?? [];
  const syncErrors = data?.accounts.filter((a) => a.status === "ACTIVE" && a.lastErrorMessage) ?? [];

  return (
    <div className="page page-wide">
      <h1>Dashboard</h1>
      <Card>
        <div className="form-grid">
          <SelectField id="d-account" label="Conta" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Todas</option>
            {accounts?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.nickname ?? a.sellerId}
              </option>
            ))}
          </SelectField>
          <SelectField id="d-period" label="Período" value={period} onChange={(e) => setPeriod(e.target.value)}>
            {PERIODS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </SelectField>
        </div>
        <p className="muted small">
          Última sincronização: {data?.lastSyncAt ? formatDateTime(data.lastSyncAt, tz) : "nenhuma"} · Vendas pela data de criação do pedido, fuso {tz}. Atualiza a cada minuto.
        </p>
      </Card>

      {error ? <Alert>{error}</Alert> : null}
      {!data && !error ? <Loading /> : null}
      {accounts && accounts.length === 0 ? (
        <Alert kind="info">
          Nenhuma conta Mercado Livre conectada. <Link to="/contas">Conectar conta</Link>
        </Alert>
      ) : null}

      {data && s ? (
        <>
          {reconnect.length > 0 ? (
            <Alert>
              {reconnect.map((a) => a.name).join(", ")}: autorização expirada ou revogada. <Link to="/contas">Reconectar</Link>
            </Alert>
          ) : null}
          {syncErrors.length > 0 ? (
            <Alert kind="info">
              Falha na última sincronização de {syncErrors.map((a) => a.name).join(", ")}. <Link to="/contas">Ver detalhes</Link>
            </Alert>
          ) : null}
          {data.batches.attention > 0 ? (
            <Alert kind="info">
              {data.batches.attention} lote(s) nos últimos 7 dias com falhas ou venda cancelada após a geração. <Link to="/lotes">Revisar lotes</Link>
            </Alert>
          ) : null}
          {data.deliveries.unknown + data.deliveries.failed > 0 && can("shipping:operate") ? (
            <Alert kind="info">
              WhatsApp: {data.deliveries.unknown} envio(s) com resultado incerto e {data.deliveries.failed} com falha. <Link to="/whatsapp">Ver histórico</Link>
            </Alert>
          ) : null}

          <div className="stats" aria-label="Vendas do período">
            {(
              [
                ["Pedidos válidos", s.orders],
                ["Unidades", s.units],
                ["Faturamento bruto", formatMoneyList(s.gross)],
                ["Cancelados", s.cancelled],
                ["Aguardando pagamento", s.awaitingPayment],
                ["Pedidos Full", s.fullOrders],
              ] as const
            ).map(([label, value]) => (
              <div className="stat" key={label}>
                <span className="stat-value">{value}</span>
                <span className="stat-label">{label}</span>
              </div>
            ))}
          </div>
          <p className="muted small">Faturamento bruto = soma do valor dos pedidos válidos, sem descontar tarifas, frete ou impostos. Não é lucro.</p>

          <h2>Etiquetas agora</h2>
          <div className="stats" aria-label="Situação atual das etiquetas">
            {(
              [
                ["Disponíveis para lote", data.backlog.available],
                ["Aguardando liberação", data.backlog.waiting],
                ["Em lote", data.backlog.reserved],
                ["Geradas sem impressão confirmada", data.backlog.generatedNotPrinted],
                ["Com falha", data.backlog.failed],
              ] as const
            ).map(([label, value]) => (
              <div className="stat" key={label}>
                <span className="stat-value">{value}</span>
                <span className="stat-label">{label}</span>
              </div>
            ))}
          </div>
          {data.backlog.available > 0 && can("shipping:operate") ? (
            <p>
              <Link to="/expedicao">Gerar lote com {data.backlog.available} etiqueta(s) disponível(is) →</Link>
            </p>
          ) : null}

          <div className="dash-grid">
            {s.byDay.length > 1 ? (
              <Card title="Pedidos válidos por dia">
                <DayBars data={s.byDay} />
              </Card>
            ) : null}
            <Card title="Mais vendidos no período" actions={<Link to="/relatorios">Relatório completo</Link>}>
              {s.topProducts.length === 0 ? (
                <Empty title="Nenhuma venda no período" />
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Produto</th>
                        <th>SKU</th>
                        <th className="num">Unidades</th>
                        <th className="num">Pedidos</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.topProducts.map((p, i) => (
                        <tr key={`${p.sku ?? ""}-${p.title}-${i}`}>
                          <td>
                            {p.title}
                            {p.variationLabel ? <span className="muted small"> · {p.variationLabel}</span> : null}
                          </td>
                          <td>{p.sku ?? "—"}</td>
                          <td className="num">{p.units}</td>
                          <td className="num">{p.orders}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
            <Card title="Contas e sincronização">
              {data.accounts.length === 0 ? (
                <Empty title="Nenhuma conta ativa" />
              ) : (
                <ul className="plain-list">
                  {data.accounts.map((a) => {
                    const cls = a.status !== "ACTIVE" ? "is-error" : a.lastErrorMessage || (a.lagSeconds ?? Infinity) > 900 ? "is-warn" : "";
                    return (
                      <li key={a.id}>
                        <span className={`status-dot ${cls}`} aria-hidden="true" />
                        <strong>{a.name}</strong> — {a.status === "RECONNECT_REQUIRED" ? "reconexão necessária" : `sincronizada ${lagText(a.lagSeconds)}`}
                        {a.lastErrorMessage ? <div className="muted small">Último erro: {a.lastErrorMessage}</div> : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
            <Card title="Lotes recentes" actions={<Link to="/lotes">Todos os lotes</Link>}>
              {data.batches.recent.length === 0 ? (
                <Empty title="Nenhum lote gerado" />
              ) : (
                <ul className="plain-list">
                  {data.batches.recent.map((b) => (
                    <li key={b.id}>
                      <Link to={`/lotes/${b.id}`}>Lote {b.number ?? "—"}</Link> · {BATCH_STATUS_LABEL[b.status]} · {b.shipmentCount} envio(s)
                      {b.kind === "REPRINT" ? " · reimpressão" : ""} <span className="muted small">{formatDateTime(b.createdAt, tz)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
