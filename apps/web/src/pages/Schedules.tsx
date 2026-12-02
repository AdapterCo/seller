import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Card, Empty, Field, Loading, SelectField, formatDateTime } from "../components/ui";
import { api, type MarketplaceAccount } from "../services/api";
import { useAuth } from "../services/auth";
import type { Recipient } from "./WhatsApp";

interface Schedule {
  id: string;
  name: string;
  accountId: string | null;
  times: string[];
  weekdays: number[];
  generateLabels: boolean;
  sendDocuments: boolean;
  sendWhenEmpty: boolean;
  enabled: boolean;
  activeSince: string | null;
  recipientIds: string[];
  lastRun: { status: string; occurrenceAt: string; errorMessage: string | null } | null;
}

interface Run {
  id: string;
  occurrenceAt: string;
  status: string;
  manual: boolean;
  batchId: string | null;
  errorMessage: string | null;
  messages: number;
}

const DAYS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
const RUN_LABEL: Record<string, string> = { PENDING: "Pendente", RUNNING: "Executando", SUCCEEDED: "Concluída", FAILED: "Falhou", MISSED: "Perdida", SKIPPED: "Nada a enviar" };

const empty = { name: "", accountId: "", times: "", weekdays: [1, 2, 3, 4, 5], generateLabels: false, sendDocuments: false, sendWhenEmpty: false, recipientIds: [] as string[] };

