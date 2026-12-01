import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Card, Empty, Field, Loading, SelectField, formatDateTime } from "../components/ui";
import { api, ROLE_LABEL, type Invite, type Me, type Member, type Role } from "../services/api";
import { useAuth } from "../services/auth";

const ROLES: Role[] = ["OWNER", "OPERATOR", "VIEWER"];
const TIMEZONES = Intl.supportedValuesOf("timeZone").filter((tz) => tz.startsWith("America/"));

export function SettingsPage() {
  const { can } = useAuth();
  return (
    <div className="page">
      <h1>Configurações</h1>
      <OrganizationCard />
      {can("members:manage") ? (
        <>
          <MembersCard />
          <InvitesCard />
        </>
      ) : null}
    </div>
  );
}

function OrganizationCard() {
  const { me, can, refresh } = useAuth();
  const editable = can("org:manage");
  const [name, setName] = useState(me!.tenant.name);
  const [timezone, setTimezone] = useState(me!.tenant.timezone);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "error" | "success"; text: string } | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api("PATCH", "/tenant", { body: { name, timezone } });
      await refresh();
      setMsg({ kind: "success", text: "Organização atualizada." });
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Organização">
      {msg ? <Alert kind={msg.kind}>{msg.text}</Alert> : null}
      <form className="form-grid" onSubmit={onSubmit}>
        <Field id="org-name" label="Nome" value={name} disabled={!editable} onChange={(e) => setName(e.target.value)} />
        <SelectField id="org-tz" label="Fuso horário" value={timezone} disabled={!editable} onChange={(e) => setTimezone(e.target.value)}>
          {(TIMEZONES.includes(timezone) ? TIMEZONES : [timezone, ...TIMEZONES]).map((tz) => (
            <option key={tz} value={tz}>
              {tz}
            </option>
          ))}
        </SelectField>
        <div className="field">
          <label>Moeda</label>
          <input value={me!.tenant.currency} disabled />
        </div>
        {editable ? (
          <div className="form-actions">
            <Button type="submit" loading={busy} disabled={name.trim().length < 2}>
              Salvar
            </Button>
          </div>
        ) : null}
      </form>
    </Card>
  );
}

function useList<T>(path: string) {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setItems((await api<{ items: T[] }>("GET", path)).items);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { items, error, reload: load };
}

function MembersCard() {
  const { me, setMe } = useAuth();
  const { items, error, reload } = useList<Member>("/members");
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  async function run(id: string, fn: () => Promise<unknown>) {
    setPending(id);
    setActionError(null);
    try {
      await fn();
      await reload();
      // Papel do próprio usuário pode ter mudado.
      setMe(await api<Me>("GET", "/auth/me"));
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setPending(null);
    }
  }

  return (
    <Card title="Membros">
      {error ? <Alert>{error}</Alert> : null}
      {actionError ? <Alert>{actionError}</Alert> : null}
      {!items && !error ? <Loading /> : null}
      {items && items.length === 0 ? <Empty title="Nenhum membro" /> : null}
      {items && items.length > 0 ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Nome</th>
                <th>E-mail</th>
                <th>Papel</th>
                <th aria-label="Ações" />
              </tr>
            </thead>
            <tbody>
              {items.map((m) => (
                <tr key={m.id}>
                  <td>
                    {m.name} {m.userId === me!.user.id ? <span className="badge">você</span> : null}
                  </td>
                  <td>{m.email}</td>
                  <td>
                    <select
                      aria-label={`Papel de ${m.name}`}
                      value={m.role}
                      disabled={pending === m.id}
                      onChange={(e) => run(m.id, () => api("PATCH", `/members/${m.id}`, { body: { role: e.target.value } }))}
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="actions">
                    {m.userId !== me!.user.id ? (
                      <Button
                        variant="danger"
                        loading={pending === m.id}
                        onClick={() => {
                          if (window.confirm(`Remover ${m.name} da organização? As sessões dessa pessoa serão encerradas.`)) {
                            void run(m.id, () => api("DELETE", `/members/${m.id}`));
                          }
                        }}
                      >
                        Remover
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
  );
}

const INVITE_STATUS: Record<Invite["status"], string> = {
  PENDING: "Pendente",
  ACCEPTED: "Aceito",
  REVOKED: "Revogado",
  EXPIRED: "Expirado",
};

function InvitesCard() {
  const { items, error, reload } = useList<Invite>("/invites");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("OPERATOR");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    setCreated(null);
    setCopied(false);
    try {
      const res = await api<{ url: string; invite: Invite }>("POST", "/invites", { body: { email, role } });
      setCreated({ email: res.invite.email, url: res.url });
      setEmail("");
      await reload();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    try {
      await api("DELETE", `/invites/${id}`);
      await reload();
    } catch (err) {
      setFormError((err as Error).message);
    }
  }

  return (
    <Card title="Convites">
      <form className="form-grid" onSubmit={onSubmit}>
        <Field id="inv-email" label="E-mail" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <SelectField id="inv-role" label="Papel" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </SelectField>
        <div className="form-actions">
          <Button type="submit" loading={busy} disabled={!email}>
            Gerar convite
          </Button>
        </div>
      </form>
      {formError ? <Alert>{formError}</Alert> : null}
      {created ? (
        <Alert kind="success">
          <p>
            Convite para <strong>{created.email}</strong> gerado. Envie o link abaixo por um canal seguro — ele é exibido
            apenas agora e vale para um único uso.
          </p>
          <div className="copy-row">
            <input readOnly value={created.url} aria-label="Link do convite" onFocus={(e) => e.target.select()} />
            <Button
              variant="secondary"
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(created.url);
                setCopied(true);
              }}
            >
              {copied ? "Copiado" : "Copiar"}
            </Button>
          </div>
        </Alert>
      ) : null}
      {error ? <Alert>{error}</Alert> : null}
      {!items && !error ? <Loading /> : null}
      {items && items.length === 0 ? <Empty title="Nenhum convite emitido" /> : null}
      {items && items.length > 0 ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>E-mail</th>
                <th>Papel</th>
                <th>Situação</th>
                <th>Validade</th>
                <th aria-label="Ações" />
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td>{i.email}</td>
                  <td>{ROLE_LABEL[i.role]}</td>
                  <td>
                    <span className={`badge badge-${i.status.toLowerCase()}`}>{INVITE_STATUS[i.status]}</span>
                  </td>
                  <td>{formatDateTime(i.expiresAt)}</td>
                  <td className="actions">
                    {i.status === "PENDING" ? (
                      <Button variant="ghost" onClick={() => void revoke(i.id)}>
                        Revogar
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
  );
}
