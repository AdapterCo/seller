import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { APP_NAME } from "../branding";
import { Alert, Button, Field, Loading } from "../components/ui";
import { api, ROLE_LABEL, type Me, type Role } from "../services/api";
import { useAuth } from "../services/auth";

interface Preview {
  tenantName: string;
  email: string;
  role: Role;
  expiresAt: string;
  userExists: boolean;
}

/** Token chega no fragmento (#token=...), que não é enviado a servidores/proxies. */
function readToken(): string | null {
  const params = new URLSearchParams(window.location.hash.slice(1));
  return params.get("token");
}

export function AcceptInvitePage() {
  const { setMe } = useAuth();
  const navigate = useNavigate();
  const [token] = useState(readToken);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(token ? null : "Link de convite incompleto.");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    // Remove o token da barra de endereço/histórico.
    window.history.replaceState(null, "", window.location.pathname);
    api<Preview>("POST", "/invites/preview", { body: { token }, silent401: true })
      .then(setPreview)
      .catch((err: Error) => setLoadError(err.message));
  }, [token]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!preview?.userExists && password !== confirm) {
      setError("As senhas não conferem.");
      return;
    }
    setBusy(true);
    try {
      const me = await api<Me>("POST", "/invites/accept", {
        body: { token, password, ...(preview?.userExists ? {} : { name }) },
        silent401: true,
      });
      setMe(me);
      navigate("/dashboard", { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <img src="/favicon.svg" alt="" width="44" height="44" />
        <h1>{APP_NAME}</h1>
        {loadError ? (
          <Alert>{loadError}</Alert>
        ) : !preview ? (
          <Loading label="Validando convite…" />
        ) : (
          <form onSubmit={onSubmit} noValidate>
            <p>
              Você foi convidado(a) para <strong>{preview.tenantName}</strong> como <strong>{ROLE_LABEL[preview.role]}</strong>.
            </p>
            <p className="muted small">E-mail: {preview.email}</p>
            {error ? <Alert>{error}</Alert> : null}
            {preview.userExists ? (
              <Field
                id="password"
                label="Sua senha atual"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            ) : (
              <>
                <Field id="name" label="Seu nome" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />
                <Field
                  id="password"
                  label="Crie uma senha"
                  type="password"
                  autoComplete="new-password"
                  hint="Mínimo de 12 caracteres, sem conter seu e-mail."
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <Field
                  id="confirm"
                  label="Confirme a senha"
                  type="password"
                  autoComplete="new-password"
                  required
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </>
            )}
            <Button type="submit" loading={busy} disabled={!password || (!preview.userExists && (!name || !confirm))}>
              Aceitar convite
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