export function SchedulesPage() {
  const { can, me } = useAuth();
  const manage = can("schedules:manage");
  const [items, setItems] = useState<Schedule[] | null>(null);
  const [accounts, setAccounts] = useState<MarketplaceAccount[]>([]);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [form, setForm] = useState(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [runs, setRuns] = useState<{ id: string; items: Run[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Schedule[] }>("GET", "/schedules")).items);
      setAccounts((await api<{ items: MarketplaceAccount[] }>("GET", "/accounts")).items);
      if (can("recipients:manage") || can("shipping:operate")) setRecipients((await api<{ items: Recipient[] }>("GET", "/recipients")).items);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [can]);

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
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const body = {
      name: form.name,
      accountId: form.accountId || null,
      times: form.times.split(/[,\s]+/).filter(Boolean),
      weekdays: form.weekdays,
      generateLabels: form.generateLabels,
      sendDocuments: form.sendDocuments,
      sendWhenEmpty: form.sendWhenEmpty,
      recipientIds: form.recipientIds,
    };
    const ok = await act("save", () => (editing ? api("PATCH", `/schedules/${editing}`, { body }) : api("POST", "/schedules", { body })), editing ? "Agendamento atualizado." : "Agendamento criado (desativado). Ative quando estiver pronto.");
    if (ok) {
      setForm(empty);
      setEditing(null);
    }
  }

  const edit = (s: Schedule) => {
    setEditing(s.id);
    setForm({ name: s.name, accountId: s.accountId ?? "", times: s.times.join(", "), weekdays: s.weekdays, generateLabels: s.generateLabels, sendDocuments: s.sendDocuments, sendWhenEmpty: s.sendWhenEmpty, recipientIds: s.recipientIds });
  };
  const toggleIn = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  return (
    <div className="page page-wide">
      <h1>Agendamentos</h1>
      {error ? <Alert>{error}</Alert> : null}
      {notice ? <Alert kind="success">{notice}</Alert> : null}
      <p className="muted small">
        Horários no fuso da organização ({me?.tenant.timezone}). Uma ocorrência perdida por indisponibilidade é executada se o atraso for de até 60
        minutos; mais antigas ficam registradas como perdidas e podem ser disparadas manualmente.
      </p>

      {manage ? (
        <Card title={editing ? "Editar agendamento" : "Novo agendamento"}>
          <form onSubmit={save}>
            <div className="form-grid">
              <Field id="s-name" label="Nome" value={form.name} required minLength={2} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <Field id="s-times" label="Horários (HH:MM, separados por vírgula)" placeholder="08:00, 12:00, 18:00" value={form.times} required onChange={(e) => setForm({ ...form, times: e.target.value })} />
              <SelectField id="s-account" label="Conta" value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>
                <option value="">Todas as contas ativas</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.nickname ?? a.sellerId}
                  </option>
                ))}
              </SelectField>
            </div>
            <fieldset className="checks">
              <legend>Dias</legend>
              {DAYS.map((d, i) => (
                <label key={d} className="check">
                  <input type="checkbox" checked={form.weekdays.includes(i + 1)} onChange={() => setForm({ ...form, weekdays: toggleIn(form.weekdays, i + 1).sort() })} /> {d}
                </label>
              ))}
            </fieldset>
            <fieldset className="checks">
              <legend>Ações</legend>
              <label className="check">
                <input type="checkbox" checked={form.generateLabels} onChange={(e) => setForm({ ...form, generateLabels: e.target.checked })} /> Gerar lote de etiquetas
              </label>
              <label className="check">
                <input type="checkbox" checked={form.sendDocuments} onChange={(e) => setForm({ ...form, sendDocuments: e.target.checked })} /> Enviar PDFs pelo WhatsApp
              </label>
              <label className="check">
                <input type="checkbox" checked={form.sendWhenEmpty} onChange={(e) => setForm({ ...form, sendWhenEmpty: e.target.checked })} /> Enviar mesmo sem novidades
              </label>
            </fieldset>
            <fieldset className="checks">
              <legend>Destinatários (somente verificados recebem)</legend>
              {recipients.length === 0 ? <span className="muted small">Cadastre destinatários na tela WhatsApp.</span> : null}
              {recipients
                .filter((r) => r.status !== "DISABLED")
                .map((r) => (
                  <label key={r.id} className="check">
                    <input type="checkbox" checked={form.recipientIds.includes(r.id)} onChange={() => setForm({ ...form, recipientIds: toggleIn(form.recipientIds, r.id) })} /> {r.name}
                    {r.status !== "VERIFIED" ? " (não verificado)" : ""}
                  </label>
                ))}
            </fieldset>
            <div className="form-actions">
              <Button type="submit" loading={busy === "save"} disabled={form.name.trim().length < 2 || !form.times || form.weekdays.length === 0}>
                {editing ? "Salvar" : "Criar"}
              </Button>
              {editing ? (
                <Button type="button" variant="ghost" onClick={() => (setEditing(null), setForm(empty))}>
                  Cancelar
                </Button>
              ) : null}
            </div>
          </form>
        </Card>
      ) : null}

      <Card title="Agendamentos">
        {!items && !error ? <Loading /> : null}
        {items && items.length === 0 ? <Empty title="Nenhum agendamento" /> : null}
        {items && items.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nome</th>
                  <th>Quando</th>
                  <th>Ações</th>
                  <th>Situação</th>
                  <th>Última execução</th>
                  <th aria-label="Ações" />
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id}>
                    <td>
                      {s.name}
                      <div className="muted small">{s.accountId ? accounts.find((a) => a.id === s.accountId)?.nickname : "Todas as contas"}</div>
                    </td>
                    <td>
                      {s.times.join(", ")}
                      <div className="muted small">{s.weekdays.map((d) => DAYS[d - 1]).join(" ")}</div>
                    </td>
                    <td className="small">{[s.generateLabels && "Gera lote", s.sendDocuments && "Envia PDFs", "Resumo"].filter(Boolean).join(" · ")}</td>
                    <td>{s.enabled ? <span className="badge badge-accepted">Ativo</span> : <span className="badge">Desativado</span>}</td>
                    <td>
                      {s.lastRun ? (
                        <>
                          {RUN_LABEL[s.lastRun.status] ?? s.lastRun.status}
                          <div className="muted small">{formatDateTime(s.lastRun.occurrenceAt, me?.tenant.timezone)}</div>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="actions">
                      {manage ? (
                        <>
                          <Button variant="ghost" onClick={() => edit(s)}>
                            Editar
                          </Button>
                          <Button variant="secondary" loading={busy === `t${s.id}`} onClick={() => void act(`t${s.id}`, () => api("PATCH", `/schedules/${s.id}`, { body: { enabled: !s.enabled } }), s.enabled ? "Desativado." : "Ativado.")}>
                            {s.enabled ? "Desativar" : "Ativar"}
                          </Button>
                        </>
                      ) : null}
                      {can("shipping:operate") ? (
                        <Button variant="secondary" loading={busy === `r${s.id}`} onClick={() => void act(`r${s.id}`, () => api("POST", `/schedules/${s.id}/run`), "Execução manual enfileirada (processada em até 1 minuto).")}>
                          Executar agora
                        </Button>
                      ) : null}
                      <Button variant="ghost" onClick={async () => setRuns({ id: s.id, items: (await api<{ items: Run[] }>("GET", `/schedules/${s.id}/runs`)).items })}>
                        Histórico
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>

      {runs ? (
        <Card title="Histórico de execuções" actions={<Button variant="ghost" onClick={() => setRuns(null)}>Fechar</Button>}>
          {runs.items.length === 0 ? <Empty title="Nenhuma execução" /> : null}
          <div className="table-wrap">
            <table>
              <tbody>
                {runs.items.map((r) => (
                  <tr key={r.id}>
                    <td>{formatDateTime(r.occurrenceAt, me?.tenant.timezone)}</td>
                    <td>{r.manual ? "Manual" : "Agendada"}</td>
                    <td>
                      {RUN_LABEL[r.status] ?? r.status}
                      {r.errorMessage ? <div className="small muted">{r.errorMessage}</div> : null}
                    </td>
                    <td>{r.batchId ? <a href={`/lotes/${r.batchId}`}>Lote</a> : "—"}</td>
                    <td className="num">{r.messages} msg</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
