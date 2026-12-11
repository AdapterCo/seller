import { useSearchParams } from "react-router";
import { Card, EmptyState, ErrorState, PageHeader, PageSkeleton } from "../../components/shared";
import { DataTable, FilterBar, Pagination, type Column } from "../../components/tables";
import { Button } from "../../components/ui/button";
import { Field, SelectField } from "../../components/ui/form";
import { useGet, usePaged } from "../../hooks/queries";
import { formatDateTime } from "../../lib/format";
import type { AuditItem } from "../../services/api";
import { useAuth } from "../../services/auth";

const ACTION_LABEL: Record<string, string> = {
  "auth.login": "Entrada",
  "auth.logout": "Saída",
  "auth.locked": "Bloqueio por tentativas",
  "auth.password_change": "Senha alterada",
  "auth.password_reset": "Senha redefinida pelo link",
  "auth.password_reset_link": "Link de nova senha criado",
  "auth.switch_tenant": "Troca de organização",
  "tenant.update": "Organização alterada",
  "tenant.signup": "Empresa cadastrada pela tela",
  "member.role_change": "Papel alterado",
  "member.remove": "Membro removido",
  "invite.create": "Convite criado",
  "invite.revoke": "Convite revogado",
  "invite.accept": "Convite aceito",
  "bootstrap.owner_created": "Primeiro administrador criado",
  "account.connect_started": "Conexão de conta iniciada",
  "account.connect": "Conta conectada",
  "account.reconnect": "Conta reconectada",
  "account.connect_rejected": "Conexão de conta recusada",
  "account.disconnect": "Conta desconectada",
  "account.reconnect_required": "Conta exige reconexão",
  "account.sync_requested": "Sincronização pedida",
  "batch.create": "Lote criado",
  "batch.retry": "Lote: nova tentativa",
  "batch.reprint": "Reimpressão",
  "batch.confirm_print": "Impressão confirmada",
  "batch.send_whatsapp": "Lote enviado ao WhatsApp",
  "batch.shipment_invalidated": "Envio invalidado após o lote",
  "file.download": "Arquivo baixado",
  "recipient.create": "Destinatário cadastrado",
  "recipient.update": "Destinatário alterado",
  "recipient.test": "Mensagem de teste enviada",
  "recipient.verify": "Destinatário verificado",
  "whatsapp.connect": "WhatsApp: conexão pedida",
  "whatsapp.disconnect": "WhatsApp: desconexão pedida",
  "delivery.resolve": "Mensagem reconciliada",
  "schedule.create": "Agendamento criado",
  "schedule.update": "Agendamento alterado",
  "schedule.delete": "Agendamento excluído",
  "schedule.run_manual": "Agendamento executado à mão",
  "report.export": "Relatório exportado",
};

const GROUPS: Record<string, string> = {
  "auth.": "Acesso",
  "tenant.": "Organização",
  "member.": "Membros",
  "invite.": "Convites",
  "account.": "Contas",
  "batch.": "Lotes",
  "file.": "Arquivos",
  "recipient.": "Destinatários",
  "whatsapp.": "Conexão do WhatsApp",
  "delivery.": "Mensagens",
  "schedule.": "Agendamentos",
  "report.": "Relatórios",
};

/** Só identificadores e motivos; o servidor não guarda segredos nem dados de compradores. */
function details(i: AuditItem): string {
  return Object.entries((i.metadata ?? {}) as Record<string, unknown>)
    .filter(([, v]) => v !== null && v !== undefined && typeof v !== "object")
    .slice(0, 4)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(", ");
}
const label = (i: AuditItem) => ACTION_LABEL[i.action] ?? i.action;
const actor = (i: AuditItem) => i.actorName ?? (i.actorUserId ? "Pessoa fora da organização" : "Sistema");

export default function Audit() {
  const { me } = useAuth();
  const tz = me?.tenant.timezone;
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? "";
  const set = (k: string, v: string) =>
    setParams(
      (p) => {
        if (v) p.set(k, v);
        else p.delete(k);
        return p;
      },
      { replace: true },
    );
  const facets = useGet<{ actions: string[]; actors: { userId: string; name: string }[] }>("/audit/facets");
  const list = usePaged<AuditItem>("/audit", { action: get("evento"), actorUserId: get("usuario"), from: get("de"), to: get("ate") });
  const groups = Object.entries(GROUPS).filter(([prefix]) => facets.data?.actions.some((a) => a.startsWith(prefix)));

  const columns: Column<AuditItem>[] = [
    { id: "date", header: "Data", cell: ({ row: { original: i } }) => <span className="whitespace-nowrap">{formatDateTime(i.createdAt, tz)}</span> },
    { id: "action", header: "Evento", cell: ({ row: { original: i } }) => <span className="font-medium">{label(i)}</span> },
    { id: "actor", header: "Usuário", cell: ({ row: { original: i } }) => actor(i) },
    { id: "details", header: "Detalhes", cell: ({ row: { original: i } }) => details(i) || "—", meta: { className: "max-w-[60ch] break-words text-xs text-muted" } },
    { id: "ip", header: "IP", cell: ({ row: { original: i } }) => i.ip ?? "—" },
  ];

  return (
    <>
      <PageHeader title="Auditoria" description="Registro do que foi feito. Telefones, tokens e dados de compradores nunca são gravados aqui." />
      <Card flush>
        <FilterBar>
          <SelectField label="Evento" value={get("evento")} onChange={(e) => set("evento", e.target.value)}>
            <option value="">Todos</option>
            {groups.map(([prefix, name]) => (
              <optgroup key={prefix} label={name}>
                <option value={prefix}>{name}: todos</option>
                {facets.data?.actions
                  .filter((a) => a.startsWith(prefix))
                  .map((a) => (
                    <option key={a} value={a}>
                      {ACTION_LABEL[a] ?? a}
                    </option>
                  ))}
              </optgroup>
            ))}
          </SelectField>
          <SelectField label="Usuário" value={get("usuario")} onChange={(e) => set("usuario", e.target.value)}>
            <option value="">Todos</option>
            {facets.data?.actors.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.name}
              </option>
            ))}
          </SelectField>
          <Field label="De" type="date" value={get("de")} max={get("ate") || undefined} onChange={(e) => set("de", e.target.value)} />
          <Field label="Até" type="date" value={get("ate")} min={get("de") || undefined} onChange={(e) => set("ate", e.target.value)} />
          {params.size > 0 ? (
            <Button variant="ghost" onClick={() => setParams({}, { replace: true })}>
              Limpar filtros
            </Button>
          ) : null}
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
          <EmptyState title="Nenhum evento encontrado" />
        ) : (
          <>
            <DataTable
              label="Eventos"
              columns={columns}
              data={list.items}
              rowKey={(i) => i.id}
              stale={list.isPlaceholderData}
              card={(i) => (
                <>
                  <p className="font-semibold">{label(i)}</p>
                  <p className="text-[13px] text-muted">
                    {formatDateTime(i.createdAt, tz)}, {actor(i)}
                  </p>
                  {details(i) ? <p className="text-xs break-words text-muted">{details(i)}</p> : null}
                </>
              )}
            />
            <Pagination page={list.page} onPrevious={list.onPrevious} onNext={list.onNext} />
          </>
        )}
      </Card>
    </>
  );
}
