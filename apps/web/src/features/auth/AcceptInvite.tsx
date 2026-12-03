import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { useNavigate } from "react-router";
import { z } from "zod";
import { ErrorState, Skeleton } from "../../components/shared";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/form";
import { api, ROLE_LABEL, type Me, type Role } from "../../services/api";
import { useAuth } from "../../services/auth";
import { AuthPage } from "./AuthPage";

interface Preview {
  tenantName: string;
  email: string;
  role: Role;
  expiresAt: string;
  userExists: boolean;
}

const existing = z.object({ name: z.string(), password: z.string().min(1, "Informe sua senha."), confirm: z.string() });
const created = z
  .object({ name: z.string().trim().min(2, "Informe seu nome."), password: z.string().min(12, "Use pelo menos 12 caracteres."), confirm: z.string() })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "As senhas não conferem." });

export default function AcceptInvite() {
  // O token chega no fragmento (#token=...), que não é enviado a servidores nem a proxies.
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("token"));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<unknown>(token ? null : new Error("Link de convite incompleto."));

  useEffect(() => {
    if (!token) return;
    // Tira o token da barra de endereço e do histórico.
    window.history.replaceState(null, "", window.location.pathname);
    api<Preview>("POST", "/invites/preview", { body: { token }, silent401: true })
      .then(setPreview)
      .catch(setError);
  }, [token]);

  return (
    <AuthPage>
      <h1 className="mb-3 text-xl font-bold">Aceitar convite</h1>
      {error ? <ErrorState error={error} /> : preview ? <Form token={token!} preview={preview} /> : <Skeleton className="h-40" />}
    </AuthPage>
  );
}

function Form({ token, preview }: { token: string; preview: Preview }) {
  const { setMe } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, formState } = useForm({
    resolver: zodResolver(preview.userExists ? existing : created),
    defaultValues: { name: "", password: "", confirm: "" },
  });
  const { errors } = formState;

  const submit = handleSubmit(async ({ name, password }) => {
    setError(null);
    try {
      setMe(await api<Me>("POST", "/invites/accept", { body: { token, password, ...(preview.userExists ? {} : { name }) }, silent401: true }));
      navigate("/", { replace: true });
    } catch (err) {
      setError(err);
    }
  });

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
      <div>
        <p>
          Você foi convidado(a) para <strong>{preview.tenantName}</strong> como <strong>{ROLE_LABEL[preview.role]}</strong>.
        </p>
        <p className="text-[13px] text-muted">{preview.email}</p>
      </div>
      {error ? <ErrorState error={error} /> : null}
      {preview.userExists ? (
        <Field label="Sua senha atual" type="password" autoComplete="current-password" required error={errors.password?.message} {...register("password")} />
      ) : (
        <>
          <Field label="Seu nome" autoComplete="name" required error={errors.name?.message} {...register("name")} />
          <Field label="Crie uma senha" type="password" autoComplete="new-password" hint="Pelo menos 12 caracteres, sem conter seu e-mail." required error={errors.password?.message} {...register("password")} />
          <Field label="Repita a senha" type="password" autoComplete="new-password" required error={errors.confirm?.message} {...register("confirm")} />
        </>
      )}
      <Button type="submit" loading={formState.isSubmitting}>
        Aceitar convite
      </Button>
    </form>
  );
}
