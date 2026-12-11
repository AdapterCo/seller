import { zodResolver } from "@hookform/resolvers/zod";
import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link, Navigate, useLocation } from "react-router";
import { z } from "zod";
import { ErrorState } from "../../components/shared";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/form";
import { useAuth } from "../../services/auth";
import { usePublicInfo } from "../legal/info";
import { AuthPage } from "./AuthPage";

const schema = z.object({ email: z.email("Informe um e-mail válido."), password: z.string().min(1, "Informe a senha.") });

export default function Login() {
  const { me, login } = useAuth();
  const location = useLocation();
  const info = usePublicInfo();
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, resetField, formState } = useForm({ resolver: zodResolver(schema), defaultValues: { email: "", password: "" } });

  if (me) {
    const from = (location.state as { from?: string } | null)?.from;
    return <Navigate to={from ?? "/"} replace />;
  }

  const submit = handleSubmit(async ({ email, password }) => {
    setError(null);
    try {
      await login(email, password);
    } catch (err) {
      setError(err);
      resetField("password");
    }
  });

  const Icon = visible ? EyeOff : Eye;
  return (
    <AuthPage>
      <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
        <h1 className="text-xl font-bold">Entrar</h1>
        {error ? <ErrorState error={error} /> : null}
        <Field label="E-mail" type="email" autoComplete="username" required error={formState.errors.email?.message} {...register("email")} />
        <Field label="Senha" type={visible ? "text" : "password"} autoComplete="current-password" required error={formState.errors.password?.message} {...register("password")}>
          <button type="button" aria-label={visible ? "Ocultar senha" : "Mostrar senha"} aria-pressed={visible} onClick={() => setVisible(!visible)} className="absolute inset-y-0 right-0 grid w-11 place-items-center text-muted hover:text-text">
            <Icon className="size-[18px]" aria-hidden />
          </button>
        </Field>
        <Button type="submit" loading={formState.isSubmitting}>
          Entrar
        </Button>
        <p className="text-xs text-muted">Se esqueceu a senha, peça um link de nova senha ao administrador.</p>
        {info.data?.signupEnabled ? (
          <p className="text-center text-sm text-muted">
            Sua empresa ainda não usa o sistema?{" "}
            <Link to="/cadastro" className="text-primary underline">
              Criar conta
            </Link>
          </p>
        ) : null}
      </form>
    </AuthPage>
  );
}
