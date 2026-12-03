import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { ErrorState } from "../../components/shared";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/form";

const base = z.object({ current: z.string(), password: z.string().min(12, "Use pelo menos 12 caracteres."), confirm: z.string() });
const same = <S extends typeof base>(s: S) => s.refine((v) => v.password === v.confirm, { path: ["confirm"], message: "As senhas não conferem." });

/** Formulário de nova senha: com a senha atual (conta) ou sem ela (link de recuperação). */
export function NewPasswordForm({ askCurrent = false, onSave }: { askCurrent?: boolean; onSave(v: { current: string; password: string }): Promise<void> }) {
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, reset, formState } = useForm({
    resolver: zodResolver(same(askCurrent ? base.extend({ current: z.string().min(1, "Informe a senha atual.") }) : base)),
    defaultValues: { current: "", password: "", confirm: "" },
  });
  const { errors } = formState;
  const submit = handleSubmit(async (v) => {
    setError(null);
    try {
      await onSave(v);
      reset();
    } catch (err) {
      setError(err);
    }
  });
  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
      {error ? <ErrorState error={error} /> : null}
      {askCurrent ? <Field label="Senha atual" type="password" autoComplete="current-password" required error={errors.current?.message} {...register("current")} /> : null}
      <Field label="Nova senha" type="password" autoComplete="new-password" hint="Pelo menos 12 caracteres, sem conter seu e-mail." required error={errors.password?.message} {...register("password")} />
      <Field label="Repita a nova senha" type="password" autoComplete="new-password" required error={errors.confirm?.message} {...register("confirm")} />
      <div>
        <Button type="submit" loading={formState.isSubmitting}>
          Salvar nova senha
        </Button>
      </div>
    </form>
  );
}
