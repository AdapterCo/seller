import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Empty, Loading, formatDateTime } from "../components/ui";
import { api, type MarketplaceAccount } from "../services/api";
import { useAuth } from "../services/auth";

const RESULT_MESSAGES: Record<string, { kind: "success" | "error"; text: string }> = {
  conectada: { kind: "success", text: "Conta conectada. A importação dos últimos dias será feita pela sincronização automática (acompanhe a situação abaixo)." },
  reconectada: { kind: "success", text: "Conta reconectada. A sincronização foi retomada." },
  estado_invalido: { kind: "error", text: "Não foi possível validar a solicitação de conexão (expirada ou já usada). Tente novamente." },
  sessao_expirada: { kind: "error", text: "Sua sessão expirou durante a conexão. Entre novamente e repita." },
  autorizacao_negada: { kind: "error", text: "A autorização foi cancelada no Mercado Livre." },
  codigo_invalido: { kind: "error", text: "O Mercado Livre recusou o código de autorização. Tente conectar novamente." },
  falha_mercadolivre: { kind: "error", text: "O Mercado Livre não respondeu como esperado. Tente novamente em instantes." },
  sem_permissao: { kind: "error", text: "Seu papel não permite conectar contas." },
  integracao_nao_configurada: { kind: "error", text: "A integração com o Mercado Livre não está configurada no servidor." },
};

const STATUS_LABEL: Record<MarketplaceAccount["status"], string> = {
  ACTIVE: "Ativa",
  RECONNECT_REQUIRED: "Reconexão necessária",
  DISCONNECTED: "Desconectada",
};

function formatLag(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 120) return `${seconds} s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

export function AccountsPage() {
  const { can, me } = useAuth();
  const [data, setData] = useState<{ items: MarketplaceAccount[]; integrationConfigured: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(() => {
    const result = new URLSearchParams(window.location.search).get("resultado");
    return result ? (RESULT_MESSAGES[result] ?? null) : null;
  });
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api("GET", "/accounts"));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, "", window.location.pathname);
    void load();
  }, [load]);

  // Atualiza enquanto houver sincronização em andamento ou importação inicial pendente.
  const pending = data?.items.some((a) => a.status === "ACTIVE" && (a.sync.running || !a.sync.initialImportDone));
  useEffect(() => {
    if (!pending) return;
    const id = setInterval(() => void load(), 5000);
    return () => clearInterval(id);
  }, [pending, load]);

  async function connect() {
    setBusy("connect");
    try {
      const { authorizationUrl } = await api<{ authorizationUrl: string }>("POST", "/accounts/mercadolivre/connect");
      window.location.assign(authorizationUrl);
    } catch (err) {
      setNotice({ kind: "error", text: (err as Error).message });
      setBusy(null);
    }
  }

  async function act(id: string, fn: () => Promise<unknown>, success: string) {
    setBusy(id);
    setNotice(null);
    try {
      await fn();
      setNotice({ kind: "success", text: success });
      await load();
    } catch (err) {
      setNotice({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const canManage = can("accounts:manage");
  const canSync = can("accounts:sync");

  return (
    <div className="page">
      <h1>Contas Mercado Livre</h1>
      {notice ? <Alert kind={notice.kind}>{notice.text}</Alert> : null}
      {data && !data.integrationConfigured ? (
        <Alert kind="info">
          A integração com o Mercado Livre ainda não está configurada neste servidor (credenciais do aplicativo no DevCenter).
          {canManage ? " Defina ML_CLIENT_ID, ML_CLIENT_SECRET e ML_REDIRECT_URI e reinicie a API e o worker." : " Fale com o administrador."}
        </Alert>
      ) : null}
      <Card
        title="Contas conectadas"
        actions={
          canManage && data?.integrationConfigured ? (
            <Button loading={busy === "connect"} onClick={() => void connect()}>
              Conectar conta
            </Button>
          ) : null
        }
      >
        {error ? <Alert>{error}</Alert> : null}
        {!data && !error ? <Loading /> : null}
        {data && data.items.length === 0 ? (
          <Empty title="Nenhuma conta conectada">
            {canManage ? "Conecte uma conta vendedora para importar vendas e envios." : "Um administrador precisa conectar a conta."}
          </Empty>
        ) : null}
        {data && data.items.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Conta</th>
                  <th>Situação</th>
                  <th>Última sincronização</th>
                  <th>Atraso</th>
                  <th aria-label="Ações" />
                </tr>
              </thead>
              <tbody>
                {data.items.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <strong>{a.nickname ?? "—"}</strong>
                      <div className="muted small">Vendedor {a.sellerId}</div>
                    </td>
                    <td>
                      <span className={`badge badge-${a.status === "ACTIVE" ? "accepted" : a.status === "RECONNECT_REQUIRED" ? "pending" : "revoked"}`}>
                        {STATUS_LABEL[a.status]}
                      </span>
                      {a.sync.running ? <div className="muted small">Sincronizando…</div> : null}
                      {a.status === "ACTIVE" && !a.sync.initialImportDone && !a.sync.running ? (
                        <div className="muted small">Importação inicial pendente</div>
                      ) : null}
                      {a.statusReason && a.status !== "ACTIVE" ? <div className="muted small">{a.statusReason}</div> : null}
                      {a.sync.lastErrorCode && a.status === "ACTIVE" ? (
                        <div className="small error-text">Última tentativa falhou ({a.sync.lastErrorCode})</div>
                      ) : null}
                    </td>
                    <td>{a.sync.lastSuccessAt ? formatDateTime(a.sync.lastSuccessAt, me?.tenant.timezone) : "Nunca"}</td>
                    <td>{formatLag(a.sync.lagSeconds)}</td>
                    <td className="actions">
                      {a.status === "ACTIVE" && canSync ? (
                        <Button
                          variant="secondary"
                          loading={busy === a.id}
                          onClick={() => void act(a.id, () => api("POST", `/accounts/${a.id}/sync`, { body: {} }), "Sincronização enfileirada.")}
                        >
                          Sincronizar
                        </Button>
                      ) : null}
                      {a.status !== "ACTIVE" && canManage && data.integrationConfigured ? (
                        <Button variant="secondary" loading={busy === "connect"} onClick={() => void connect()}>
                          Reconectar
                        </Button>
                      ) : null}
                      {a.status !== "DISCONNECTED" && canManage ? (
                        <Button
                          variant="danger"
                          disabled={busy === a.id}
                          onClick={() => {
                            if (
                              window.confirm(
                                "Desconectar esta conta? Os tokens serão descartados e a sincronização parará. O histórico de vendas importado é mantido.",
                              )
                            ) {
                              void act(a.id, () => api("DELETE", `/accounts/${a.id}`), "Conta desconectada.");
                            }
                          }}
                        >
                          Desconectar
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>
      <p className="muted small">
        A sincronização automática consulta o Mercado Livre periodicamente (padrão: a cada 2 minutos) e reconcilia os últimos 7 dias
        diariamente. Nenhuma senha do Mercado Livre é solicitada: a conexão usa a autorização oficial (OAuth).
      </p>
    </div>
  );
}
