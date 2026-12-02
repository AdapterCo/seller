import type { ReactNode } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router";
import { Layout } from "./components/Layout";
import { Alert, Button, Loading } from "./components/ui";
import { AcceptInvitePage } from "./pages/AcceptInvite";
import { AccountsPage } from "./pages/Accounts";
import { AuditPage } from "./pages/Audit";
import { BatchDetailPage } from "./pages/BatchDetail";
import { BatchesPage } from "./pages/Batches";
import { DashboardPage } from "./pages/Dashboard";
import { ExpeditionPage } from "./pages/Expedition";
import { LoginPage } from "./pages/Login";
import { ReportsPage } from "./pages/Reports";
import { SalesPage } from "./pages/Sales";
import { SchedulesPage } from "./pages/Schedules";
import { WhatsAppPage } from "./pages/WhatsApp";
import { SettingsPage } from "./pages/Settings";
import { useAuth } from "./services/auth";

function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading, error, refresh } = useAuth();
  const location = useLocation();
  if (loading && !me) return <Loading label="Verificando sessão…" />;
  if (error && !me)
    return (
      <div className="auth-page">
        <div className="auth-card">
          <Alert>{error}</Alert>
          <Button onClick={() => void refresh()}>Tentar novamente</Button>
        </div>
      </div>
    );
  if (!me) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}

function RequirePermission({ permission, children }: { permission: string; children: ReactNode }) {
  const { can } = useAuth();
  if (!can(permission))
    return (
      <div className="page">
        <Alert>Seu papel nesta organização não permite acessar esta página.</Alert>
      </div>
    );
  return <>{children}</>;
}

function NotFound() {
  return (
    <div className="page">
      <h1>Página não encontrada</h1>
      <Link to="/">Voltar ao início</Link>
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/convite" element={<AcceptInvitePage />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/vendas" element={<SalesPage />} />
        <Route path="/expedicao" element={<ExpeditionPage />} />
        <Route path="/lotes" element={<BatchesPage />} />
        <Route path="/lotes/:batchId" element={<BatchDetailPage />} />
        <Route path="/relatorios" element={<ReportsPage />} />
        <Route path="/contas" element={<AccountsPage />} />
        <Route
          path="/whatsapp"
          element={
            <RequirePermission permission="shipping:operate">
              <WhatsAppPage />
            </RequirePermission>
          }
        />
        <Route path="/agendamentos" element={<SchedulesPage />} />
        <Route path="/configuracoes" element={<SettingsPage />} />
        <Route
          path="/auditoria"
          element={
            <RequirePermission permission="audit:read">
              <AuditPage />
            </RequirePermission>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
