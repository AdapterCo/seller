import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";
import { Alert, Card, EmptyState, ErrorState, PageHeader, PageSkeleton, StatusBadge } from "../../components/shared";
import { ConfirmDialog } from "../../components/shared/confirm";
import { DataTable, FilterBar, Pagination, type Column } from "../../components/tables";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { CheckField, Field, SelectField } from "../../components/ui/form";
import { useToast } from "../../components/ui/toast";
import { useGet, usePaged, useRefresh } from "../../hooks/queries";
import { formatDateTime, plural } from "../../lib/format";
import { deliveryStatus, recipientStatus } from "../../lib/status";
import { api, type Delivery, type Recipient, type WhatsAppStatus } from "../../services/api";
import { useAuth } from "../../services/auth";
import { Connection } from "./Connection";

const PROVIDER_LABEL: Record<string, string> = { disabled: "Envio desligado", mock: "Simulador de testes", adapter_connect: "Adapter Connect", baileys: "WhatsApp por QR Code" };

export default function WhatsApp() {
  const { can } = useAuth();
  const status = useGet<WhatsAppStatus>("/whatsapp/status", { refetchInterval: 30_000 });
  const s = status.data;
  return (
    <>
      <PageHeader title="WhatsApp" description="Quem recebe os avisos e documentos, e o que já foi enviado." />
      {status.error && !s ? <ErrorState error={status.error} onRetry={() => void status.refetch()} /> : null}
      {s ? (
        <Alert tone={s.provider === "mock" ? "warning" : s.enabled ? "success" : "warning"}>
          <strong>{PROVIDER_LABEL[s.provider] ?? s.provider}.</strong> {s.detail}
          {s.pending || s.unknown || s.failed ? (
            <span className="block text-[13px]">
              {s.pending} na fila, {s.unknown} com resultado incerto, {s.failed} com falha
            </span>
          ) : null}
        </Alert>
      ) : null}
      {can("recipients:manage") ? <Connection /> : null}
      <Recipients connected={!!s?.enabled} />
      <Deliveries />
    </>
  );
}

// ───── Destinatários ─────

