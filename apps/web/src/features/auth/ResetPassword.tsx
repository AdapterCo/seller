import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert, ErrorState } from "../../components/shared";
import { buttonVariants } from "../../components/ui/button";
import { api } from "../../services/api";
import { useAuth } from "../../services/auth";
import { AuthPage } from "./AuthPage";
import { NewPasswordForm } from "./NewPassword";

export default function ResetPassword() {
  // O token chega no fragmento (#token=...), que não é enviado a servidores nem a proxies.
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("token"));
  const [done, setDone] = useState(false);
  const { loading, refresh } = useAuth();
  useEffect(() => {
    // Tira o token da barra de endereço e do histórico.
    if (token) window.history.replaceState(null, "", window.location.pathname);
  }, [token]);

  return (
    <AuthPage>
      <h1 className="mb-3 text-xl font-bold">Nova senha</h1>
      {done ? (
        <>
          <Alert tone="success">Senha salva. Entre com ela.</Alert>
          <Link to="/login" className={buttonVariants({ className: "mt-4" })}>
            Entrar
          </Link>
        </>
      ) : !token ? (
        <ErrorState error={new Error("Link incompleto. Abra o link inteiro ou peça outro ao administrador.")} />
      ) : loading ? null : (
        <NewPasswordForm
          onSave={async ({ password }) => {
            await api("POST", "/auth/password-reset", { body: { token, newPassword: password }, silent401: true });
            setDone(true);
            // As sessões da pessoa foram encerradas, inclusive a deste navegador.
            await refresh();
          }}
        />
      )}
    </AuthPage>
  );
}
