import { useQuery } from "@tanstack/react-query";
import { api } from "../../services/api";

export interface PublicInfo {
  signupEnabled: boolean;
  termsVersion: string;
  legal: { companyName: string; document: string; contactEmail: string } | null;
}

/** Dados públicos: cadastro aberto, versão dos termos e empresa responsável. */
export function usePublicInfo() {
  return useQuery({
    queryKey: ["public-info"],
    queryFn: ({ signal }) => api<PublicInfo>("GET", "/public/info", { signal, silent401: true }),
    staleTime: 5 * 60_000,
  });
}

/** "2026-12-11" → "11/12/2026". */
export const versionDate = (v: string) => v.split("-").reverse().join("/");