function Recipients({ connected }: { connected: boolean }) {
  const { can } = useAuth();
  const manage = can("recipients:manage");
  const refresh = useRefresh();
  const toast = useToast();
  const { data, error, refetch } = useGet<{ items: Recipient[] }>("/recipients");
  const [adding, setAdding] = useState(false);
  const [verifying, setVerifying] = useState<Recipient | null>(null);
  const [disabling, setDisabling] = useState<Recipient | null>(null);
  const [testing, setTesting] = useState<Recipient | null>(null);
  const [allowing, setAllowing] = useState<Recipient | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);

  async function patch(r: Recipient, body: object, message: string) {
    await api("PATCH", `/recipients/${r.id}`, { body });
    await refresh("/recipients");
    toast(message);
  }
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setFailure(null);
    try {
      await fn();
    } catch (err) {
      setFailure(err);
    } finally {
      setBusy(false);
    }
  }

  const reports = (r: Recipient) => (
    <CheckField label="Relatórios" aria-label={`Relatórios para ${r.name}`} checked={r.canReceiveReports} disabled={!manage || busy} onChange={(e) => void run(() => patch(r, { canReceiveReports: e.target.checked }, "Permissão atualizada."))} />
  );
  const labels = (r: Recipient) => (
    <CheckField
      label="Etiquetas"
      aria-label={`Etiquetas para ${r.name}`}
      checked={r.canReceiveLabels}
      disabled={!manage || busy}
      onChange={(e) => (e.target.checked ? setAllowing(r) : void run(() => patch(r, { canReceiveLabels: false }, "Permissão atualizada.")))}
    />
  );
  const actions = (r: Recipient) =>
    manage ? (
      <div className="flex flex-wrap justify-end gap-2 max-md:justify-start">
        {r.status === "PENDING_VERIFICATION" ? (
          <Button size="sm" variant="secondary" onClick={() => setVerifying(r)}>
            Verificar
          </Button>
        ) : null}
        {r.status === "VERIFIED" && (r.canReceiveReports || r.canReceiveLabels) ? (
          <Button size="sm" variant="secondary" disabled={!connected} title={connected ? undefined : "Conecte o WhatsApp primeiro"} onClick={() => setTesting(r)}>
            Enviar teste
          </Button>
        ) : null}
        {r.status === "DISABLED" ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => patch(r, { status: "PENDING_VERIFICATION" }, "Reativado. Verifique de novo para liberar envios."))}>
            Reativar
          </Button>
        ) : (
          <Button size="sm" variant="danger" onClick={() => setDisabling(r)}>
            Desativar
          </Button>
        )}
      </div>
    ) : null;

  const columns: Column<Recipient>[] = [
    {
      id: "name",
      header: "Nome",
      cell: ({ row: { original: r } }) => (
        <>
          <span className="font-medium">{r.name}</span>
          <div className="text-xs text-muted tabular-nums">{r.phoneE164}</div>
        </>
      ),
    },
    {
      id: "status",
      header: "Situação",
      cell: ({ row: { original: r } }) => (
        <>
          <StatusBadge status={recipientStatus(r.status)} />
          {r.consentNote ? <div className="mt-1 max-w-[40ch] text-xs text-muted">{r.consentNote}</div> : null}
        </>
      ),
    },
    { id: "reports", header: "Relatórios", cell: ({ row: { original: r } }) => reports(r) },
    { id: "labels", header: "Etiquetas", cell: ({ row: { original: r } }) => labels(r) },
    { id: "actions", header: () => <span className="sr-only">Ações</span>, cell: ({ row: { original: r } }) => actions(r) },
  ];

  return (
    <Card flush title="Destinatários" description="Só números cadastrados e verificados recebem mensagens." actions={manage ? <Button onClick={() => setAdding(true)}>Novo destinatário</Button> : null}>
      <div className="px-5 max-md:px-4">
        {failure ? <ErrorState error={failure} /> : null}
        {error && !data ? <ErrorState error={error} onRetry={() => void refetch()} /> : null}
        {!data && !error ? <PageSkeleton metrics={false} /> : null}
      </div>
      {data?.items.length === 0 ? <EmptyState title="Nenhum destinatário">Cadastre quem deve receber os resumos e documentos.</EmptyState> : null}
      {data && data.items.length > 0 ? (
        <DataTable
          label="Destinatários"
          columns={columns}
          data={data.items}
          rowKey={(r) => r.id}
          card={(r) => (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">{r.name}</span>
                <StatusBadge status={recipientStatus(r.status)} />
              </div>
              <p className="text-[13px] text-muted tabular-nums">{r.phoneE164}</p>
              <div className="flex gap-6">
                {reports(r)}
                {labels(r)}
              </div>
              {actions(r)}
            </>
          )}
        />
      ) : null}

      <Dialog open={adding} onClose={() => setAdding(false)} title="Novo destinatário">
        <RecipientForm onDone={() => setAdding(false)} />
      </Dialog>
      {verifying ? <VerifyDialog recipient={verifying} onClose={() => setVerifying(null)} /> : null}
      <ConfirmDialog
        open={!!testing}
        onClose={() => setTesting(null)}
        title="Enviar mensagem de teste"
        confirm="Enviar teste"
        onConfirm={async () => {
          const res = await api<{ created: boolean }>("POST", `/recipients/${testing!.id}/test`);
          await refresh("/deliveries", "/whatsapp/status");
          toast(res.created ? "Teste na fila. Acompanhe no histórico." : "Já foi pedido um teste agora. Espere um minuto para repetir.");
        }}
      >
        <p>
          {testing?.name} ({testing?.phoneE164}) vai receber uma mensagem real, sem dados de vendas ou compradores.
        </p>
      </ConfirmDialog>
      <ConfirmDialog open={!!disabling} onClose={() => setDisabling(null)} title="Desativar destinatário" confirm="Desativar" danger onConfirm={() => patch(disabling!, { status: "DISABLED" }, "Destinatário desativado.")}>
        <p>{disabling?.name} deixa de receber mensagens, inclusive as dos agendamentos. Para voltar, será preciso verificar de novo.</p>
      </ConfirmDialog>
      <ConfirmDialog open={!!allowing} onClose={() => setAllowing(null)} title="Permitir etiquetas" confirm="Permitir etiquetas" onConfirm={() => patch(allowing!, { canReceiveLabels: true }, "Permissão atualizada.")}>
        <p>
          {allowing?.name} ({allowing?.phoneE164}) passará a receber etiquetas com nome e endereço de compradores. Documentos enviados não podem ser apagados do aparelho de quem recebeu.
        </p>
      </ConfirmDialog>
    </Card>
  );
}

const recipientSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome."),
  phone: z
    .string()
    .trim()
    .refine((v) => v.replace(/\D/g, "").length >= 10, "Informe DDD e número. Fora do Brasil, comece com + e o código do país."),
  canReceiveReports: z.boolean(),
  canReceiveLabels: z.boolean(),
});

function RecipientForm({ onDone }: { onDone(): void }) {
  const refresh = useRefresh();
  const toast = useToast();
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, formState, watch } = useForm({
    resolver: zodResolver(recipientSchema),
    defaultValues: { name: "", phone: "", canReceiveReports: true, canReceiveLabels: false },
  });
  const submit = handleSubmit(async (body) => {
    setError(null);
    try {
      await api("POST", "/recipients", { body });
      await refresh("/recipients");
      toast("Destinatário cadastrado. Verifique para liberar envios.");
      onDone();
    } catch (err) {
      setError(err);
    }
  });
  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
      {error ? <ErrorState error={error} /> : null}
      <Field label="Nome" required error={formState.errors.name?.message} {...register("name")} />
      <Field label="WhatsApp" type="tel" inputMode="tel" placeholder="+55 11 91234-5678" required error={formState.errors.phone?.message} {...register("phone")} />
      <div>
        <CheckField label="Pode receber relatórios" {...register("canReceiveReports")} />
        <CheckField label="Pode receber etiquetas" {...register("canReceiveLabels")} />
      </div>
      {watch("canReceiveLabels") ? (
        <Alert tone="warning" className="mb-0">
          Etiquetas têm nome e endereço de compradores. Permita só para quem precisa. Você é responsável por essa autorização.
        </Alert>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" loading={formState.isSubmitting}>
          Cadastrar
        </Button>
      </div>
    </form>
  );
}

function VerifyDialog({ recipient, onClose }: { recipient: Recipient; onClose(): void }) {
  const [note, setNote] = useState("");
  const refresh = useRefresh();
  const toast = useToast();
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title="Verificar destinatário"
      confirm="Confirmar verificação"
      disabled={note.trim().length < 10}
      onConfirm={async () => {
        await api("POST", `/recipients/${recipient.id}/verify`, { body: { consentNote: note } });
        await refresh("/recipients");
        toast("Destinatário verificado.");
      }}
    >
      <p className="mb-3">
        Confirme com {recipient.name} que o número {recipient.phoneE164} está certo e que a pessoa aceita receber as mensagens.
      </p>
      <Field label="Como você confirmou" hint="Pelo menos 10 letras. Ex.: confirmei por ligação em 01/12, autorizou receber." value={note} required onChange={(e) => setNote(e.target.value)} />
    </ConfirmDialog>
  );
}

// ───── Histórico de envios ─────

const KIND_LABEL: Record<string, string> = { TEST: "Teste", SUMMARY: "Resumo", LABELS: "Etiquetas", PICKING: "Separação", REPORT: "Relatório" };
const STATUSES: Delivery["status"][] = ["PENDING", "SENDING", "SENT", "FAILED", "UNKNOWN", "CANCELLED"];
type Action = "mark_sent" | "resend" | "cancel";
const ACTIONS: Record<Action, { title: string; confirm: string; done: string; text: string }> = {
  mark_sent: { title: "Marcar como recebida", confirm: "Marcar como recebida", done: "Mensagem marcada como recebida.", text: "Use só depois de ver no WhatsApp que a mensagem chegou." },
  resend: { title: "Enviar de novo", confirm: "Enviar de novo", done: "Mensagem de volta na fila.", text: "Antes, confirme no WhatsApp que a mensagem não chegou. Se ela já chegou, o documento será entregue duas vezes." },
  cancel: { title: "Cancelar mensagem", confirm: "Cancelar mensagem", done: "Mensagem cancelada.", text: "A mensagem não será enviada." },
};

