import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Card, Empty, Field, Loading, formatDateTime } from "../components/ui";
import { WhatsAppConnection } from "../components/WhatsAppConnection";
import { api } from "../services/api";
import { useAuth } from "../services/auth";

export interface Recipient {
  id: string;
  name: string;
  phoneE164: string;
  status: "PENDING_VERIFICATION" | "VERIFIED" | "DISABLED";
  canReceiveReports: boolean;
  canReceiveLabels: boolean;
  verifiedAt: string | null;
  consentNote: string | null;
}

interface Delivery {
  id: string;
  kind: string;
  status: "PENDING" | "SENDING" | "SENT" | "FAILED" | "UNKNOWN" | "CANCELLED";
  recipientName: string;
  recipientPhone: string;
  batchId: string | null;
  attempts: number;
  lastError: string | null;
  provider: string | null;
  sentAt: string | null;
  createdAt: string;
}

interface Status {
  provider: string;
  enabled: boolean;
  detail: string;
  pending: number;
  unknown: number;
  failed: number;
}

const DELIVERY_LABEL: Record<Delivery["status"], string> = {
  PENDING: "Na fila",
  SENDING: "Enviando",
  SENT: "Aceita pelo provedor",
  FAILED: "Falhou",
  UNKNOWN: "Resultado incerto",
  CANCELLED: "Cancelada",
};
const KIND_LABEL: Record<string, string> = { SUMMARY: "Resumo", LABELS: "Etiquetas", PICKING: "Separação", REPORT: "Relatório" };
const PROVIDER_LABEL: Record<string, string> = { disabled: "Envio desligado", mock: "Simulador", adapter_connect: "Adapter Connect", baileys: "QR Code" };
const RECIPIENT_STATUS: Record<Recipient["status"], string> = { PENDING_VERIFICATION: "Aguardando verificação", VERIFIED: "Verificado", DISABLED: "Desativado" };

