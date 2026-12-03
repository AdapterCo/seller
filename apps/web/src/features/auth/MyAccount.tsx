import { Card, PageHeader } from "../../components/shared";
import { useToast } from "../../components/ui/toast";
import { api } from "../../services/api";
import { useAuth } from "../../services/auth";
import { NewPasswordForm } from "./NewPassword";

export default function MyAccount() {
  const { me } = useAuth();
  const toast = useToast();
  return (
    <>
      <PageHeader title="Minha conta" description={`${me!.user.name}, ${me!.user.email}`} />
      <div className="max-w-xl">
        <Card title="Trocar senha" description="Os outros aparelhos conectados com a sua conta saem na hora. Este continua conectado.">
          <NewPasswordForm
            askCurrent
            onSave={async ({ current, password }) => {
              await api("POST", "/auth/password", { body: { currentPassword: current, newPassword: password } });
              toast("Senha alterada.");
            }}
          />
        </Card>
      </div>
    </>
  );
}