function Deliveries() {
  const { can, me } = useAuth();
  const manage = can("recipients:manage");
  const refresh = useRefresh();
  const toast = useToast();
  const [status, setStatus] = useState("");
  const [resolving, setResolving] = useState<{ delivery: Delivery; action: Action } | null>(null);
  const list = usePaged<Delivery>("/deliveries", { status }, 30, { refetchInterval: 30_000 });
  const tz = me?.tenant.timezone;

  const actions = (d: Delivery) => {
    if (!manage || (d.status !== "UNKNOWN" && d.status !== "FAILED")) return null;
    const open = (action: Action) => () => setResolving({ delivery: d, action });
    return (
      <div className="flex flex-wrap justify-end gap-2 max-md:mt-2 max-md:justify-start">
        {d.status === "UNKNOWN" ? (
          <Button size="sm" variant="secondary" onClick={open("mark_sent")}>
            Chegou
          </Button>
        ) : null}
        <Button size="sm" variant="secondary" onClick={open("resend")}>
          {d.status === "UNKNOWN" ? "Não chegou, enviar" : "Enviar de novo"}
        </Button>
        <Button size="sm" variant="ghost" onClick={open("cancel")}>
          Cancelar
        </Button>
      </div>
    );
  };
  const problem = (d: Delivery) => (d.lastError && d.status !== "SENT" ? <div className="mt-1 max-w-[44ch] text-xs text-danger">{d.lastError}</div> : null);

  const columns: Column<Delivery>[] = [
    { id: "date", header: "Data", cell: ({ row: { original: d } }) => <span className="whitespace-nowrap">{formatDateTime(d.sentAt ?? d.createdAt, tz)}</span> },
    {
      id: "recipient",
      header: "Destinatário",
      cell: ({ row: { original: d } }) => (
        <>
          {d.recipientName}
          <div className="text-xs text-muted tabular-nums">{d.recipientPhone}</div>
        </>
      ),
    },
    {
      id: "content",
      header: "Conteúdo",
      cell: ({ row: { original: d } }) => (
        <>
          {KIND_LABEL[d.kind] ?? d.kind}
          {d.batchId ? (
            <Link className="link block text-xs" to={`/lotes/${d.batchId}`}>
              Ver lote
            </Link>
          ) : null}
        </>
      ),
    },
    {
      id: "status",
      header: "Situação",
      cell: ({ row: { original: d } }) => (
        <>
          <StatusBadge status={deliveryStatus(d.status)} />
          {problem(d)}
        </>
      ),
    },
    { id: "attempts", header: "Tentativas", cell: ({ row: { original: d } }) => d.attempts, meta: { numeric: true } },
    { id: "actions", header: () => <span className="sr-only">Ações</span>, cell: ({ row: { original: d } }) => actions(d) },
  ];

  return (
    <Card flush title="Histórico de envios" description="“Aceita pelo WhatsApp” não garante que a pessoa recebeu ou leu.">
      <FilterBar>
        <SelectField label="Situação" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Todas</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {deliveryStatus(s).label}
            </option>
          ))}
        </SelectField>
      </FilterBar>
      {list.error && !list.items ? (
        <div className="px-5">
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        </div>
      ) : !list.items ? (
        <div className="px-5 pb-5">
          <PageSkeleton metrics={false} />
        </div>
      ) : list.items.length === 0 ? (
        <EmptyState title={status ? "Nenhuma mensagem nesta situação" : "Nenhuma mensagem enviada"} />
      ) : (
        <>
          <DataTable
            label="Histórico de envios"
            columns={columns}
            data={list.items}
            rowKey={(d) => d.id}
            stale={list.isPlaceholderData}
            card={(d) => (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{d.recipientName}</span>
                  <StatusBadge status={deliveryStatus(d.status)} />
                </div>
                <p className="text-[13px] text-muted">
                  {KIND_LABEL[d.kind] ?? d.kind}, {formatDateTime(d.sentAt ?? d.createdAt, tz)}, {plural(d.attempts, "tentativa", "tentativas")}
                </p>
                {problem(d)}
                {actions(d)}
              </>
            )}
          />
          <Pagination page={list.page} onPrevious={list.onPrevious} onNext={list.onNext} />
        </>
      )}
      <ConfirmDialog
        open={!!resolving}
        onClose={() => setResolving(null)}
        title={resolving ? ACTIONS[resolving.action].title : ""}
        confirm={resolving ? ACTIONS[resolving.action].confirm : ""}
        onConfirm={async () => {
          const { delivery, action } = resolving!;
          await api("POST", `/deliveries/${delivery.id}/resolve`, { body: { action } });
          await refresh("/deliveries", "/whatsapp/status", "/dashboard");
          toast(ACTIONS[action].done);
        }}
      >
        <p className="mb-2 font-medium">
          {resolving?.delivery.recipientName}, {resolving ? (KIND_LABEL[resolving.delivery.kind] ?? resolving.delivery.kind) : ""}
        </p>
        <p>{resolving ? ACTIONS[resolving.action].text : null}</p>
      </ConfirmDialog>
    </Card>
  );
}
