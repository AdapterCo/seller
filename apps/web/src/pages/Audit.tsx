import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Card, Empty, Field, Loading, SelectField, Toolbar, formatDateTime } from "../components/ui";
import { api, type AuditItem } from "../services/api";
import { useAuth } from "../services/auth";

const ACTION_LABEL: Record<string, string> = {
  "auth.login": "Login",
  "auth.logout": "Logout",
  "auth.locked": "Bloqueio por tentativas",
  "auth.switch_tenant": "Troca de organização",
  "tenant.update": "Organização alterada",
  "member.role_change": "Papel alterado",
  "member.remove": "Membro removido",
  "invite.create": "Convite emitido",
  "invite.revoke": "Convite revogado",
  "invite.accept": "Convite aceito",
  "bootstrap.owner_created": "Primeiro OWNER criado",
  "account.connect_started": "Conexão de conta iniciada",
  "account.connect": "Conta conectada",
  "account.reconnect": "Conta reconectada",
  "account.connect_rejected": "Conexão de conta recusada",
  "account.disconnect": "Conta desconectada",
  "account.reconnect_required": "Conta exige reconexão",
  "account.sync_requested": "Sincronização solicitada",
  "batch.create": "Lote criado",
  "batch.retry": "Lote: refazer falhas",
  "batch.reprint": "Reimpressão",
  "batch.confirm_print": "Impressão confirmada",
  "batch.send_whatsapp": "Lote enviado ao WhatsApp",
  "batch.shipment_invalidated": "Envio invalidado após o lote",
  "file.download": "Download de arquivo",
  "recipient.create": "Destinatário cadastrado",
  "recipient.update": "Destinatário alterado",
  "recipient.verify": "Destinatário verificado",
  "whatsapp.connect": "WhatsApp: conexão solicitada",
  "whatsapp.disconnect": "WhatsApp: desconexão solicitada",
  "delivery.resolve": "Envio reconciliado",
  "schedule.create": "Agendamento criado",
  "schedule.update": "Agendamento alterado",
  "schedule.delete": "Agendamento excluído",
  "schedule.run_manual": "Agendamento disparado manualmente",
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
  "delivery.": "Envios WhatsApp",
  "schedule.": "Agendamentos",
  "report.": "Relatórios",
};

interface Facets {
  actions: string[];
  actors: { userId: string; name: string }[];
}

interface Filters {
  action: string;
  actorUserId: string;
  from: string;
  to: string;
}

const EMPTY: Filters = { action: "", actorUserId: "", from: "", to: "" };

/** Resumo legível dos metadados (somente identificadores e motivos; nunca segredos). */
function details(i: AuditItem): string {
  const m = (i.metadata ?? {}) as Record<string, unknown>;
  return Object.entries(m)
    .filter(([, v]) => v !== null && v !== undefined && typeof v !== "object")
    .slice(0, 4)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(" · ");
}

export function AuditPage() {
  const { me } = useAuth();
  const [items, setItems] = useState<AuditItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [facets, setFacets] = useState<Facets | null>(null);
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [filters, setFilters] = useState<Filters>(EMPTY);

  useEffect(() => {
    api<Facets>("GET", "/audit/facets")
      .then(setFacets)
      .catch(() => setFacets({ actions: [], actors: [] }));
  }, []);

  const load = useCallback(
    async (after?: string) => {
      const qs = new URLSearchParams({ limit: "50", ...(after ? { cursor: after } : {}) });
      for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
      const page = await api<{ items: AuditItem[]; nextCursor: string | null }>("GET", `/audit?${qs}`);
      setItems((prev) => (after && prev ? [...prev, ...page.items] : page.items));
      setCursor(page.nextCursor);
    },
    [filters],
  );

  useEffect(() => {
    setItems(null);
    setError(null);
    load().catch((err: Error) => setError(err.message));
  }, [load]);

  function apply(e: FormEvent) {
    e.preventDefault();
    setFilters(draft);
  }

  const groups = Object.entries(GROUPS).filter(([prefix]) => facets?.actions.some((a) => a.startsWith(prefix)));

  return (
    <div className="page page-wide">
      <h1>Auditoria</h1>
      <Toolbar>
        <form className="form-grid" onSubmit={apply}>
          <SelectField id="a-action" label="Evento" value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value })}>
            <option value="">Todos</option>
            {groups.map(([prefix, label]) => (
              <optgroup key={prefix} label={label}>
                <option value={prefix}>{label}: todos</option>
                {(facets?.actions ?? [])
                  .filter((a) => a.startsWith(prefix))
                  .map((a) => (
                    <option key={a} value={a}>
                      {ACTION_LABEL[a] ?? a}
                    </option>
                  ))}
              </optgroup>
            ))}
          </SelectField>
          <SelectField id="a-actor" label="Usuário" value={draft.actorUserId} onChange={(e) => setDraft({ ...draft, actorUserId: e.target.value })}>
            <option value="">Todos</option>
            {facets?.actors.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.name}
              </option>
            ))}
          </SelectField>
          <Field id="a-from" label="De" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          <Field id="a-to" label="Até" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          <div className="form-actions">
            <Button type="submit">Filtrar</Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setDraft(EMPTY);
                setFilters(EMPTY);
              }}
            >
              Limpar
            </Button>
          </div>
        </form>
        <p className="muted small">Trilha retida por 365 dias (configurável). Telefones, tokens e dados de compradores nunca são registrados.</p>
      </Toolbar>
      <Card>
        {error ? <Alert>{error}</Alert> : null}
        {!items && !error ? <Loading /> : null}
        {items && items.length === 0 ? <Empty title="Nenhum evento encontrado" /> : null}
        {items && items.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Evento</th>
                  <th>Usuário</th>
                  <th>Detalhes</th>
                  <th>IP</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id}>
                    <td>{formatDateTime(i.createdAt, me?.tenant.timezone)}</td>
                    <td>{ACTION_LABEL[i.action] ?? i.action}</td>
                    <td>{i.actorName ?? (i.actorUserId ? "Usuário externo à organização" : "Sistema")}</td>
                    <td className="small">{details(i)}</td>
                    <td>{i.ip ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {cursor ? (
          <div className="form-actions">
            <Button
              variant="secondary"
              loading={loadingMore}
              onClick={async () => {
                setLoadingMore(true);
                try {
                  await load(cursor);
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setLoadingMore(false);
                }
              }}
            >
              Carregar mais
            </Button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
