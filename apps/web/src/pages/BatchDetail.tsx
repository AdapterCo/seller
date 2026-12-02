import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Alert, Button, Card, Field, Loading, formatDateTime } from "../components/ui";
import { api, BATCH_STATUS_LABEL, FILE_KIND_LABEL, fileUrl, type BatchDetail } from "../services/api";
import { useAuth } from "../services/auth";
import { batchBadge } from "./Batches";
import type { Recipient } from "./WhatsApp";

const ITEM_STATUS_LABEL = { PENDING: "Pendente", GENERATED: "Gerada", FAILED: "Falhou", INVALIDATED: "Invalidada" } as const;

function formatBytes(n: number): string {
  return n < 1024 * 1024 ? `${Math.ceil(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function BatchDetailPage() {
  const { batchId } = useParams();
  const { can, me } = useAuth();
  const navigate = useNavigate();
  const [batch, setBatch] = useState<BatchDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reprintOpen, setReprintOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [reprintKey, setReprintKey] = useState(() => crypto.randomUUID());
  const [sendOpen, setSendOpen] = useState(false);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [ack, setAck] = useState(false);

  const load = useCallback(async () => {
    try {
      setBatch(await api<BatchDetail>("GET", `/batches/${batchId}`));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [batchId]);

  useEffect(() => {
    void load();
  }, [load]);

  const running = batch?.status === "PENDING" || batch?.status === "PROCESSING";
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => void load(), 3000);
    return () => clearInterval(id);
  }, [running, load]);

  async function action(name: string, fn: () => Promise<unknown>, message: string) {
    setBusy(name);
    setNotice(null);
    setError(null);
    try {
      await fn();
      setNotice(message);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function reprint(e: FormEvent) {
    e.preventDefault();
    setBusy("reprint");
    setError(null);
    try {
      const res = await api<{ batchId: string }>("POST", `/batches/${batchId}/reprint`, {
        body: { reason },
        headers: { "Idempotency-Key": reprintKey },
      });
      setReprintKey(crypto.randomUUID());
      setReprintOpen(false);
      setReason("");
      navigate(`/lotes/${res.batchId}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!batch) return <div className="page">{error ? <Alert>{error}</Alert> : <Loading />}</div>;

  const done = batch.counts.generated + batch.counts.failed + batch.counts.invalidated;
  const files = batch.files.filter((f) => f.available);
  const expired = batch.files.filter((f) => !f.available);

  return (
    <div className="page page-wide">
      <p className="small">
        <Link to="/lotes">← Lotes</Link>
      </p>
      <h1>
        Lote {batch.number ?? batch.id.slice(0, 8)} {batch.kind === "REPRINT" ? <span className="badge">reimpressão</span> : null}
      </h1>
      {notice ? <Alert kind="success">{notice}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}
      {batch.errorSummary ? <Alert>{batch.errorSummary}</Alert> : null}
      {batch.reprintReason ? (
        <Alert kind="info">
          Reimpressão do <Link to={`/lotes/${batch.reprintOfId}`}>lote de origem</Link>. Motivo: {batch.reprintReason}
        </Alert>
      ) : null}

      <Card
        title={`${batch.accountName} · ${batch.shipmentCount} envios`}
        actions={<span className={`badge badge-${batchBadge(batch.status)}`}>{BATCH_STATUS_LABEL[batch.status]}</span>}
      >
        {running ? (
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={batch.shipmentCount} aria-valuenow={done}>
            <div className="progress-bar" style={{ width: `${(done / Math.max(1, batch.shipmentCount)) * 100}%` }} />
            <span className="small muted">
              {done} de {batch.shipmentCount} processados — atualizando automaticamente
            </span>
          </div>
        ) : null}
        <p className="muted small">
          Criado em {formatDateTime(batch.createdAt, me?.tenant.timezone)}
          {batch.createdByName ? ` por ${batch.createdByName}` : ""}
          {batch.finishedAt ? ` · concluído em ${formatDateTime(batch.finishedAt, me?.tenant.timezone)}` : ""}
        </p>
        <div className="form-actions">
          {files.map((f) =>
            f.canDownload ? (
              <a key={f.id} className="btn btn-secondary" href={fileUrl(f.id)}>
                {FILE_KIND_LABEL[f.kind] ?? f.kind}
                {f.volume ? ` vol. ${f.volume}` : ""} · {formatBytes(f.bytes)}
              </a>
            ) : null,
          )}
          {(batch.status === "PARTIAL" || batch.status === "FAILED") && can("shipping:operate") ? (
            <Button variant="secondary" loading={busy === "retry"} onClick={() => void action("retry", () => api("POST", `/batches/${batchId}/retry`), "Reprocessamento dos itens com falha enfileirado.")}>
              Refazer falhas
            </Button>
          ) : null}
          {batch.counts.generated > 0 && can("shipping:operate") ? (
            <Button
              variant="secondary"
              loading={busy === "confirm"}
              onClick={() => {
                if (window.confirm("Confirmar que todas as etiquetas geradas deste lote foram impressas?")) {
                  void action("confirm", () => api("POST", `/batches/${batchId}/confirm-print`, { body: {} }), "Impressão confirmada.");
                }
              }}
            >
              Confirmar impressão
            </Button>
          ) : null}
          {batch.counts.generated > 0 && can("shipping:operate") && !sendOpen ? (
            <Button
              variant="secondary"
              onClick={async () => {
                const r = (await api<{ items: Recipient[] }>("GET", "/recipients")).items.filter((x) => x.status === "VERIFIED");
                setRecipients(r);
                setChosen(r.map((x) => x.id));
                setSendOpen(true);
              }}
            >
              Enviar pelo WhatsApp…
            </Button>
          ) : null}
          {batch.counts.generated > 0 && can("labels:reprint") && !reprintOpen ? (
            <Button variant="ghost" onClick={() => setReprintOpen(true)}>
              Reimprimir…
            </Button>
          ) : null}
        </div>
        {files.some((f) => !f.canDownload) ? <p className="muted small">Seu papel não permite baixar etiquetas (contêm dados de destinatários).</p> : null}
        {expired.length > 0 && files.length === 0 ? <p className="muted small">Arquivos expirados pela política de retenção. Use “Reimprimir” para gerar novamente.</p> : null}
        {sendOpen ? (
          <form
            className="send-box"
            onSubmit={(e) => {
              e.preventDefault();
              void action(
                "send",
                () => api("POST", `/batches/${batchId}/send`, { body: { recipientIds: chosen, acknowledgeReview: ack } }),
                "Mensagens enfileiradas. Acompanhe na tela WhatsApp.",
              ).then(() => setSendOpen(false));
            }}
          >
            {recipients.length === 0 ? <p className="muted small">Nenhum destinatário verificado. Cadastre e verifique na tela WhatsApp.</p> : null}
            {recipients.map((r) => (
              <label key={r.id} className="check">
                <input type="checkbox" checked={chosen.includes(r.id)} onChange={() => setChosen(chosen.includes(r.id) ? chosen.filter((x) => x !== r.id) : [...chosen, r.id])} /> {r.name}{" "}
                <span className="muted small">{r.canReceiveLabels ? "(resumo, separação e etiquetas)" : "(resumo e separação — sem etiquetas)"}</span>
              </label>
            ))}
            {batch.errorSummary ? (
              <label className="check">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> Revisei o aviso deste lote e quero enviar mesmo assim
              </label>
            ) : null}
            <div className="form-actions">
              <Button type="submit" loading={busy === "send"} disabled={chosen.length === 0}>
                Enviar
              </Button>
              <Button type="button" variant="ghost" onClick={() => setSendOpen(false)}>
                Cancelar
              </Button>
            </div>
          </form>
        ) : null}
        {reprintOpen ? (
          <form className="form-grid" onSubmit={reprint}>
            <Field id="reprint-reason" label="Motivo da reimpressão (registrado na auditoria)" value={reason} minLength={5} maxLength={300} required onChange={(e) => setReason(e.target.value)} />
            <div className="form-actions">
              <Button type="submit" loading={busy === "reprint"} disabled={reason.trim().length < 5}>
                Criar lote de reimpressão
              </Button>
              <Button type="button" variant="ghost" onClick={() => setReprintOpen(false)}>
                Cancelar
              </Button>
            </div>
          </form>
        ) : null}
      </Card>

      <Card title="Envios do lote">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th className="num">#</th>
                <th>Envio</th>
                <th>Pedidos</th>
                <th className="num">Unid.</th>
                <th>Etiqueta</th>
                <th>Páginas</th>
                <th>Impressão</th>
              </tr>
            </thead>
            <tbody>
              {batch.items.map((i) => (
                <tr key={i.shipmentId}>
                  <td className="num">{i.position}</td>
                  <td>{i.shipmentExternalId}</td>
                  <td>{i.orderExternalIds.join(", ")}</td>
                  <td className="num">{i.units}</td>
                  <td>
                    {ITEM_STATUS_LABEL[i.status]}
                    {i.errorMessage ? <div className="small error-text">{i.errorMessage}</div> : null}
                  </td>
                  <td>{i.pageStart ? `${i.pageStart}${i.pageCount && i.pageCount > 1 ? `–${i.pageStart + i.pageCount - 1}` : ""}` : "—"}</td>
                  <td>{i.printStatus === "CONFIRMED" ? "Confirmada" : "Não confirmada"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
