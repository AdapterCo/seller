import { zodResolver } from "@hookform/resolvers/zod";
import { ScrollText, Users as UsersIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";
import { useTheme, type Theme } from "../../app/theme";
import { Card, ErrorState, PageHeader, Skeleton } from "../../components/shared";
import { Button } from "../../components/ui/button";
import { Field, SelectField } from "../../components/ui/form";
import { useToast } from "../../components/ui/toast";
import { useGet, useRefresh } from "../../hooks/queries";
import { api } from "../../services/api";
import { useAuth } from "../../services/auth";

const ZONES = Intl.supportedValuesOf("timeZone").filter((tz) => tz.startsWith("America/"));
const schema = z.object({ name: z.string().trim().min(2, "Informe o nome da organização."), timezone: z.string() });

export default function Settings() {
  const { me, can, refresh } = useAuth();
  const { theme, setTheme } = useTheme();
  const toast = useToast();
  const tenant = me!.tenant;
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, formState } = useForm({ resolver: zodResolver(schema), defaultValues: { name: tenant.name, timezone: tenant.timezone } });
  const submit = handleSubmit(async (body) => {
    setError(null);
    try {
      await api("PATCH", "/tenant", { body });
      await refresh();
      toast("Organização salva.");
    } catch (err) {
      setError(err);
    }
  });
  const zones = ZONES.includes(tenant.timezone) ? ZONES : [tenant.timezone, ...ZONES];
  const links = [
    { to: "/configuracoes/usuarios", icon: UsersIcon, title: "Usuários", text: "Membros, papéis e convites", show: can("members:manage") },
    { to: "/configuracoes/auditoria", icon: ScrollText, title: "Auditoria", text: "Quem fez o quê e quando", show: can("audit:read") },
  ].filter((l) => l.show);

  return (
    <>
      <PageHeader title="Configurações" />
      <div className="grid items-start grid-cols-1 gap-x-5 lg:grid-cols-2">
        <Card title="Organização">
          <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
            {error ? <ErrorState error={error} /> : null}
            <Field label="Nome" required error={formState.errors.name?.message} {...register("name")} />
            <SelectField label="Fuso horário" hint="Vale para relatórios, filtros de data e agendamentos." {...register("timezone")}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </SelectField>
            <Field label="Moeda" value={tenant.currency} disabled readOnly />
            <div>
              <Button type="submit" loading={formState.isSubmitting}>
                Salvar
              </Button>
            </div>
          </form>
        </Card>
        <div>
          <Card flush>
            <ul className="divide-y divide-border">
              {links.map(({ to, icon: Icon, title, text }) => (
                <li key={to}>
                  <Link to={to} className="flex items-center gap-4 px-5 py-4 hover:bg-subtle">
                    <Icon className="size-5 flex-none text-muted" aria-hidden />
                    <span>
                      <span className="block font-semibold">{title}</span>
                      <span className="text-[13px] text-muted">{text}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Aparência" description="Vale só neste navegador.">
            <SelectField label="Tema" value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
              <option value="system">Igual ao aparelho</option>
              <option value="light">Claro</option>
              <option value="dark">Escuro</option>
            </SelectField>
          </Card>
          <Operation />
        </div>
      </div>
    </>
  );
}

interface OperationSettings {
  pollIntervalSeconds: number;
  fileRetentionDays: number;
  initialImportDays: number;
}
const whole = (min: number, max: number) => {
  const message = `Use um número inteiro de ${min} a ${max}.`;
  return z.number(message).int(message).min(min, message).max(max, message);
};
const operationSchema = z.object({ pollIntervalMinutes: whole(1, 60), fileRetentionDays: whole(1, 90), initialImportDays: whole(1, 60) });

function Operation() {
  const { data, error, refetch } = useGet<OperationSettings>("/tenant/settings");
  return (
    <Card title="Operação" description="Vale para toda a organização.">
      {error && !data ? <ErrorState error={error} onRetry={() => void refetch()} /> : data ? <OperationForm settings={data} /> : <Skeleton className="h-48" />}
    </Card>
  );
}

function OperationForm({ settings }: { settings: OperationSettings }) {
  const refresh = useRefresh();
  const toast = useToast();
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, formState } = useForm({
    resolver: zodResolver(operationSchema),
    defaultValues: { pollIntervalMinutes: Math.round(settings.pollIntervalSeconds / 60), fileRetentionDays: settings.fileRetentionDays, initialImportDays: settings.initialImportDays },
  });
  const { errors } = formState;
  const submit = handleSubmit(async ({ pollIntervalMinutes, ...rest }) => {
    setError(null);
    try {
      await api("PATCH", "/tenant/settings", { body: { ...rest, pollIntervalSeconds: pollIntervalMinutes * 60 } });
      await refresh("/tenant/settings");
      toast("Operação salva.");
    } catch (err) {
      setError(err);
    }
  });
  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
      {error ? <ErrorState error={error} /> : null}
      <Field label="Buscar vendas a cada (minutos)" type="number" min={1} max={60} required error={errors.pollIntervalMinutes?.message} {...register("pollIntervalMinutes", { valueAsNumber: true })} />
      <Field label="Guardar arquivos por (dias)" type="number" min={1} max={90} hint="Vale para os próximos arquivos. Os que já existem mantêm o prazo." required error={errors.fileRetentionDays?.message} {...register("fileRetentionDays", { valueAsNumber: true })} />
      <Field label="Primeira importação (dias)" type="number" min={1} max={60} hint="Vale só para contas que ainda não fizeram a primeira importação." required error={errors.initialImportDays?.message} {...register("initialImportDays", { valueAsNumber: true })} />
      <div>
        <Button type="submit" loading={formState.isSubmitting}>
          Salvar operação
        </Button>
      </div>
    </form>
  );
}
