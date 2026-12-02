import { useState, type FormEvent } from "react";
import { Navigate, useLocation } from "react-router";
import { APP_NAME } from "../branding";
import { Alert, Button, Field } from "../components/ui";
import { useAuth } from "../services/auth";

export function LoginPage() {
  const { me, login } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (me) {
    const from = (location.state as { from?: string } | null)?.from;
    return <Navigate to={from && from !== "/login" ? from : "/dashboard"} replace />;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email, password);
    } catch (err) {
      setError((err as Error).message);
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={onSubmit} noValidate>
        <img src="/favicon.svg" alt="" width="44" height="44" />
        <h1>{APP_NAME}</h1>
        <p className="muted">Central de vendas e expedição</p>
        {error ? <Alert>{error}</Alert> : null}
        <Field
          id="email"
          label="E-mail"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          id="password"
          label="Senha"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button type="submit" loading={busy} disabled={!email || !password}>
          Entrar
        </Button>
        <p className="muted small">Acesso por convite. Peça ao administrador da sua organização.</p>
      </form>
    </div>
  );
}
