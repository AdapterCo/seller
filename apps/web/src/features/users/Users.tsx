import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Alert, Card, EmptyState, ErrorState, PageHeader, PageSkeleton, StatusBadge } from "../../components/shared";
import { ConfirmDialog } from "../../components/shared/confirm";
import { DataTable, inlineControl, type Column } from "../../components/tables";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { control, Field, SelectField } from "../../components/ui/form";
import { useToast } from "../../components/ui/toast";
import { useGet, useRefresh } from "../../hooks/queries";
import { formatDateTime } from "../../lib/format";
import { inviteStatus } from "../../lib/status";
import { api, ROLE_LABEL, type Invite, type Member, type Role } from "../../services/api";
import { useAuth } from "../../services/auth";

const ROLES: Role[] = ["OWNER", "OPERATOR", "VIEWER"];
const ROLE_HINT: Record<Role, string> = {
  OWNER: "Faz tudo, inclusive contas, usuários e agendamentos.",
  OPERATOR: "Vê vendas, gera lotes, baixa e envia documentos.",
  VIEWER: "Só vê vendas e relatórios. Não acessa etiquetas.",
};
const roleOptions = ROLES.map((r) => (
  <option key={r} value={r}>
    {ROLE_LABEL[r]}
  </option>
));

export default function Users() {
  const [inviting, setInviting] = useState(false);
  return (
    <>
      <PageHeader title="Usuários" description="Quem acessa esta organização e o que pode fazer.">
        <Button onClick={() => setInviting(true)}>Convidar</Button>
      </PageHeader>
      <Members />
      <Invites />
      <Dialog open={inviting} onClose={() => setInviting(false)} title="Convidar pessoa">
        <InviteForm onClose={() => setInviting(false)} />
      </Dialog>
    </>
  );
}

function Members() {
  const { me, refresh: refreshMe } = useAuth();
  const refresh = useRefresh();
  const toast = useToast();
  const { data, error, refetch } = useGet<{ items: Member[] }>("/members");
  const [change, setChange] = useState<{ member: Member; role: Role | null } | null>(null);
  const self = (m: Member) => m.userId === me!.user.id;

  const role = (m: Member) => (
    <select aria-label={`Papel de ${m.name}`} className={inlineControl} value={m.role} onChange={(e) => setChange({ member: m, role: e.target.value as Role })}>
      {roleOptions}
    </select>
  );
  const remove = (m: Member) =>
    self(m) ? null : (
      <Button size="sm" variant="danger" onClick={() => setChange({ member: m, role: null })}>
        Remover
      </Button>
    );
  const columns: Column<Member>[] = [
    {
      id: "name",
      header: "Pessoa",
      cell: ({ row: { original: m } }) => (
        <>
          <span className="font-medium">
            {m.name}
            {self(m) ? " (você)" : ""}
          </span>
          <div className="text-xs text-muted">{m.email}</div>
        </>
      ),
    },
    { id: "role", header: "Papel", cell: ({ row: { original: m } }) => role(m) },
    { id: "since", header: "Desde", cell: ({ row: { original: m } }) => formatDateTime(m.createdAt, me?.tenant.timezone) },
    { id: "actions", header: () => <span className="sr-only">Ações</span>, cell: ({ row: { original: m } }) => <div className="text-right">{remove(m)}</div> },
  ];

  return (
    <Card flush title="Membros">
      <div className="px-5">
        {error && !data ? <ErrorState error={error} onRetry={() => void refetch()} /> : null}
        {!data && !error ? <PageSkeleton metrics={false} /> : null}
      </div>
      {data ? (
        <DataTable
          label="Membros"
          columns={columns}
          data={data.items}
          rowKey={(m) => m.id}
          card={(m) => (
            <>
              <p className="font-semibold">
                {m.name}
                {self(m) ? " (você)" : ""}
              </p>
              <p className="text-[13px] break-all text-muted">{m.email}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {role(m)}
                {remove(m)}
              </div>
            </>
          )}
        />
      ) : null}
      <ConfirmDialog
        open={change !== null}
        onClose={() => setChange(null)}
        title={change?.role ? "Mudar papel" : "Remover membro"}
        confirm={change?.role ? "Mudar papel" : "Remover"}
        danger={!change?.role}
        onConfirm={async () => {
          const { member, role: next } = change!;
          if (next) await api("PATCH", `/members/${member.id}`, { body: { role: next } });
          else await api("DELETE", `/members/${member.id}`);
          await refresh("/members");
          toast(next ? "Papel alterado." : "Membro removido.");
          // O próprio papel pode ter mudado.
          if (self(member)) await refreshMe();
        }}
      >
        {change?.role ? (
          <p>
            {change.member.name} passará a ser {ROLE_LABEL[change.role]}. {ROLE_HINT[change.role]}
          </p>
        ) : (
          <p>{change?.member.name} perde o acesso agora e todas as sessões dessa pessoa são encerradas.</p>
        )}
      </ConfirmDialog>
    </Card>
  );
}

