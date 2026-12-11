import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link, Navigate, useNavigate } from "react-router";
import { z } from "zod";
import { ErrorState, Skeleton } from "../../components/shared";
import { Button, buttonVariants } from "../../components/ui/button";
import { CheckField, Field } from "../../components/ui/form";
import { api, type Me } from "../../services/api";
import { useAuth } from "../../services/auth";
import { usePublicInfo } from "../legal/info";
import { AuthPage } from "./AuthPage";

const schema = z
  .object({
    company: z.string().trim().min(2, "Informe o nome da empresa."),
    name: z.string().trim().min(2, "Informe seu nome."),
    email: z.email("Informe um e-mail válido."),
    password: z.string().min(12, "Use pelo menos 12 caracteres."),
    confirm: z.string(),
    accept: z.boolean().refine((v) => v, "Para criar a conta, aceite os termos e a política."),
  })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "As senhas não conferem." });

export default function Signup() {
  const { me } = useAuth();
  const info = usePublicInfo();
  if (me) return <Navigate to="/" replace />;
  return (
    <AuthPage>
      <h1 className="mb-1 text-xl font-bold">Criar conta da empresa</h1>
      {info.error ? (
        <ErrorState error={info.error} onRetry={() => void info.refetch()} />
      ) : !info.data ? (
        <Skeleton className="h-80" />
      ) : info.data.signupEnabled ? (
        <Form termsVersion={info.data.termsVersion} />
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted">O cadastro de novas empresas está fechado no momento. Se a sua empresa já usa o sistema, peça um convite ao administrador.</p>
          <Link to="/login" className={buttonVariants({ variant: "secondary" })}>
            Voltar para entrar
          </Link>
        </div>
      )}
    </AuthPage>
  );
}

function Form({ termsVersion }: { termsVersion: string }) {
  const { setMe } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, resetField, formState } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { company: "", name: "", email: "", password: "", confirm: "", accept: false },
  });
  const { errors } = formState;

  const submit = handleSubmit(async ({ company, name, email, password }) => {
    setError(null);
    try {
      setMe(await api<Me>("POST", "/signup", { body: { company, name, email, password, acceptTerms: true, termsVersion }, silent401: true }));
      // Primeiro passo de uma empresa nova: conectar a conta do Mercado Livre.
      navigate("/integracoes", { replace: true });
    } catch (err) {
      setError(err);
      resetField("password");
      resetField("confirm");
    }
  });

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
      <p className="text-sm text-muted">Você será o administrador e poderá convidar sua equipe depois.</p>
      {error ? <ErrorState error={error} /> : null}
      <Field label="Nome da empresa" autoComplete="organization" required error={errors.company?.message} {...register("company")} />
      <Field label="Seu nome" autoComplete="name" required error={errors.name?.message} {...register("name")} />
      <Field label="E-mail" type="email" autoComplete="email" required error={errors.email?.message} {...register("email")} />
      <Field label="Crie uma senha" type="password" autoComplete="new-password" hint="Pelo menos 12 caracteres, sem conter seu e-mail." required error={errors.password?.message} {...register("password")} />
      <Field label="Repita a senha" type="password" autoComplete="new-password" required error={errors.confirm?.message} {...register("confirm")} />
      <div>
        <CheckField
          aria-invalid={!!errors.accept}
          {...register("accept")}
          label={
            <>
              Li e aceito os{" "}
              <Link to="/termos" target="_blank" className="text-primary underline">
                termos de uso
              </Link>{" "}
              e a{" "}
              <Link to="/privacidade" target="_blank" className="text-primary underline">
                política de privacidade
              </Link>
              .
            </>
          }
        />
        {errors.accept ? (
          <p role="alert" className="text-xs text-danger">
            {errors.accept.message}
          </p>
        ) : null}
      </div>
      <Button type="submit" loading={formState.isSubmitting}>
        Criar conta
      </Button>
      <p className="text-center text-sm text-muted">
        Já tem conta?{" "}
        <Link to="/login" className="text-primary underline">
          Entrar
        </Link>
      </p>
    </form>
  );
}
