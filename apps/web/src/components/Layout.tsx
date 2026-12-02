import { useState } from "react";
import { NavLink, Outlet } from "react-router";
import { APP_NAME } from "../branding";
import { ROLE_LABEL } from "../services/api";
import { useAuth } from "../services/auth";

/** Navegação na ordem da especificação (§13). Somente módulos implementados; sem itens sem funcionamento. */
const NAV = [
  { to: "/dashboard", label: "Dashboard", permission: "sales:read" },
  { to: "/vendas", label: "Vendas", permission: "sales:read" },
  { to: "/expedicao", label: "Expedição", permission: "sales:read" },
  { to: "/lotes", label: "Lotes", permission: "sales:read" },
  { to: "/relatorios", label: "Relatórios", permission: "sales:read" },
  { to: "/contas", label: "Contas", permission: "sales:read" },
  { to: "/whatsapp", label: "WhatsApp", permission: "shipping:operate" },
  { to: "/agendamentos", label: "Agendamentos", permission: "sales:read" },
  { to: "/configuracoes", label: "Configurações", permission: null },
  { to: "/auditoria", label: "Auditoria", permission: "audit:read" },
] as const;

export function Layout() {
  const { me, logout, switchTenant, can } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  if (!me) return null;

  return (
    <div className="shell">
      <header className="topbar">
        <button className="btn btn-ghost nav-toggle" aria-expanded={menuOpen} aria-controls="sidebar" onClick={() => setMenuOpen((v) => !v)}>
          Menu
        </button>
        <span className="brand">{APP_NAME}</span>
        <div className="topbar-right">
          {me.memberships.length > 1 ? (
            <select
              aria-label="Organização ativa"
              value={me.tenant.id}
              disabled={switching}
              onChange={async (e) => {
                setSwitching(true);
                try {
                  await switchTenant(e.target.value);
                } finally {
                  setSwitching(false);
                }
              }}
            >
              {me.memberships.map((m) => (
                <option key={m.tenantId} value={m.tenantId}>
                  {m.tenantName}
                </option>
              ))}
            </select>
          ) : (
            <span className="tenant-name">{me.tenant.name}</span>
          )}
          <span className="user-chip" title={me.user.email}>
            {me.user.name} · {ROLE_LABEL[me.role]}
          </span>
          <button className="btn btn-secondary" onClick={() => void logout()}>
            Sair
          </button>
        </div>
      </header>
      <nav id="sidebar" className={`sidebar ${menuOpen ? "open" : ""}`} aria-label="Navegação principal">
        {NAV.filter((item) => !item.permission || can(item.permission)).map((item) => (
          <NavLink key={item.to} to={item.to} onClick={() => setMenuOpen(false)}>
            {item.label}
          </NavLink>
        ))}
      </nav>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
