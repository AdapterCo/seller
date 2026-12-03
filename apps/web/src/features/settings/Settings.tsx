import { zodResolver } from "@hookform/resolvers/zod";
import { ScrollText, Users as UsersIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";
import { useTheme, type Theme } from "../../app/theme";
import { Card, ErrorState, PageHeader } from "../../components/shared";
import { Button } from "../../components/ui/button";
import { Field, SelectField } from "../../components/ui/form";
import { useToast } from "../../components/ui/toast";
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
          <Card title="Definido no servidor">
            <p className="text-muted">O intervalo de sincronização, o prazo de guarda dos PDFs e os dias da importação inicial são definidos na instalação e não mudam por esta tela.</p>
          </Card>
        </div>
      </div>
    </>
  );
}
