import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Empty, Loading, formatDateTime } from "../components/ui";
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
};

export function AuditPage() {
  const { me } = useAuth();
  const [items, setItems] = useState<AuditItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async (after?: string) => {
    const qs = new URLSearchParams({ limit: "50", ...(after ? { cursor: after } : {}) });
    const page = await api<{ items: AuditItem[]; nextCursor: string | null }>("GET", `/audit?${qs}`);
    setItems((prev) => (after && prev ? [...prev, ...page.items] : page.items));
    setCursor(page.nextCursor);
  }, []);

  useEffect(() => {
    load().catch((err: Error) => setError(err.message));
  }, [load]);

  return (
    <div className="page">
      <h1>Auditoria</h1>
      <Card>
        {error ? <Alert>{error}</Alert> : null}
        {!items && !error ? <Loading /> : null}
        {items && items.length === 0 ? <Empty title="Nenhum evento registrado" /> : null}
        {items && items.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Evento</th>
                  <th>Usuário</th>
                  <th>IP</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id}>
                    <td>{formatDateTime(i.createdAt, me?.tenant.timezone)}</td>
                    <td>{ACTION_LABEL[i.action] ?? i.action}</td>
                    <td>{i.actorName ?? (i.actorUserId ? "Usuário externo à organização" : "Sistema")}</td>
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