const inviteSchema = z.object({ email: z.email("Informe um e-mail válido."), role: z.enum(["OWNER", "OPERATOR", "VIEWER"]) });

function InviteForm({ onClose }: { onClose(): void }) {
  const refresh = useRefresh();
  const [error, setError] = useState<unknown>(null);
  const [created, setCreated] = useState<{ email: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const { register, handleSubmit, watch, formState } = useForm<z.infer<typeof inviteSchema>>({ resolver: zodResolver(inviteSchema), defaultValues: { email: "", role: "OPERATOR" } });
  const submit = handleSubmit(async (body) => {
    setError(null);
    try {
      const res = await api<{ url: string; invite: Invite }>("POST", "/invites", { body });
      setCreated({ email: res.invite.email, url: res.url });
      await refresh("/invites");
    } catch (err) {
      setError(err);
    }
  });

  if (created)
    return (
      <>
        <Alert tone="success">
          Convite para <strong>{created.email}</strong> criado. Este link aparece só agora e vale uma vez. Envie por um canal seguro.
        </Alert>
        <input readOnly aria-label="Link do convite" className={control} value={created.url} onFocus={(e) => e.target.select()} />
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(created.url).then(() => setCopied(true), setError)}>
            {copied ? "Copiado" : "Copiar link"}
          </Button>
          <Button onClick={onClose}>Concluir</Button>
        </div>
        {error ? <p className="mt-2 text-[13px] text-danger">Não foi possível copiar. Selecione o link e copie.</p> : null}
      </>
    );
  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
      {error ? <ErrorState error={error} /> : null}
      <Field label="E-mail" type="email" required error={formState.errors.email?.message} {...register("email")} />
      <SelectField label="Papel" hint={ROLE_HINT[watch("role")]} {...register("role")}>
        {roleOptions}
      </SelectField>
      <div className="flex justify-end">
        <Button type="submit" loading={formState.isSubmitting}>
          Criar convite
        </Button>
      </div>
    </form>
  );
}

function Invites() {
  const { me } = useAuth();
  const refresh = useRefresh();
  const toast = useToast();
  const { data, error, refetch } = useGet<{ items: Invite[] }>("/invites");
  const [revoking, setRevoking] = useState<Invite | null>(null);
  const tz = me?.tenant.timezone;
  const revoke = (i: Invite) =>
    i.status === "PENDING" ? (
      <Button size="sm" variant="danger" onClick={() => setRevoking(i)}>
        Revogar
      </Button>
    ) : null;
  const columns: Column<Invite>[] = [
    { accessorKey: "email", header: "E-mail" },
    { id: "role", header: "Papel", cell: ({ row: { original: i } }) => ROLE_LABEL[i.role] },
    { id: "status", header: "Situação", cell: ({ row: { original: i } }) => <StatusBadge status={inviteStatus(i.status)} /> },
    { id: "expires", header: "Validade", cell: ({ row: { original: i } }) => formatDateTime(i.expiresAt, tz) },
    { id: "actions", header: () => <span className="sr-only">Ações</span>, cell: ({ row: { original: i } }) => <div className="text-right">{revoke(i)}</div> },
  ];
  return (
    <Card flush title="Convites">
      <div className="px-5">
        {error && !data ? <ErrorState error={error} onRetry={() => void refetch()} /> : null}
        {!data && !error ? <PageSkeleton metrics={false} /> : null}
      </div>
      {data?.items.length === 0 ? <EmptyState title="Nenhum convite criado" /> : null}
      {data && data.items.length > 0 ? (
        <DataTable
          label="Convites"
          columns={columns}
          data={data.items}
          rowKey={(i) => i.id}
          card={(i) => (
            <>
              <p className="font-semibold break-all">{i.email}</p>
              <p className="mb-1 text-[13px] text-muted">
                {ROLE_LABEL[i.role]}, até {formatDateTime(i.expiresAt, tz)}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={inviteStatus(i.status)} />
                {revoke(i)}
              </div>
            </>
          )}
        />
      ) : null}
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title="Revogar convite"
        confirm="Revogar"
        danger
        onConfirm={async () => {
          await api("DELETE", `/invites/${revoking!.id}`);
          await refresh("/invites");
          toast("Convite revogado.");
        }}
      >
        <p>O link enviado para {revoking?.email} deixa de funcionar.</p>
      </ConfirmDialog>
    </Card>
  );
}
