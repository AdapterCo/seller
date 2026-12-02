import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { DayBars } from "../components/DayBars";
import { Alert, Card, Empty, Figures, Loading, SelectField, ShippingLabel, formatDateTime } from "../components/ui";
import { api, BATCH_STATUS_LABEL, formatMoneyList, localDay, type DashboardSummary, type MarketplaceAccount } from "../services/api";
import { useAuth } from "../services/auth";
import { batchBadge } from "./Batches";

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
      .catch(() => setAccounts(null)); // sem resposta não é o mesmo que nenhuma conta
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

  const empty = accounts?.length === 0;
  const s = data?.sales;
  const reconnect = data?.accounts.filter((a) => a.status === "RECONNECT_REQUIRED") ?? [];
  const syncErrors = data?.accounts.filter((a) => a.status === "ACTIVE" && a.lastErrorMessage) ?? [];

  return (
    <div className="page page-wide">
      <header className="page-head">
        <h1>Dashboard</h1>
        {empty ? null : (
          <div className="page-filters">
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
        )}
      </header>

      {error ? <Alert>{error}</Alert> : null}
      {!data && !error ? <Loading /> : null}
      {empty ? (
        <section className="start" aria-labelledby="start-title">
          <h2 id="start-title">Conecte sua conta do Mercado Livre</h2>
          <p>As vendas e as etiquetas aparecem aqui depois da conexão.</p>
          <ol>
            <li>
              <strong>Conectar a conta</strong>
              Você autoriza o acesso no site do Mercado Livre.
            </li>
            <li>
              <strong>Importar as vendas</strong>
              Pedidos e envios chegam sozinhos.
            </li>
            <li>
              <strong>Gerar o primeiro lote</strong>
              Etiquetas em PDF e lista de separação.
            </li>
          </ol>
          <Link className="btn btn-primary" to="/contas">
            Conectar conta
          </Link>
        </section>
      ) : null}

      {data && s && !empty ? (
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

          <ShippingLabel
            label="Situação atual das etiquetas"
            main={{ name: data.backlog.available === 1 ? "etiqueta pronta para lote" : "etiquetas prontas para lote", value: data.backlog.available }}
            action={
              data.backlog.available > 0 && can("shipping:operate") ? (
                <Link className="btn btn-primary" to="/expedicao">
                  Ir para a Expedição
                </Link>
              ) : null
            }
            cells={[
              { name: "Aguardando liberação", value: data.backlog.waiting },
              { name: "Em lote", value: data.backlog.reserved },
              { name: "Sem impressão confirmada", value: data.backlog.generatedNotPrinted },
              { name: "Com falha", value: data.backlog.failed, alert: data.backlog.failed > 0 },
            ]}
          />

          <Figures
            label="Vendas do período"
            items={[
              ["Faturamento bruto", formatMoneyList(s.gross)],
              ["Pedidos válidos", s.orders],
              ["Unidades", s.units],
              ["Aguardando pagamento", s.awaitingPayment],
              ["Cancelados", s.cancelled],
              ["Pedidos Full", s.fullOrders],
            ]}
          />
          <p className="muted small note">
            Faturamento bruto é a soma dos pedidos válidos, sem descontar tarifas, frete ou impostos. Não é lucro. Vendas pela data de criação do pedido, fuso {tz}. Última
            sincronização: {data.lastSyncAt ? formatDateTime(data.lastSyncAt, tz) : "nenhuma"}. Atualiza a cada minuto.
          </p>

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
                        <strong>{a.name}</strong>, {a.status === "RECONNECT_REQUIRED" ? "reconexão necessária" : `sincronizada ${lagText(a.lagSeconds)}`}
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
                      <div className="row">
                        <Link to={`/lotes/${b.id}`}>Lote {b.number ?? "—"}</Link>
                        <span className={`badge badge-${batchBadge(b.status)}`}>{BATCH_STATUS_LABEL[b.status]}</span>
                      </div>
                      <div className="muted small">
                        {b.shipmentCount} envio(s){b.kind === "REPRINT" ? ", reimpressão" : ""}, {formatDateTime(b.createdAt, tz)}
                      </div>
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
