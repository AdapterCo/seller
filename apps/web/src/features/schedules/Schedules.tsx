import { useState } from "react";
import { Link } from "react-router";
import { Alert, Card, EmptyState, ErrorState, PageHeader, PageSkeleton, StatusBadge } from "../../components/shared";
import { ConfirmDialog } from "../../components/shared/confirm";
import { DataTable, type Column } from "../../components/tables";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { useToast } from "../../components/ui/toast";
import { accountName, useAccounts, useGet, useRefresh } from "../../hooks/queries";
import { formatDateTime, plural } from "../../lib/format";
import { runStatus, type Status } from "../../lib/status";
import { api, type Recipient, type Schedule, type ScheduleRun } from "../../services/api";
import { useAuth } from "../../services/auth";
import { describeRule } from "./rule";
import { ScheduleForm } from "./ScheduleForm";

const ENABLED: Status = { label: "Ativo", tone: "success" };
const PAUSED: Status = { label: "Pausado", tone: "neutral" };
type Ask = { schedule: Schedule; action: "run" | "toggle" | "delete" };

const content = (s: Schedule) => ["Resumo de vendas", s.generateLabels && "gera lote e separação", s.sendDocuments && "envia os PDFs"].filter(Boolean).join(", ");

export default function Schedules() {
  const { can, me } = useAuth();
  const manage = can("schedules:manage");
  const refresh = useRefresh();
  const toast = useToast();
  const { data, error, refetch } = useGet<{ items: Schedule[] }>("/schedules", { refetchInterval: 60_000 });
  const accounts = useAccounts();
  const recipients = useGet<{ items: Recipient[] }>("/recipients");
  const [editing, setEditing] = useState<Schedule | "new" | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [history, setHistory] = useState<Schedule | null>(null);
  const tz = me?.tenant.timezone;

  const scope = (s: Schedule) => {
    if (!s.accountId) return "Todas as contas ativas";
    const a = accounts.data?.items.find((x) => x.id === s.accountId);
    return a ? accountName(a) : "—";
  };
  const people = (s: Schedule) => {
    if (s.recipientIds.length === 0) return "Ninguém";
    const names = s.recipientIds.map((id) => recipients.data?.items.find((r) => r.id === id)?.name).filter(Boolean);
    return names.length ? names.join(", ") : plural(s.recipientIds.length, "pessoa", "pessoas");
  };

  const actions = (s: Schedule) => (
    <div className="flex flex-wrap justify-end gap-2 max-md:mt-2 max-md:justify-start">
      {manage ? (
        <>
          <Button size="sm" variant="secondary" onClick={() => setAsk({ schedule: s, action: "toggle" })}>
            {s.enabled ? "Pausar" : "Ativar"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>
            Editar
          </Button>
        </>
      ) : null}
      {can("shipping:operate") ? (
        <Button size="sm" variant="ghost" onClick={() => setAsk({ schedule: s, action: "run" })}>
          Executar agora
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" onClick={() => setHistory(s)}>
        Histórico
      </Button>
      {manage && !s.lastRun ? (
        <Button size="sm" variant="danger" onClick={() => setAsk({ schedule: s, action: "delete" })}>
          Excluir
        </Button>
      ) : null}
    </div>
  );
  const lastRun = (s: Schedule) =>
    s.lastRun ? (
      <>
        <StatusBadge status={runStatus(s.lastRun.status)} />
        <div className="mt-1 text-xs text-muted">{formatDateTime(s.lastRun.occurrenceAt, tz)}</div>
        {s.lastRun.errorMessage ? <div className="max-w-[32ch] text-xs text-danger">{s.lastRun.errorMessage}</div> : null}
      </>
    ) : (
      "Nunca executado"
    );

  const columns: Column<Schedule>[] = [
    {
      id: "name",
      header: "Agendamento",
      cell: ({ row: { original: s } }) => (
        <>
          <span className="font-medium">{s.name}</span>
          <div className="text-xs text-muted">{scope(s)}</div>
        </>
      ),
    },
    { id: "rule", header: "Quando", cell: ({ row: { original: s } }) => <div className="max-w-[28ch]">{describeRule(s.weekdays, s.times, tz)}</div> },
    {
      id: "what",
      header: "O que faz",
      cell: ({ row: { original: s } }) => (
        <div className="max-w-[32ch]">
          {content(s)}
          <div className="text-xs text-muted">Para: {people(s)}</div>
        </div>
      ),
    },
    { id: "enabled", header: "Situação", cell: ({ row: { original: s } }) => <StatusBadge status={s.enabled ? ENABLED : PAUSED} /> },
    { id: "next", header: "Próxima execução", cell: ({ row: { original: s } }) => (s.nextRunAt ? formatDateTime(s.nextRunAt, tz) : "—") },
    { id: "last", header: "Última execução", cell: ({ row: { original: s } }) => lastRun(s) },
    { id: "actions", header: () => <span className="sr-only">Ações</span>, cell: ({ row: { original: s } }) => actions(s) },
  ];

  async function confirm() {
    const { schedule: s, action } = ask!;
    if (action === "run") await api("POST", `/schedules/${s.id}/run`);
    else if (action === "delete") await api("DELETE", `/schedules/${s.id}`);
    else await api("PATCH", `/schedules/${s.id}`, { body: { enabled: !s.enabled } });
    await refresh("/schedules");
    toast(action === "run" ? "Execução na fila. Começa em até 1 minuto." : action === "delete" ? "Agendamento excluído." : s.enabled ? "Agendamento pausado." : "Agendamento ativado.");
  }

  const a = ask?.schedule;
  const unverified = a ? (recipients.data?.items.filter((r) => a.recipientIds.includes(r.id) && r.status !== "VERIFIED") ?? []) : [];

  return (
    <>
      <PageHeader title="Agendamentos" description={`Tarefas automáticas no fuso ${tz}. Uma execução atrasada em até 60 minutos ainda roda; depois disso fica como perdida.`}>
        {manage ? <Button onClick={() => setEditing("new")}>Novo agendamento</Button> : null}
      </PageHeader>
      {error && !data ? <ErrorState error={error} onRetry={() => void refetch()} /> : null}
      {!data && !error ? <PageSkeleton metrics={false} /> : null}
      {data ? (
        <Card flush>
          {data.items.length === 0 ? (
            <EmptyState title="Nenhum agendamento" action={manage ? <Button onClick={() => setEditing("new")}>Novo agendamento</Button> : null}>
              Receba o resumo e gere os lotes sempre no mesmo horário.
            </EmptyState>
          ) : (
            <DataTable
              label="Agendamentos"
              columns={columns}
              data={data.items}
              rowKey={(s) => s.id}
              card={(s) => (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">{s.name}</span>
                    <StatusBadge status={s.enabled ? ENABLED : PAUSED} />
                  </div>
                  <p>{describeRule(s.weekdays, s.times, tz)}</p>
                  <p className="text-[13px] text-muted">
                    {scope(s)}. {content(s)}. Para: {people(s)}.
                  </p>
                  {s.nextRunAt ? <p className="text-[13px] text-muted">Próxima: {formatDateTime(s.nextRunAt, tz)}</p> : null}
                  <div className="mt-1 text-[13px] text-muted">{lastRun(s)}</div>
                  {actions(s)}
                </>
              )}
            />
          )}
        </Card>
      ) : null}

      <Dialog open={editing !== null} onClose={() => setEditing(null)} title={editing === "new" ? "Novo agendamento" : "Editar agendamento"} side="right">
        <ScheduleForm schedule={editing === "new" ? null : editing} onDone={() => setEditing(null)} />
      </Dialog>

      <ConfirmDialog
        open={ask !== null}
        onClose={() => setAsk(null)}
        title={ask?.action === "run" ? "Executar agora" : ask?.action === "delete" ? "Excluir agendamento" : a?.enabled ? "Pausar agendamento" : "Ativar agendamento"}
        confirm={ask?.action === "run" ? "Executar agora" : ask?.action === "delete" ? "Excluir" : a?.enabled ? "Pausar" : "Ativar"}
        danger={ask?.action === "delete"}
        onConfirm={confirm}
      >
        {a ? (
          <>
            <p className="font-medium">{a.name}</p>
            {ask?.action === "run" || (ask?.action === "toggle" && !a.enabled) ? (
              <>
                <p className="mt-2">
                  {content(a)}. Conta: {scope(a)}. Recebe: {people(a)}.
                </p>
                {ask.action === "run" ? <p className="mt-2">Isso acontece de verdade: lotes e mensagens serão criados agora.</p> : <p className="mt-2">{describeRule(a.weekdays, a.times, tz)} Horários que já passaram não serão executados.</p>}
                {unverified.length > 0 ? (
                  <Alert tone="warning" className="mt-3 mb-0">
                    Sem verificação, não recebem: {unverified.map((r) => r.name).join(", ")}.
                  </Alert>
                ) : null}
              </>
            ) : (
              <p className="mt-2">{ask?.action === "delete" ? "A regra será apagada. Não dá para desfazer." : "Nada mais será executado por esta regra até você ativar de novo."}</p>
            )}
          </>
        ) : null}
      </ConfirmDialog>

      <Dialog open={history !== null} onClose={() => setHistory(null)} title={`Histórico: ${history?.name ?? ""}`} side="right">
        {history ? <History id={history.id} /> : null}
      </Dialog>
    </>
  );
}

function History({ id }: { id: string }) {
  const { me } = useAuth();
  const { data, error, refetch } = useGet<{ items: ScheduleRun[] }>(`/schedules/${id}/runs`, { refetchInterval: 10_000 });
  if (error && !data) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <PageSkeleton metrics={false} />;
  if (data.items.length === 0) return <EmptyState title="Nenhuma execução" />;
  return (
    <ul className="divide-y divide-border">
      {data.items.map((r) => (
        <li key={r.id} className="py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{formatDateTime(r.occurrenceAt, me?.tenant.timezone)}</span>
            <StatusBadge status={runStatus(r.status)} />
          </div>
          <p className="text-[13px] text-muted">
            {r.manual ? "Manual" : "Agendada"}, {plural(r.messages, "mensagem", "mensagens")}
            {r.batchId ? (
              <>
                {", "}
                <Link className="link" to={`/lotes/${r.batchId}`}>
                  ver lote
                </Link>
              </>
            ) : null}
          </p>
          {r.errorMessage ? <p className="text-[13px] text-danger">{r.errorMessage}</p> : null}
        </li>
      ))}
    </ul>
  );
}
