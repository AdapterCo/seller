import {
  Boxes,
  CalendarClock,
  ChartNoAxesCombined,
  ChevronRight,
  CircleAlert,
  ClipboardList,
  House,
  KeyRound,
  Layers,
  LogOut,
  Menu as MenuIcon,
  MessageCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  RefreshCw,
  Settings,
  ShoppingBag,
  type LucideIcon,
} from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { useTheme, type Theme } from "../../app/theme";
import { BrandMark, Wordmark } from "../../branding";
import { AccountContext, accountName, useAccounts, useSelectedAccount } from "../../hooks/queries";
import { formatLag } from "../../lib/format";
import { cn } from "../../lib/utils";
import { ROLE_LABEL } from "../../services/api";
import { useAuth } from "../../services/auth";
import { ErrorState, PageSkeleton } from "../shared";
import { inlineControl } from "../tables";
import { Dialog } from "../ui/dialog";

interface Item {
  to: string;
  label: string;
  icon: LucideIcon;
  permission: string;
}

const GROUPS: { title: string; items: Item[] }[] = [
  {
    title: "Operação",
    items: [
      { to: "/", label: "Visão geral", icon: House, permission: "sales:read" },
      { to: "/pedidos", label: "Pedidos", icon: ShoppingBag, permission: "sales:read" },
      { to: "/expedicao", label: "Expedição", icon: Boxes, permission: "shipping:operate" },
      { to: "/lotes", label: "Lotes", icon: Layers, permission: "shipping:operate" },
      { to: "/separacao", label: "Separação", icon: ClipboardList, permission: "shipping:operate" },
      { to: "/relatorios", label: "Relatórios", icon: ChartNoAxesCombined, permission: "sales:read" },
    ],
  },
  {
    title: "Gerenciamento",
    items: [
      { to: "/whatsapp", label: "WhatsApp", icon: MessageCircle, permission: "shipping:operate" },
      { to: "/agendamentos", label: "Agendamentos", icon: CalendarClock, permission: "shipping:operate" },
      { to: "/integracoes", label: "Integrações", icon: Plug, permission: "sales:read" },
      { to: "/configuracoes", label: "Configurações", icon: Settings, permission: "org:manage" },
    ],
  },
];

const SUBPAGES: Record<string, string> = { "/configuracoes/usuarios": "Usuários", "/configuracoes/auditoria": "Auditoria", "/conta": "Minha conta" };
const SIDEBAR_KEY = "adapter-seller.menu-recolhido";

