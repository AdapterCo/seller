import { keepPreviousData, useQuery, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { query } from "../lib/utils";
import { api, type MarketplaceAccount, type Page } from "../services/api";
import { useAuth } from "../services/auth";

/** Consulta GET. A chave inclui organização e o caminho completo (conta e filtros). `null` não consulta. */
export function useGet<T>(path: string | null, options: Partial<UseQueryOptions<T>> = {}) {
  const { me } = useAuth();
  return useQuery<T>({
    queryKey: [me?.tenant.id, path],
    queryFn: ({ signal }) => api<T>("GET", path!, { signal }),
    enabled: path !== null && !!me,
    ...options,
  });
}

/** Marca como desatualizado o que começa com algum dos caminhos. */
export function useRefresh() {
  const client = useQueryClient();
  const { me } = useAuth();
  return useCallback(
    (...prefixes: string[]) =>
      client.invalidateQueries({
        predicate: (q) => q.queryKey[0] === me?.tenant.id && prefixes.some((p) => String(q.queryKey[1]).startsWith(p)),
      }),
    [client, me?.tenant.id],
  );
}

export type Filters = Record<string, string | number | null | undefined>;

/** Paginação por cursor no servidor. Mudar filtros volta à primeira página. */
export function usePaged<T>(path: string | null, filters: Filters, limit = 50, options: Partial<UseQueryOptions<Page<T>>> = {}) {
  const base = query(filters);
  const [state, setState] = useState<{ base: string; cursors: string[] }>({ base, cursors: [] });
  const cursors = state.base === base ? state.cursors : [];
  const cursor = cursors.at(-1);
  const result = useGet<Page<T>>(path === null ? null : `${path}?${query({ ...filters, limit, cursor })}`, { placeholderData: keepPreviousData, ...options });
  const next = result.data?.nextCursor ?? null;
  return {
    ...result,
    items: result.data?.items,
    page: cursors.length + 1,
    onPrevious: cursors.length > 0 ? () => setState({ base, cursors: cursors.slice(0, -1) }) : undefined,
    onNext: next && !result.isPlaceholderData ? () => setState({ base, cursors: [...cursors, next] }) : undefined,
  };
}

/** Intervalo de acompanhamento: começa em 3 s e vai até 10 s. Para com a aba oculta (padrão do React Query). */
export const pollInterval = (updates: number) => Math.min(10_000, 3_000 + updates * 250);

export interface Accounts {
  items: MarketplaceAccount[];
  integrationConfigured: boolean;
}

export const accountName = (a: { nickname: string | null; sellerId: string }) => a.nickname ?? a.sellerId;

/** Contas da organização; acompanha de perto enquanto uma sincronização está em andamento. */
export function useAccounts() {
  return useGet<Accounts>("/accounts", {
    refetchInterval: (q) =>
      q.state.data?.items.some((a) => a.status === "ACTIVE" && (a.sync.running || !a.sync.initialImportDone)) ? pollInterval(q.state.dataUpdateCount) : 60_000,
  });
}

/** Conta escolhida no topo ("" = todas). Vale para as telas de vendas e expedição. */
export const AccountContext = createContext<{ accountId: string; setAccountId(id: string): void }>({ accountId: "", setAccountId: () => {} });
export const useSelectedAccount = () => useContext(AccountContext);

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** Celular: tabelas viram cartões. */
export function useIsMobile(): boolean {
  const [media] = useState(() => window.matchMedia("(max-width: 767px)"));
  const [matches, setMatches] = useState(media.matches);
  useEffect(() => {
    const update = () => setMatches(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [media]);
  return matches;
}
