import { useState } from "react";
import { Link, NavLink, Outlet } from "react-router";
import { APP_NAME } from "../branding";
import { ROLE_LABEL } from "../services/api";
import { useAuth } from "../services/auth";

/** Navegação na ordem da especificação (§13). Somente módulos implementados; sem itens sem funcionamento.
 *  Grupos: rotina de venda e envio; canais e automação; administração. */
const NAV = [
  [
    { to: "/dashboard", label: "Dashboard", permission: "sales:read" },
    { to: "/vendas", label: "Vendas", permission: "sales:read" },
    { to: "/expedicao", label: "Expedição", permission: "sales:read" },
    { to: "/lotes", label: "Lotes", permission: "sales:read" },
    { to: "/relatorios", label: "Relatórios", permission: "sales:read" },
  ],
  [
    { to: "/contas", label: "Contas", permission: "sales:read" },
    { to: "/whatsapp", label: "WhatsApp", permission: "shipping:operate" },
    { to: "/agendamentos", label: "Agendamentos", permission: "sales:read" },
  ],
  [
    { to: "/configuracoes", label: "Configurações", permission: null },
    { to: "/auditoria", label: "Auditoria", permission: "audit:read" },
  ],
] as const;

export function Layout() {
  const { me, logout, switchTenant, can } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  if (!me) return null;

  return (
    <div className="shell">
      <a className="skip-link" href="#conteudo">
        Ir para o conteúdo
      </a>
      <header className="sidebar">
        <div className="brand-row">
          <Link to="/" className="brand">
            <img src="/favicon.svg" alt="" width="28" height="28" />
            {APP_NAME}
          </Link>
          <button type="button" className="nav-toggle" aria-expanded={menuOpen} aria-controls="menu" onClick={() => setMenuOpen((v) => !v)}>
            {menuOpen ? "Fechar" : "Menu"}
          </button>
        </div>
        <div id="menu" className={`menu ${menuOpen ? "open" : ""}`}>
          <nav aria-label="Navegação principal">
            {NAV.map((group, i) => (
              <div className="nav-group" key={i}>
                {group
                  .filter((item) => !item.permission || can(item.permission))
                  .map((item) => (
                    <NavLink key={item.to} to={item.to} onClick={() => setMenuOpen(false)}>
                      {item.label}
                    </NavLink>
                  ))}
              </div>
            ))}
          </nav>
          <div className="account-box">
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
              <strong>{me.tenant.name}</strong>
            )}
            <span title={me.user.email}>{me.user.name}</span>
            <span className="account-role">{ROLE_LABEL[me.role]}</span>
            <button type="button" className="sign-out" onClick={() => void logout()}>
              Sair
            </button>
          </div>
        </div>
      </header>
      <main id="conteudo" className="content">
        <Outlet />
      </main>
    </div>
  );
}
