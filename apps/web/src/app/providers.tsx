import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { ToastProvider } from "../components/ui/toast";
import { ApiError } from "../services/api";
import { AuthProvider } from "../services/auth";
import { ThemeProvider } from "./theme";

export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      // Consultas: uma nova tentativa só em falha de rede ou do servidor. Mutações nunca se repetem sozinhas.
      queries: { staleTime: 15_000, retry: (count, err) => count < 1 && err instanceof ApiError && (err.status === 0 || err.status >= 500) },
      mutations: { retry: false },
    },
  });

export function Providers({ children, client }: { children: ReactNode; client?: QueryClient }) {
  const [own] = useState(() => client ?? createQueryClient());
  return (
    <QueryClientProvider client={own}>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>{children}</AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