function Nav({ collapsed, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const { can } = useAuth();
  return (
    <nav aria-label="Navegação principal" className="flex flex-col gap-5 px-3 py-4">
      {GROUPS.map((g) => {
        const items = g.items.filter((i) => can(i.permission));
        return items.length ? (
          <div key={g.title}>
            <p className={cn("mb-1 px-3 text-xs text-slate-400", collapsed && "sr-only")}>{g.title}</p>
            <ul className="flex flex-col gap-0.5">
              {items.map(({ to, label, icon: Icon }) => (
                <li key={to}>
                  <NavLink
                    to={to}
                    end={to === "/"}
                    onClick={onNavigate}
                    title={collapsed ? label : undefined}
                    className={({ isActive }) =>
                      cn(
                        "flex min-h-10 items-center gap-3 rounded-lg px-3 font-medium text-slate-300 transition-colors duration-150 outline-offset-[-2px] hover:bg-white/5 hover:text-white focus-visible:outline-white max-md:min-h-11",
                        isActive && "bg-sidebar-active text-white hover:bg-sidebar-active",
                        collapsed && "justify-center px-0",
                      )
                    }
                  >
                    <Icon className="size-5 flex-none" aria-hidden />
                    <span className={cn(collapsed && "sr-only")}>{label}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ) : null;
      })}
    </nav>
  );
}

function SidebarFooter({ collapsed }: { collapsed?: boolean }) {
  const { me } = useAuth();
  if (!me) return null;
  return (
    <div className={cn("border-t border-white/10 px-6 py-4 text-[13px] text-slate-300", collapsed && "sr-only")}>
      <p className="truncate font-medium text-white">{me.tenant.name}</p>
      <p className="truncate">{me.user.name}</p>
      <p className="text-xs text-slate-400">{ROLE_LABEL[me.role]}</p>
    </div>
  );
}

function Breadcrumb() {
  const { pathname } = useLocation();
  const root = GROUPS.flatMap((g) => g.items).find((i) => i.to !== "/" && (pathname === i.to || pathname.startsWith(`${i.to}/`)));
  const child = SUBPAGES[pathname] ?? (root && pathname !== root.to ? "Detalhe" : null);
  return (
    <nav aria-label="Você está em" className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted max-lg:hidden">
      <Link to="/" className="hover:text-text hover:underline">
        Início
      </Link>
      {root ? (
        <>
          <ChevronRight className="size-3.5" aria-hidden />
          {child ? (
            <Link to={root.to} className="hover:text-text hover:underline">
              {root.label}
            </Link>
          ) : (
            <span aria-current="page" className="text-text">
              {root.label}
            </span>
          )}
        </>
      ) : null}
      {child ? (
        <>
          <ChevronRight className="size-3.5" aria-hidden />
          <span aria-current="page" className="text-text">
            {child}
          </span>
        </>
      ) : null}
    </nav>
  );
}

function OrgSelect() {
  const { me, switchTenant } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!me || me.memberships.length < 2) return null;
  return (
    <>
      <select
        aria-label="Organização ativa"
        className={cn(inlineControl, "max-w-44 max-sm:max-w-32")}
        value={me.tenant.id}
        disabled={busy}
        onChange={async (e) => {
          setBusy(true);
          try {
            await switchTenant(e.target.value);
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        {me.memberships.map((m) => (
          <option key={m.tenantId} value={m.tenantId}>
            {m.tenantName}
          </option>
        ))}
      </select>
      <Dialog open={!!error} onClose={() => setError(null)} title="Não foi possível trocar de organização">
        <ErrorState error={error} />
      </Dialog>
    </>
  );
}

/** Seletor de conta e situação da sincronização da conta (ou do conjunto) escolhida. */
function AccountBar() {
  const { data } = useAccounts();
  const { accountId, setAccountId } = useSelectedAccount();
  const accounts = data?.items.filter((a) => a.status !== "DISCONNECTED") ?? [];
  if (accounts.length === 0) return null;
  const shown = accountId ? accounts.filter((a) => a.id === accountId) : accounts;
  const bad = shown.filter((a) => a.status !== "ACTIVE" || a.sync.lastErrorCode);
  const running = shown.some((a) => a.sync.running);
  const oldest = shown.reduce<number | null>((max, a) => (a.sync.lagSeconds === null ? max : Math.max(max ?? 0, a.sync.lagSeconds)), null);
  const text = running ? "Sincronizando" : bad.length ? (shown.length > 1 ? `${bad.length} de ${shown.length} contas com problema` : "Conta com problema") : `Sincronizado ${formatLag(oldest)}`;
  return (
    <>
      {accounts.length > 1 ? (
        <select aria-label="Conta" className={cn(inlineControl, "max-w-44 max-sm:max-w-32")} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          <option value="">Todas as contas</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {accountName(a)}
            </option>
          ))}
        </select>
      ) : null}
      <Link to="/integracoes" className={cn("flex min-h-10 items-center gap-2 text-[13px] hover:underline max-md:hidden", bad.length ? "text-danger" : "text-muted")}>
        {bad.length && !running ? <CircleAlert className="size-4" aria-hidden /> : <RefreshCw className={cn("size-4", running && "animate-spin")} aria-hidden />}
        {text}
      </Link>
    </>
  );
}

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "Igual ao aparelho" },
  { value: "light", label: "Claro" },
  { value: "dark", label: "Escuro" },
];

function UserMenu() {
  const { me, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const el = ref.current;
      if (!el?.open) return;
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !el.contains(e.target as Node)) {
        el.open = false;
        if (e instanceof KeyboardEvent) el.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  if (!me) return null;
  const initials = me.user.name
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <details ref={ref} className="relative">
      <summary aria-label={`Menu de ${me.user.name}`} className="grid size-11 list-none place-items-center rounded-full [&::-webkit-details-marker]:hidden">
        <span className="grid size-9 place-items-center rounded-full bg-info-bg text-[13px] font-semibold text-info">{initials}</span>
      </summary>
      <div className="absolute right-0 z-40 mt-1 w-64 rounded-xl border border-border bg-surface p-2 shadow-lg">
        <div className="px-3 py-2">
          <p className="truncate font-semibold">{me.user.name}</p>
          <p className="truncate text-xs text-muted">{me.user.email}</p>
          <p className="text-xs text-muted">
            {me.tenant.name}, {ROLE_LABEL[me.role]}
          </p>
        </div>
        <label className="flex min-h-11 items-center justify-between gap-2 px-3 text-[13px]">
          Tema
          <select className={inlineControl} value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
            {THEMES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <Link to="/conta" onClick={() => ref.current && (ref.current.open = false)} className="mt-1 flex min-h-11 items-center gap-3 rounded-lg px-3 hover:bg-subtle">
          <KeyRound className="size-[18px]" aria-hidden />
          Minha conta
        </Link>
        <button type="button" onClick={() => void logout()} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 hover:bg-subtle">
          <LogOut className="size-[18px]" aria-hidden />
          Sair
        </button>
      </div>
    </details>
  );
}

function MobileNav({ onMore }: { onMore: () => void }) {
  const { can } = useAuth();
  const items = GROUPS[0]!.items.slice(0, 3).filter((i) => can(i.permission));
  const item = "flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs text-muted";
  return (
    <nav aria-label="Navegação rápida" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
      {items.map(({ to, label, icon: Icon }) => (
        <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => cn(item, isActive && "font-semibold text-info")}>
          <Icon className="size-5" aria-hidden />
          {to === "/" ? "Início" : label}
        </NavLink>
      ))}
      <button type="button" onClick={onMore} className={item}>
        <MenuIcon className="size-5" aria-hidden />
        Mais
      </button>
    </nav>
  );
}

const wide = () => window.matchMedia("(min-width: 1280px)").matches;

export function AppShell() {
  const { me } = useAuth();
  const { pathname } = useLocation();
  const [collapsed, setCollapsed] = useState(() => {
    const saved = localStorage.getItem(SIDEBAR_KEY);
    return saved === null ? !wide() : saved === "1";
  });
  const [drawer, setDrawer] = useState(false);
  const [accountId, setAccountId] = useState("");

  useEffect(() => {
    // Com chaves: em navegadores novos scrollTo devolve uma Promise, e o React a trataria como limpeza do efeito.
    window.scrollTo(0, 0);
  }, [pathname]);

  if (!me) return null;
  const toggle = () => {
    localStorage.setItem(SIDEBAR_KEY, collapsed ? "0" : "1");
    setCollapsed(!collapsed);
  };
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;

  return (
    <AccountContext.Provider value={{ accountId, setAccountId }}>
      <a href="#conteudo" className="sr-only z-50 rounded-lg bg-primary px-4 py-2 font-semibold text-primary-text focus:not-sr-only focus:fixed focus:top-2 focus:left-2">
        Ir para o conteúdo
      </a>
      <aside className={cn("fixed inset-y-0 left-0 z-30 flex flex-col overflow-y-auto bg-sidebar transition-[width] duration-150 max-md:hidden", collapsed ? "w-[72px]" : "w-[248px]")}>
        <Link to="/" aria-label="Início" className={cn("flex h-16 flex-none items-center gap-2.5 px-5 text-white", collapsed && "justify-center px-0")}>
          <BrandMark className="size-8 flex-none" />
          {collapsed ? null : <Wordmark className="text-lg" />}
        </Link>
        <div className="flex-1">
          <Nav collapsed={collapsed} />
        </div>
        <SidebarFooter collapsed={collapsed} />
      </aside>

      <div className={cn("flex min-h-dvh flex-col transition-[margin] duration-150", collapsed ? "md:ml-[72px]" : "md:ml-[248px]")}>
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-border bg-surface px-6 max-md:px-4">
          <button type="button" onClick={toggle} aria-label={collapsed ? "Expandir menu" : "Recolher menu"} className="grid size-10 flex-none place-items-center rounded-lg text-muted hover:bg-subtle max-md:hidden">
            <ToggleIcon className="size-5" aria-hidden />
          </button>
          <Link to="/" aria-label="Início" className="flex-none md:hidden">
            <BrandMark className="size-8" />
          </Link>
          <Breadcrumb />
          <div className="ml-auto flex min-w-0 items-center gap-3">
            <OrgSelect />
            <AccountBar />
            <UserMenu />
          </div>
        </header>
        <main id="conteudo" tabIndex={-1} className="mx-auto w-full max-w-[1600px] min-w-0 flex-1 p-6 outline-none max-md:p-4 max-md:pb-24">
          {/* A chave descarta o estado das telas ao trocar de organização. */}
          <Suspense key={me.tenant.id} fallback={<PageSkeleton />}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      <MobileNav onMore={() => setDrawer(true)} />
      <Dialog open={drawer} onClose={() => setDrawer(false)} title="Menu" side="left">
        <Nav onNavigate={() => setDrawer(false)} />
        <SidebarFooter />
      </Dialog>
    </AccountContext.Provider>
  );
}
