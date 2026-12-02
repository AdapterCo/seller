import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert, Button, Card, Empty, Loading, formatDateTime } from "../components/ui";
import { api, BATCH_STATUS_LABEL, type BatchSummary } from "../services/api";
import { useAuth } from "../services/auth";

export const batchBadge = (status: BatchSummary["status"]) =>
  status === "READY" ? "accepted" : status === "PARTIAL" || status === "PENDING" || status === "PROCESSING" ? "pending" : status === "FAILED" ? "failed" : "revoked";

export function BatchesPage() {
  const { me } = useAuth();
  const [items, setItems] = useState<BatchSummary[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (after?: string) => {
    try {
      const qs = new URLSearchParams({ limit: "30", ...(after ? { cursor: after } : {}) });
      const page = await api<{ items: BatchSummary[]; nextCursor: string | null }>("GET", `/batches?${qs}`);
      setItems((prev) => (after && prev ? [...prev, ...page.items] : page.items));
      setCursor(page.nextCursor);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="page page-wide">
      <h1>Lotes de etiquetas</h1>
      <Card>
        {error ? <Alert>{error}</Alert> : null}
        {!items && !error ? <Loading /> : null}
        {items && items.length === 0 ? (
          <Empty title="Nenhum lote gerado">
            Gere lotes na <Link to="/expedicao">Expedição</Link>.
          </Empty>
        ) : null}
        {items && items.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Lote</th>
                  <th>Conta</th>
                  <th>Situação</th>
                  <th className="num">Envios</th>
                  <th className="num">Geradas</th>
                  <th className="num">Falhas</th>
                  <th>Criado</th>
                </tr>
              </thead>
              <tbody>
                {items.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <Link to={`/lotes/${b.id}`}>Lote {b.number ?? b.id.slice(0, 8)}</Link>
                      {b.kind === "REPRINT" ? <span className="badge">reimpressão</span> : null}
                    </td>
                    <td>{b.accountName}</td>
                    <td>
                      <span className={`badge badge-${batchBadge(b.status)}`}>{BATCH_STATUS_LABEL[b.status]}</span>
                      {b.errorSummary ? <div className="small error-text">{b.errorSummary}</div> : null}
                    </td>
                    <td className="num">{b.shipmentCount}</td>
                    <td className="num">{b.counts.generated}</td>
                    <td className="num">{b.counts.failed + b.counts.invalidated}</td>
                    <td>
                      {formatDateTime(b.createdAt, me?.tenant.timezone)}
                      {b.createdByName ? <div className="muted small">{b.createdByName}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {cursor ? (
          <div className="form-actions">
            <Button variant="secondary" onClick={() => void load(cursor)}>
              Carregar mais
            </Button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
