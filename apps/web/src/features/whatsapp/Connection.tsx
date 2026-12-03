import { useEffect, useState } from "react";
import { Alert, Card, ErrorState, Skeleton, StatusBadge } from "../../components/shared";
import { ConfirmDialog } from "../../components/shared/confirm";
import { Button } from "../../components/ui/button";
import { CheckField } from "../../components/ui/form";
import { useGet, useRefresh } from "../../hooks/queries";
import { formatDateTime } from "../../lib/format";
import type { Status } from "../../lib/status";
import { api } from "../../services/api";
import { useAuth } from "../../services/auth";

interface ConnectionState {
  available: boolean;
  status: "DISCONNECTED" | "CONNECTING" | "QR" | "CONNECTED" | "DISCONNECTING";
  phone: string | null;
  qr: string | null;
  lastError: string | null;
  connectedAt: string | null;
}

const PATH = "/whatsapp/connection";
const STATUS: Record<ConnectionState["status"], Status> = {
  DISCONNECTED: { label: "Desconectado", tone: "neutral" },
  CONNECTING: { label: "Conectando", tone: "info" },
  QR: { label: "Aguardando leitura", tone: "warning" },
  CONNECTED: { label: "Conectado", tone: "success" },
  DISCONNECTING: { label: "Desconectando", tone: "info" },
};
const isWaiting = (s?: ConnectionState["status"]) => s === "CONNECTING" || s === "QR" || s === "DISCONNECTING";

/** Conexão do WhatsApp da organização por QR Code (só administrador). */
export function Connection() {
  const { me } = useAuth();
  const refresh = useRefresh();
  const { data, error, refetch } = useGet<ConnectionState>(PATH, {
    refetchInterval: (q) => (isWaiting(q.state.data?.status) ? 3_000 : 20_000),
    // O QR Code dá acesso à conta: não fica guardado depois de sair da tela.
    gcTime: 0,
    staleTime: 0,
  });
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [leaving, setLeaving] = useState(false);

  const status = data?.status;
  useEffect(() => {
    if (status) void refresh("/whatsapp/status");
  }, [status, refresh]);

  async function send(method: "POST" | "DELETE") {
    await api(method, PATH, method === "POST" ? { body: { acknowledgeRisk: true } } : {});
    setAccepted(false);
    await refetch();
  }
  async function run(method: "POST" | "DELETE") {
    setBusy(true);
    setFailure(null);
    try {
      await send(method);
    } catch (err) {
      setFailure(err);
    } finally {
      setBusy(false);
    }
  }

  if (data && !data.available) return null;
  const cancel = (
    <Button variant="secondary" loading={busy} onClick={() => void run("DELETE")}>
      Cancelar
    </Button>
  );

  return (
    <Card title="Conexão por QR Code" actions={status ? <StatusBadge status={STATUS[status]} /> : null}>
      {failure ? <ErrorState error={failure} /> : null}
      {error && !data ? <ErrorState error={error} onRetry={() => void refetch()} /> : null}
      {!data && !error ? <Skeleton className="h-24" /> : null}
      {data?.lastError ? <Alert>{data.lastError}</Alert> : null}

      {status === "DISCONNECTED" ? (
        <>
          <Alert tone="warning">Use um chip só para o sistema. Esta conexão não é oficial e o WhatsApp pode bloquear o número. Não conecte o número principal da loja.</Alert>
          <CheckField label="Vou usar um chip separado e entendo o risco de bloqueio" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
          <Button className="mt-3" loading={busy} disabled={!accepted} onClick={() => void run("POST")}>
            Conectar WhatsApp
          </Button>
        </>
      ) : null}

      {status === "QR" && data?.qr ? (
        <div className="flex flex-wrap items-center gap-6">
          <img src={data.qr} alt="QR Code para conectar o WhatsApp" width="264" height="264" className="rounded-lg bg-white p-2" />
          <div className="max-w-sm">
            <ol className="mb-3 list-decimal space-y-1 pl-5">
              <li>Abra o WhatsApp no celular do chip separado.</li>
              <li>Toque em Dispositivos conectados e em Conectar dispositivo.</li>
              <li>Aponte a câmera para este código.</li>
            </ol>
            <p className="mb-3 text-[13px] text-muted">O código muda sozinho.</p>
            {cancel}
          </div>
        </div>
      ) : null}

      {status === "CONNECTING" || (status === "QR" && !data?.qr) ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p>Conectando ao WhatsApp.</p>
          {cancel}
        </div>
      ) : null}

      {status === "DISCONNECTING" ? <p>Desconectando do WhatsApp.</p> : null}

      {status === "CONNECTED" ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p>
            <strong>{data?.phone ?? "Número conectado"}</strong>
            {data?.connectedAt ? `, conectado em ${formatDateTime(data.connectedAt, me?.tenant.timezone)}` : ""}
          </p>
          <Button variant="danger" onClick={() => setLeaving(true)}>
            Desconectar
          </Button>
        </div>
      ) : null}
      <ConfirmDialog open={leaving} onClose={() => setLeaving(false)} title="Desconectar o WhatsApp" confirm="Desconectar" danger onConfirm={() => send("DELETE")}>
        <p>As mensagens param de sair, inclusive as dos agendamentos. Para voltar, será preciso ler o QR Code de novo.</p>
      </ConfirmDialog>
    </Card>
  );
}
