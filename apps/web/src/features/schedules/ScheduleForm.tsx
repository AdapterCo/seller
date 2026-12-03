import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { Alert, ErrorState } from "../../components/shared";
import { Button } from "../../components/ui/button";
import { CheckField, Field, Fieldset, SelectField } from "../../components/ui/form";
import { useToast } from "../../components/ui/toast";
import { accountName, useAccounts, useGet, useRefresh } from "../../hooks/queries";
import { api, type Recipient, type Schedule } from "../../services/api";
import { useAuth } from "../../services/auth";
import { DAYS, describeRule } from "./rule";

const schema = z
  .object({
    name: z.string().trim().min(2, "Informe um nome.").max(120),
    accountId: z.string(),
    times: z.array(z.string()).min(1, "Informe pelo menos um horário.").max(12, "Use no máximo 12 horários."),
    weekdays: z.array(z.number()).min(1, "Escolha pelo menos um dia."),
    generateLabels: z.boolean(),
    sendDocuments: z.boolean(),
    sendWhenEmpty: z.boolean(),
    recipientIds: z.array(z.string()),
  })
  .refine((v) => !v.sendDocuments || v.generateLabels, { path: ["sendDocuments"], message: "Para enviar os PDFs, ligue também “Gerar lote de etiquetas”." })
  .refine((v) => !v.sendDocuments || v.recipientIds.length > 0, { path: ["recipientIds"], message: "Escolha quem recebe os PDFs." });

type Values = z.infer<typeof schema>;
const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

export function ScheduleForm({ schedule, onDone }: { schedule: Schedule | null; onDone(): void }) {
  const { me } = useAuth();
  const refresh = useRefresh();
  const toast = useToast();
  const accounts = useAccounts();
  const recipients = useGet<{ items: Recipient[] }>("/recipients");
  const [error, setError] = useState<unknown>(null);
  const [time, setTime] = useState("");
  const { register, control, handleSubmit, watch, formState } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: schedule
      ? { ...schedule, accountId: schedule.accountId ?? "" }
      : { name: "", accountId: "", times: [], weekdays: [1, 2, 3, 4, 5], generateLabels: false, sendDocuments: false, sendWhenEmpty: false, recipientIds: [] },
  });
  const { errors } = formState;
  const values = watch();
  const usable = recipients.data?.items.filter((r) => r.status !== "DISABLED" || values.recipientIds.includes(r.id)) ?? [];

  const submit = handleSubmit(async ({ accountId, ...v }) => {
    setError(null);
    const body = { ...v, accountId: accountId || null };
    try {
      if (schedule) await api("PATCH", `/schedules/${schedule.id}`, { body });
      else await api("POST", "/schedules", { body });
      await refresh("/schedules");
      toast(schedule ? "Agendamento salvo." : "Agendamento criado, desativado. Ative quando estiver pronto.");
      onDone();
    } catch (err) {
      setError(err);
    }
  });

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-5">
      {error ? <ErrorState error={error} /> : null}
      <Field label="Nome" placeholder="Resumo da manhã" required error={errors.name?.message} {...register("name")} />
      <SelectField label="Conta" {...register("accountId")}>
        <option value="">Todas as contas ativas</option>
        {accounts.data?.items.map((a) => (
          <option key={a.id} value={a.id}>
            {accountName(a)}
          </option>
        ))}
      </SelectField>

      <Controller
        control={control}
        name="weekdays"
        render={({ field }) => (
          <Fieldset legend="Dias">
            <div className="flex flex-wrap gap-x-5">
              {DAYS.map((d, i) => (
                <CheckField key={d} label={d} checked={field.value.includes(i + 1)} onChange={() => field.onChange(toggle(field.value, i + 1).sort())} />
              ))}
            </div>
            {errors.weekdays ? <FieldError text={errors.weekdays.message} /> : null}
          </Fieldset>
        )}
      />

      <Controller
        control={control}
        name="times"
        render={({ field }) => {
          const add = () => {
            if (!time) return;
            field.onChange([...new Set([...field.value, time])].sort());
            setTime("");
          };
          return (
            <Fieldset legend={`Horários, no fuso ${me?.tenant.timezone}`}>
              {field.value.length > 0 ? (
                <ul className="mb-2 flex flex-wrap gap-2">
                  {field.value.map((t) => (
                    <li key={t} className="inline-flex items-center rounded-lg bg-subtle pl-3 font-medium tabular-nums">
                      {t}
                      <button type="button" aria-label={`Remover horário ${t}`} onClick={() => field.onChange(field.value.filter((x) => x !== t))} className="grid size-10 place-items-center rounded-lg hover:bg-border max-md:size-11">
                        <X className="size-4" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex items-end gap-2">
                <Field
                  label="Novo horário"
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      add();
                    }
                  }}
                />
                <Button variant="secondary" disabled={!time} onClick={add}>
                  <Plus className="size-4" aria-hidden />
                  Adicionar
                </Button>
              </div>
              {errors.times ? <FieldError text={errors.times.message} /> : null}
            </Fieldset>
          );
        }}
      />

      <Fieldset legend="O que fazer">
        <CheckField label="Enviar resumo de vendas" hint="Sempre incluído." checked disabled readOnly />
        <CheckField label="Gerar lote de etiquetas e lista de separação" hint="Usa os envios disponíveis na hora da execução." {...register("generateLabels")} />
        <CheckField label="Enviar os PDFs do lote" hint="Etiquetas só vão para quem tem essa permissão." {...register("sendDocuments")} />
        {errors.sendDocuments ? <FieldError text={errors.sendDocuments.message} /> : null}
        <CheckField label="Enviar o resumo mesmo sem novidades" {...register("sendWhenEmpty")} />
      </Fieldset>

      <Controller
        control={control}
        name="recipientIds"
        render={({ field }) => (
          <Fieldset legend="Quem recebe">
            {recipients.error ? <ErrorState error={recipients.error} onRetry={() => void recipients.refetch()} /> : null}
            {recipients.data && usable.length === 0 ? <p className="text-[13px] text-muted">Nenhum destinatário. Cadastre na tela WhatsApp.</p> : null}
            {usable.map((r) => (
              <CheckField
                key={r.id}
                label={r.name}
                hint={r.status === "VERIFIED" ? (r.canReceiveLabels ? "Pode receber etiquetas" : "Não recebe etiquetas") : "Só recebe depois de verificado"}
                checked={field.value.includes(r.id)}
                onChange={() => field.onChange(toggle(field.value, r.id))}
              />
            ))}
            {errors.recipientIds ? <FieldError text={errors.recipientIds.message} /> : null}
          </Fieldset>
        )}
      />

      <Alert tone="info" className="mb-0">
        {values.times.length && values.weekdays.length ? describeRule(values.weekdays, values.times, me?.tenant.timezone) : "Escolha dias e horários para ver a regra."} Salvar não dispara nada.
      </Alert>
      <div className="flex justify-end">
        <Button type="submit" loading={formState.isSubmitting}>
          {schedule ? "Salvar" : "Criar agendamento"}
        </Button>
      </div>
    </form>
  );
}

const FieldError = ({ text }: { text?: string }) => (
  <p role="alert" className="mt-1 text-xs font-medium text-danger">
    {text}
  </p>
);
