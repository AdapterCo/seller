import { SearchX, ShieldX } from "lucide-react";
import { lazy, Suspense, type ReactNode } from "react";
import { Link, Navigate, Outlet, Route, Routes, useLocation } from "react-router";
import { AppShell } from "../components/layout/AppShell";
import { EmptyState, ErrorState, PageSkeleton } from "../components/shared";
import { buttonVariants } from "../components/ui/button";
import { AuthPage } from "../features/auth/AuthPage";
import { useAuth } from "../services/auth";

const Login = lazy(() => import("../features/auth/Login"));
const AcceptInvite = lazy(() => import("../features/auth/AcceptInvite"));
const ResetPassword = lazy(() => import("../features/auth/ResetPassword"));
const MyAccount = lazy(() => import("../features/auth/MyAccount"));
const Signup = lazy(() => import("../features/auth/Signup"));
const Terms = lazy(() => import("../features/legal/Terms"));
const Privacy = lazy(() => import("../features/legal/Privacy"));
const Landing = lazy(() => import("../features/landing/Landing"));
const Dashboard = lazy(() => import("../features/dashboard/Dashboard"));
const Orders = lazy(() => import("../features/orders/Orders"));
const OrderPage = lazy(() => import("../features/orders/OrderDetail"));
const Expedition = lazy(() => import("../features/shipping/Expedition"));
const Batches = lazy(() => import("../features/batches/Batches"));
const BatchDetail = lazy(() => import("../features/batches/BatchDetail"));
const Picking = lazy(() => import("../features/picking/Picking"));
const Reports = lazy(() => import("../features/reports/Reports"));
const Accounts = lazy(() => import("../features/accounts/Accounts"));
const WhatsApp = lazy(() => import("../features/whatsapp/WhatsApp"));
const Schedules = lazy(() => import("../features/schedules/Schedules"));
const Settings = lazy(() => import("../features/settings/Settings"));
const Users = lazy(() => import("../features/users/Users"));
const Audit = lazy(() => import("../features/audit/Audit"));

function Protected() {
  const { me, loading, error, refresh } = useAuth();
  const location = useLocation();
  if (loading && !me)
    return (
      <div className="p-6">
        <PageSkeleton />
      </div>
    );
  if (error && !me)
    return (
      <AuthPage>
        <ErrorState error={new Error(error)} onRetry={() => void refresh()} />
      </AuthPage>
    );
  if (!me) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  // A chave descarta conta escolhida e estado das telas ao trocar de organização.
  return <AppShell key={me.tenant.id} />;
}

function Message({ title, children, icon }: { title: string; children: ReactNode; icon: typeof SearchX }) {
  return (
    <EmptyState
      icon={icon}
      title={title}
      action={
        <Link to="/" className={buttonVariants({ variant: "secondary", className: "mt-2" })}>
          Ir para o início
        </Link>
      }
    >
      {children}
    </EmptyState>
  );
}

function Guard({ permission }: { permission: string }) {
  const { can } = useAuth();
  if (can(permission)) return <Outlet />;
  return (
    <Message title="Acesso não permitido" icon={ShieldX}>
      Seu papel nesta organização não permite abrir esta página. Fale com o administrador.
    </Message>
  );
}

/** Endereços antigos continuam funcionando; a query é mantida (retorno do OAuth). */
function Moved({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={to + search} replace />;
}

export function App() {
  return (
    <Suspense fallback={null}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/convite" element={<AcceptInvite />} />
        <Route path="/nova-senha" element={<ResetPassword />} />
        <Route path="/cadastro" element={<Signup />} />
        <Route path="/termos" element={<Terms />} />
        <Route path="/privacidade" element={<Privacy />} />
        <Route path="/apresentacao" element={<Landing />} />
        <Route element={<Protected />}>
          <Route path="/conta" element={<MyAccount />} />
          <Route element={<Guard permission="sales:read" />}>
            <Route index element={<Dashboard />} />
            <Route path="/pedidos" element={<Orders />} />
            <Route path="/pedidos/:orderId" element={<OrderPage />} />
            <Route path="/relatorios" element={<Reports />} />
            <Route path="/integracoes" element={<Accounts />} />
          </Route>
          <Route element={<Guard permission="shipping:operate" />}>
            <Route path="/expedicao" element={<Expedition />} />
            <Route path="/lotes" element={<Batches />} />
            <Route path="/lotes/:batchId" element={<BatchDetail />} />
            <Route path="/separacao" element={<Picking />} />
            <Route path="/whatsapp" element={<WhatsApp />} />
            <Route path="/agendamentos" element={<Schedules />} />
          </Route>
          <Route element={<Guard permission="org:manage" />}>
            <Route path="/configuracoes" element={<Settings />} />
          </Route>
          <Route element={<Guard permission="members:manage" />}>
            <Route path="/configuracoes/usuarios" element={<Users />} />
          </Route>
          <Route element={<Guard permission="audit:read" />}>
            <Route path="/configuracoes/auditoria" element={<Audit />} />
          </Route>
          <Route path="/dashboard" element={<Moved to="/" />} />
          <Route path="/vendas" element={<Moved to="/pedidos" />} />
          <Route path="/contas" element={<Moved to="/integracoes" />} />
          <Route path="/auditoria" element={<Moved to="/configuracoes/auditoria" />} />
          <Route
            path="*"
            element={
              <Message title="Página não encontrada" icon={SearchX}>
                O endereço não existe ou mudou.
              </Message>
            }
          />
        </Route>
      </Routes>
    </Suspense>
  );
}
