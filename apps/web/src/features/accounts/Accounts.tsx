import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { Alert, Card, EmptyState, ErrorState, PageHeader, PageSkeleton, StatusBadge } from "../../components/shared";
import { ConfirmDialog } from "../../components/shared/confirm";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { accountName, useAccounts, useRefresh } from "../../hooks/queries";
import { formatDateTime, formatLag } from "../../lib/format";
import { accountStatus } from "../../lib/status";
import { api, type MarketplaceAccount } from "../../services/api";
import { useAuth } from "../../services/auth";

/** Retorno do OAuth (`?resultado=`). */
const RESULT: Record<string, { tone: "success" | "danger"; text: string }> = {
  conectada: { tone: "success", text: "Conta conectada. A importação dos últimos dias começa sozinha; acompanhe abaixo." },
  reconectada: { tone: "success", text: "Conta reconectada. A sincronização foi retomada." },
  estado_invalido: { tone: "danger", text: "O pedido de conexão expirou ou já foi usado. Conecte de novo." },
  sessao_expirada: { tone: "danger", text: "Sua sessão expirou durante a conexão. Entre de novo e repita." },
  autorizacao_negada: { tone: "danger", text: "A autorização foi cancelada no Mercado Livre." },
  codigo_invalido: { tone: "danger", text: "O Mercado Livre recusou o código de autorização. Conecte de novo." },
  falha_mercadolivre: { tone: "danger", text: "O Mercado Livre não respondeu como esperado. Tente em alguns instantes." },
  sem_permissao: { tone: "danger", text: "Seu papel não permite conectar contas." },
  integracao_nao_configurada: { tone: "danger", text: "A integração com o Mercado Livre não está configurada no servidor." },
};

export default function Accounts() {
  const { can, me } = useAuth();
  const manage = can("accounts:manage");
  const refresh = useRefresh();
  const toast = useToast();
  const { data, error, refetch } = useAccounts();
  const [params, setParams] = useSearchParams();
  const [result] = useState(() => RESULT[params.get("resultado") ?? ""] ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [leaving, setLeaving] = useState<MarketplaceAccount | null>(null);

  useEffect(() => {
    if (params.has("resultado")) setParams({}, { replace: true });
  }, [params, setParams]);

  async function run(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    setFailure(null);
    try {
      await fn();
    } catch (err) {
      setFailure(err);
    } finally {
      setBusy(null);
    }
  }
  const connect = () =>
    run("connect", async () => {
      const { authorizationUrl } = await api<{ authorizationUrl: string }>("POST", "/accounts/mercadolivre/connect");
      window.location.assign(authorizationUrl);
    });
  const sync = (a: MarketplaceAccount) =>
    run(a.id, async () => {
      await api("POST", `/accounts/${a.id}/sync`, { body: {} });
      await refresh("/accounts");
      toast("Sincronização na fila.");
    });

  const canConnect = manage && data?.integrationConfigured;
  const tz = me?.tenant.timezone;
  const connectButton = canConnect ? (
    <Button loading={busy === "connect"} onClick={() => void connect()}>
      Conectar conta
    </Button>
  ) : null;

  return (
    <>
      <PageHeader title="Integrações" description="Contas do Mercado Livre. A autorização é feita no site deles: nenhuma senha é pedida aqui.">
        {connectButton}
      </PageHeader>
      {result ? <Alert tone={result.tone}>{result.text}</Alert> : null}
      {failure ? <ErrorState error={failure} /> : null}
      {error && !data ? <ErrorState error={error} onRetry={() => void refetch()} /> : null}
      {data && !data.integrationConfigured ? (
        <Alert tone="warning">
          A integração com o Mercado Livre ainda não está configurada neste servidor. {manage ? "Defina ML_CLIENT_ID, ML_CLIENT_SECRET e ML_REDIRECT_URI e reinicie a API e o worker." : "Fale com o administrador."}
        </Alert>
      ) : null}
      {!data && !error ? <PageSkeleton metrics={false} /> : null}
      {data?.items.length === 0 ? (
        <Card>
          <EmptyState title="Nenhuma conta conectada" action={connectButton}>
            {manage ? "Conecte uma conta vendedora para importar vendas e envios." : "Um administrador precisa conectar a conta."}
          </EmptyState>
        </Card>
      ) : null}
      <div className="grid grid-cols-1 gap-x-5 lg:grid-cols-2">
        {data?.items.map((a) => (
          <Card key={a.id} title={accountName(a)} description={`Mercado Livre, vendedor ${a.sellerId}`} actions={<StatusBadge status={accountStatus(a.status)} />}>
            {a.status === "ACTIVE" && a.sync.lastErrorCode ? <Alert>A última sincronização falhou. {a.sync.lastErrorMessage ?? a.sync.lastErrorCode}</Alert> : null}
            {a.status === "RECONNECT_REQUIRED" ? <Alert tone="warning">{a.statusReason ?? "O Mercado Livre pediu nova autorização."} Reconecte para voltar a receber vendas.</Alert> : null}
            {a.status === "ACTIVE" && !a.sync.initialImportDone ? <Alert tone="info">{a.sync.running ? "Importando os últimos dias." : "A importação inicial ainda não começou."}</Alert> : null}
            <dl className="grid grid-cols-2 gap-4">
              <div>
                <dt className="text-xs text-muted">Última sincronização completa</dt>
                <dd className="font-medium">{a.sync.running ? "Sincronizando agora" : a.sync.lastSuccessAt ? `${formatDateTime(a.sync.lastSuccessAt, tz)} (${formatLag(a.sync.lagSeconds)})` : "Nunca"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Conectada em</dt>
                <dd className="font-medium">{formatDateTime(a.connectedAt, tz)}</dd>
              </div>
            </dl>
            <div className="mt-4 flex flex-wrap gap-2">
              {a.status === "ACTIVE" && can("accounts:sync") ? (
                <Button variant="secondary" loading={busy === a.id} disabled={a.sync.running} onClick={() => void sync(a)}>
                  <RefreshCw className="size-4" aria-hidden />
                  Sincronizar agora
                </Button>
              ) : null}
              {a.status !== "ACTIVE" && canConnect ? (
                <Button loading={busy === "connect"} onClick={() => void connect()}>
                  Reconectar
                </Button>
              ) : null}
              {a.status !== "DISCONNECTED" && manage ? (
                <Button variant="danger" onClick={() => setLeaving(a)}>
                  Desconectar
                </Button>
              ) : null}
            </div>
          </Card>
        ))}
      </div>
      <ConfirmDialog
        open={leaving !== null}
        onClose={() => setLeaving(null)}
        title="Desconectar conta"
        confirm="Desconectar"
        danger
        onConfirm={async () => {
          await api("DELETE", `/accounts/${leaving!.id}`);
          await refresh("/accounts", "/dashboard", "/shipments", "/schedules");
          toast("Conta desconectada.");
        }}
      >
        <p>
          {leaving ? accountName(leaving) : ""} para de sincronizar. Não dará para gerar etiquetas, e os agendamentos deixam de usar esta conta. O histórico importado continua guardado.
        </p>
      </ConfirmDialog>
    </>
  );
}
