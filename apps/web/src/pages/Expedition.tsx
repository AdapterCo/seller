import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert, Button, Card, Empty, Loading, SelectField } from "../components/ui";
import { api, type MarketplaceAccount, type ShipmentRow } from "../services/api";
import { useAuth } from "../services/auth";

interface Summary {
  eligible: number;
  waiting: number;
  reserved: number;
  generated: number;
  failed: number;
  invalidated: number;
  notApplicable: number;
  printConfirmed: number;
}

async function fetchAll(qs: URLSearchParams): Promise<ShipmentRow[]> {
  const out: ShipmentRow[] = [];
  let cursor: string | null = null;
  do {
    const q = new URLSearchParams(qs);
    q.set("limit", "100");
    if (cursor) q.set("cursor", cursor);
    const page: { items: ShipmentRow[]; nextCursor: string | null } = await api("GET", `/shipments?${q}`);
    out.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor && out.length < 2000);
  return out;
}

export function ExpeditionPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [accounts, setAccounts] = useState<MarketplaceAccount[] | null>(null);
  const [accountId, setAccountId] = useState("");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [eligible, setEligible] = useState<ShipmentRow[] | null>(null);
  const [waiting, setWaiting] = useState<ShipmentRow[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Mesma chave enquanto a solicitação não concluir: clique duplo não cria dois lotes.
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());

  useEffect(() => {
    api<{ items: MarketplaceAccount[] }>("GET", "/accounts")
      .then((r) => {
        const active = r.items.filter((a) => a.status === "ACTIVE");
        setAccounts(active);
        if (active[0]) setAccountId(active[0].id);
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  const load = useCallback(async () => {
    if (!accountId) return;
    setError(null);
    try {
      const base = new URLSearchParams({ accountId, applicable: "true" });
      const [s, e, w] = await Promise.all([
        api<Summary>("GET", `/shipments/summary?accountId=${accountId}`),
        fetchAll(new URLSearchParams({ ...Object.fromEntries(base), labelState: "ELIGIBLE" })),
        fetchAll(new URLSearchParams({ ...Object.fromEntries(base), labelState: "WAITING" })),
      ]);
      setSummary(s);
      setEligible(e);
      setWaiting(w);
      setSelected(new Set());
    } catch (err) {
      setError((err as Error).message);
    }
  }, [accountId]);

  useEffect(() => {
    void load();
  }, [load]);

  const allSelected = eligible !== null && eligible.length > 0 && selected.size === eligible.length;
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function generate(onlySelected: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ batchId: string }>("POST", "/batches", {
        body: { accountId, ...(onlySelected ? { shipmentIds: [...selected] } : {}) },
        headers: { "Idempotency-Key": idemKey },
      });
      setIdemKey(crypto.randomUUID());
      navigate(`/lotes/${res.batchId}`);
    } catch (err) {
      setError((err as Error).message);
      setIdemKey(crypto.randomUUID());
      await load();
    } finally {
      setBusy(false);
    }
  }

  const cards = useMemo(
    () =>
      summary
        ? [
            ["Etiquetas disponíveis", summary.eligible],
            ["Aguardando liberação", summary.waiting],
            ["Em lote (gerando)", summary.reserved],
            ["Geradas", summary.generated],
            ["Impressão confirmada", summary.printConfirmed],
            ["Com falha", summary.failed],
          ]
        : [],
    [summary],
  );

  const canOperate = can("shipping:operate");

  return (
    <div className="page page-wide">
      <h1>Expedição</h1>
      {accounts && accounts.length === 0 ? (
        <Alert kind="info">
          Nenhuma conta ativa. <Link to="/contas">Conectar conta</Link>
        </Alert>
      ) : null}
      {accounts && accounts.length > 1 ? (
        <Card>
          <SelectField id="exp-account" label="Conta" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.nickname ?? a.sellerId}
              </option>
            ))}
          </SelectField>
        </Card>
      ) : null}
      {error ? <Alert>{error}</Alert> : null}
      {summary ? (
        <div className="stats">
          {cards.map(([label, value]) => (
            <div key={label} className="stat">
              <span className="stat-value">{value}</span>
              <span className="stat-label">{label}</span>
            </div>
          ))}
        </div>
      ) : null}

      <Card
        title="Envios com etiqueta disponível"
        actions={
          canOperate && eligible && eligible.length > 0 ? (
            <div className="form-actions">
              <Button variant="secondary" loading={busy} disabled={selected.size === 0} onClick={() => void generate(true)}>
                Gerar lote ({selected.size} selecionados)
              </Button>
              <Button loading={busy} onClick={() => void generate(false)}>
                Gerar lote com todos ({eligible.length})
              </Button>
            </div>
          ) : null
        }
      >
        {accountId && !eligible && !error ? <Loading /> : null}
        {eligible && eligible.length === 0 ? (
          <Empty title="Nenhuma etiqueta disponível">Envios aparecem aqui quando o Mercado Livre libera a etiqueta e o pagamento está confirmado.</Empty>
        ) : null}
        {eligible && eligible.length > 0 ? (
          <>
            <p className="muted small">
              {eligible.length} envio(s) únicos. Pedidos do mesmo pacote compartilham uma única etiqueta. Gerar o PDF não significa
              impresso nem despachado: confirme a impressão no lote.
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>
                      {canOperate ? (
                        <input
                          type="checkbox"
                          aria-label="Selecionar todos"
                          checked={allSelected}
                          onChange={() => setSelected(allSelected ? new Set() : new Set(eligible.map((s) => s.id)))}
                        />
                      ) : null}
                    </th>
                    <th>Envio</th>
                    <th>Pedidos</th>
                    <th>Situação no Mercado Livre</th>
                  </tr>
                </thead>
                <tbody>
                  {eligible.map((s) => (
                    <tr key={s.id}>
                      <td>
                        {canOperate ? (
                          <input type="checkbox" aria-label={`Selecionar envio ${s.externalId}`} checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
                        ) : null}
                      </td>
                      <td>{s.externalId}</td>
                      <td>{s.orderExternalIds.join(", ")}</td>
                      <td>
                        {s.status}/{s.substatus ?? "-"} · {s.logisticType}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </Card>

      <Card title="Aguardando liberação">
        {waiting && waiting.length === 0 ? <Empty title="Nenhuma pendência" /> : null}
        {waiting && waiting.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Envio</th>
                  <th>Pedidos</th>
                  <th>Motivo</th>
                </tr>
              </thead>
              <tbody>
                {waiting.map((s) => (
                  <tr key={s.id}>
                    <td>{s.externalId}</td>
                    <td>{s.orderExternalIds.join(", ")}</td>
                    <td>{s.labelReason ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
