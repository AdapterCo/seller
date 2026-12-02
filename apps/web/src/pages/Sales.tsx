import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert, Button, Card, Empty, Field, Loading, SelectField, formatDateTime } from "../components/ui";
import {
  api,
  formatMoney,
  LABEL_STATE_LABEL,
  ORDER_STATUS_LABEL,
  type MarketplaceAccount,
  type Order,
} from "../services/api";
import { useAuth } from "../services/auth";

/** Data AAAA-MM-DD no fuso da organização. */
function localDay(offsetDays: number, timeZone: string): string {
  const d = new Date(Date.now() + offsetDays * 86400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

interface Filters {
  accountId: string;
  from: string;
  to: string;
  status: string;
  q: string;
}

export function SalesPage() {
  const { me } = useAuth();
  const tz = me?.tenant.timezone ?? "America/Sao_Paulo";
  const [accounts, setAccounts] = useState<MarketplaceAccount[] | null>(null);
  const [draft, setDraft] = useState<Filters>(() => ({ accountId: "", from: localDay(-6, tz), to: localDay(0, tz), status: "", q: "" }));
  const [filters, setFilters] = useState<Filters>(draft);
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api<{ items: MarketplaceAccount[] }>("GET", "/accounts")
      .then((r) => setAccounts(r.items))
      .catch((err: Error) => setError(err.message));
  }, []);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams({ limit: "50" });
        for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
        if (after) qs.set("cursor", after);
        const page = await api<{ items: Order[]; nextCursor: string | null }>("GET", `/orders?${qs}`);
        setOrders((prev) => (after && prev ? [...prev, ...page.items] : page.items));
        setCursor(page.nextCursor);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [filters],
  );

  useEffect(() => {
    void load();
  }, [load]);

  function apply(e: FormEvent) {
    e.preventDefault();
    setFilters(draft);
  }

  const accountName = (id: string) => accounts?.find((a) => a.id === id)?.nickname ?? "";

  return (
    <div className="page page-wide">
      <h1>Vendas</h1>
      {accounts && accounts.length === 0 ? (
        <Alert kind="info">
          Nenhuma conta Mercado Livre conectada. <Link to="/contas">Conectar conta</Link>
        </Alert>
      ) : null}
      <Card>
        <form className="form-grid" onSubmit={apply}>
          <SelectField id="f-account" label="Conta" value={draft.accountId} onChange={(e) => setDraft({ ...draft, accountId: e.target.value })}>
            <option value="">Todas</option>
            {accounts?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.nickname ?? a.sellerId}
              </option>
            ))}
          </SelectField>
          <Field id="f-from" label="De" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          <Field id="f-to" label="Até" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          <SelectField id="f-status" label="Status" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
            <option value="">Todos</option>
            {Object.entries(ORDER_STATUS_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </SelectField>
          <Field id="f-q" label="Pedido, SKU ou produto" value={draft.q} maxLength={80} onChange={(e) => setDraft({ ...draft, q: e.target.value })} />
          <div className="form-actions">
            <Button type="submit" loading={loading && !orders}>
              Filtrar
            </Button>
          </div>
        </form>
        <p className="muted small">Período no fuso da organização ({tz}), pela data de criação do pedido.</p>
      </Card>
      <Card>
        {error ? <Alert>{error}</Alert> : null}
        {!orders && !error ? <Loading /> : null}
        {orders && orders.length === 0 ? <Empty title="Nenhuma venda no período">Ajuste os filtros ou aguarde a próxima sincronização.</Empty> : null}
        {orders && orders.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Pedido</th>
                  <th>Itens</th>
                  <th className="num">Total</th>
                  <th>Status</th>
                  <th>Envio</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td>{formatDateTime(o.dateCreated, tz)}</td>
                    <td>
                      {o.externalId}
                      {o.packId ? <div className="muted small">Pacote {o.packId}</div> : null}
                      {(accounts?.length ?? 0) > 1 ? <div className="muted small">{accountName(o.accountId)}</div> : null}
                    </td>
                    <td>
                      {o.items.map((i, idx) => (
                        <div key={idx} className="small">
                          <strong>{i.quantity}×</strong> {i.sku ? `${i.sku} — ` : ""}
                          {i.title}
                          {i.variationLabel ? <span className="muted"> ({i.variationLabel})</span> : null}
                        </div>
                      ))}
                    </td>
                    <td className="num">{formatMoney(o.totalAmount, o.currency)}</td>
                    <td>{ORDER_STATUS_LABEL[o.status] ?? o.status}</td>
                    <td>
                      {o.shipments.length === 0 ? <span className="muted">—</span> : null}
                      {o.shipments.map((s) => (
                        <div key={s.id} className="small" title={s.labelReason ?? undefined}>
                          {s.labelApplicable ? LABEL_STATE_LABEL[s.labelState] : "Sem etiqueta do vendedor"}
                          <div className="muted">{s.labelReason}</div>
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {cursor ? (
          <div className="form-actions">
            <Button variant="secondary" loading={loading} onClick={() => void load(cursor)}>
              Carregar mais
            </Button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