export function WhatsAppPage() {
  const { can, me } = useAuth();
  const manage = can("recipients:manage");
  const [status, setStatus] = useState<Status | null>(null);
  const [recipients, setRecipients] = useState<Recipient[] | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", phone: "", labels: false });
  const [verifying, setVerifying] = useState<{ id: string; note: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, r, d] = await Promise.all([
        api<Status>("GET", "/whatsapp/status"),
        api<{ items: Recipient[] }>("GET", "/recipients"),
        api<{ items: Delivery[] }>("GET", "/deliveries?limit=50"),
      ]);
      setStatus(s);
      setRecipients(r.items);
      setDeliveries(d.items);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(key: string, fn: () => Promise<unknown>, message: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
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

  async function add(e: FormEvent) {
    e.preventDefault();
    await act("add", () => api("POST", "/recipients", { body: { name: form.name, phone: form.phone, canReceiveLabels: form.labels } }), "Destinatário cadastrado. Verifique-o para liberar envios.");
    setForm({ name: "", phone: "", labels: false });
  }

  return (
    <div className="page page-wide">
      <h1>WhatsApp</h1>
      {error ? <Alert>{error}</Alert> : null}
      {notice ? <Alert kind="success">{notice}</Alert> : null}
      {status ? (
        <Alert kind={status.enabled ? "info" : "error"}>
          <strong>{PROVIDER_LABEL[status.provider] ?? status.provider}.</strong> {status.detail}
          {status.pending || status.unknown || status.failed ? (
            <div className="small">
              {status.pending} na fila, {status.unknown} com resultado incerto, {status.failed} com falha
            </div>
          ) : null}
        </Alert>
      ) : null}

      {manage ? <WhatsAppConnection timeZone={me?.tenant.timezone} onChange={load} /> : null}

      <Card title="Destinatários">
        <p className="muted small">
          Apenas números cadastrados e verificados recebem mensagens. Etiquetas contêm dados pessoais de compradores: habilite somente para quem
          precisa. Documentos enviados pelo WhatsApp não podem ser apagados remotamente dos aparelhos. O lojista é responsável pela
          autorização dos destinatários.
        </p>
        {manage ? (
          <form className="form-grid" onSubmit={add}>
            <Field id="r-name" label="Nome" value={form.name} required minLength={2} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <Field id="r-phone" label="WhatsApp (DDD + número)" value={form.phone} required onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <label className="check">
              <input type="checkbox" checked={form.labels} onChange={(e) => setForm({ ...form, labels: e.target.checked })} /> Pode receber etiquetas
            </label>
            <div className="form-actions">
              <Button type="submit" loading={busy === "add"} disabled={form.name.trim().length < 2 || !form.phone}>
                Cadastrar
              </Button>
            </div>
          </form>
        ) : null}
        {!recipients && !error ? <Loading /> : null}
        {recipients && recipients.length === 0 ? <Empty title="Nenhum destinatário cadastrado" /> : null}
        {recipients && recipients.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nome</th>
                  <th>Número</th>
                  <th>Situação</th>
                  <th>Relatórios</th>
                  <th>Etiquetas</th>
                  <th aria-label="Ações" />
                </tr>
              </thead>
              <tbody>
                {recipients.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td>
                    <td>{r.phoneE164}</td>
                    <td>
                      {RECIPIENT_STATUS[r.status]}
                      {r.consentNote ? <div className="muted small">{r.consentNote}</div> : null}
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Relatórios para ${r.name}`}
                        checked={r.canReceiveReports}
                        disabled={!manage || busy !== null}
                        onChange={(e) => void act(r.id, () => api("PATCH", `/recipients/${r.id}`, { body: { canReceiveReports: e.target.checked } }), "Permissão atualizada.")}
                      />
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Etiquetas para ${r.name}`}
                        checked={r.canReceiveLabels}
                        disabled={!manage || busy !== null}
                        onChange={(e) => void act(r.id, () => api("PATCH", `/recipients/${r.id}`, { body: { canReceiveLabels: e.target.checked } }), "Permissão atualizada.")}
                      />
                    </td>
                    <td className="actions">
                      {manage && r.status === "PENDING_VERIFICATION" ? (
                        <Button variant="secondary" onClick={() => setVerifying({ id: r.id, note: "" })}>
                          Verificar
                        </Button>
                      ) : null}
                      {manage && r.status !== "DISABLED" ? (
                        <Button variant="danger" loading={busy === r.id} onClick={() => void act(r.id, () => api("PATCH", `/recipients/${r.id}`, { body: { status: "DISABLED" } }), "Destinatário desativado.")}>
                          Desativar
                        </Button>
                      ) : null}
                      {manage && r.status === "DISABLED" ? (
                        <Button variant="ghost" onClick={() => void act(r.id, () => api("PATCH", `/recipients/${r.id}`, { body: { status: "PENDING_VERIFICATION" } }), "Reativado: verifique novamente.")}>
                          Reativar
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {verifying ? (
          <form
            className="form-grid"
            onSubmit={(e) => {
              e.preventDefault();
              void act("verify", () => api("POST", `/recipients/${verifying.id}/verify`, { body: { consentNote: verifying.note } }), "Destinatário verificado.").then(() => setVerifying(null));
            }}
          >
            <Field
              id="v-note"
              label="Atestação: como o número foi confirmado e a autorização obtida"
              hint="Ex.: confirmado por ligação com o titular em 01/12; autorizou receber etiquetas."
              value={verifying.note}
              minLength={10}
              required
              onChange={(e) => setVerifying({ ...verifying, note: e.target.value })}
            />
            <div className="form-actions">
              <Button type="submit" loading={busy === "verify"} disabled={verifying.note.trim().length < 10}>
                Confirmar verificação
              </Button>
              <Button type="button" variant="ghost" onClick={() => setVerifying(null)}>
                Cancelar
              </Button>
            </div>
          </form>
        ) : null}
      </Card>

      <Card title="Histórico de envios">
        <p className="muted small">“Aceita pelo provedor” não garante entrega nem leitura.</p>
        {deliveries && deliveries.length === 0 ? <Empty title="Nenhuma mensagem enviada" /> : null}
        {deliveries && deliveries.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Destinatário</th>
                  <th>Conteúdo</th>
                  <th>Situação</th>
                  <th className="num">Tent.</th>
                  <th aria-label="Ações" />
                </tr>
              </thead>
              <tbody>
                {deliveries.map((d) => (
                  <tr key={d.id}>
                    <td>{formatDateTime(d.sentAt ?? d.createdAt, me?.tenant.timezone)}</td>
                    <td>
                      {d.recipientName}
                      <div className="muted small">{d.recipientPhone}</div>
                    </td>
                    <td>{KIND_LABEL[d.kind] ?? d.kind}</td>
                    <td>
                      {DELIVERY_LABEL[d.status]}
                      {d.lastError && d.status !== "SENT" ? <div className="small error-text">{d.lastError}</div> : null}
                    </td>
                    <td className="num">{d.attempts}</td>
                    <td className="actions">
                      {manage && (d.status === "UNKNOWN" || d.status === "FAILED") ? (
                        <>
                          {d.status === "UNKNOWN" ? (
                            <Button variant="ghost" onClick={() => void act(d.id, () => api("POST", `/deliveries/${d.id}/resolve`, { body: { action: "mark_sent" } }), "Marcada como recebida.")}>
                              Chegou
                            </Button>
                          ) : null}
                          <Button
                            variant="secondary"
                            onClick={() => {
                              if (d.status !== "UNKNOWN" || window.confirm("Reenviar? Confirme antes no WhatsApp que a mensagem não chegou, para evitar duplicidade.")) {
                                void act(d.id, () => api("POST", `/deliveries/${d.id}/resolve`, { body: { action: "resend" } }), "Mensagem recolocada na fila.");
                              }
                            }}
                          >
                            Reenviar
                          </Button>
                        </>
                      ) : null}
                    </td>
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
