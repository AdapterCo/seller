import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, setCsrfToken, setUnauthorizedHandler, type Me } from "./api";

interface AuthState {
  me: Me | null;
  loading: boolean;
  /** Erro ao verificar a sessão (rede/servidor), distinto de "não autenticado". */
  error: string | null;
  login(email: string, password: string): Promise<void>;
  logout(): Promise<void>;
  switchTenant(tenantId: string): Promise<void>;
  setMe(me: Me): void;
  refresh(): Promise<void>;
  can(permission: string): boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const queryClient = useQueryClient();
  const tenantRef = useRef<string | null>(null);

  const setMe = useCallback(
    (value: Me | null) => {
      setCsrfToken(value?.csrfToken ?? null);
      const owner = value ? `${value.user.id}:${value.tenant.id}` : null;
      // Outra pessoa, outra organização ou saída: nada do cache anterior pode aparecer.
      if (tenantRef.current !== owner) {
        tenantRef.current = owner;
        void queryClient.cancelQueries();
        queryClient.clear();
      }
      setMeState(value);
    },
    [queryClient],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setMe(await api<Me>("GET", "/auth/me", { silent401: true }));
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 401) setMe(null);
      else setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [setMe]);

  useEffect(() => {
    void refresh();
    // Sessão expirada em qualquer chamada: volta para o login.
    setUnauthorizedHandler(() => setMe(null));
    return () => setUnauthorizedHandler(null);
  }, [refresh, setMe]);

  const value = useMemo<AuthState>(
    () => ({
      me,
      loading,
      error,
      setMe,
      refresh,
      login: async (email, password) => {
        setMe(await api<Me>("POST", "/auth/login", { body: { email, password }, silent401: true }));
      },
      logout: async () => {
        try {
          await api("POST", "/auth/logout");
        } finally {
          setMe(null);
        }
      },
      switchTenant: async (tenantId) => {
        setMe(await api<Me>("POST", "/auth/tenant", { body: { tenantId } }));
      },
      can: (permission) => !!me?.permissions.includes(permission),
    }),
    [me, loading, error, setMe, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth fora do AuthProvider");
  return ctx;
}
