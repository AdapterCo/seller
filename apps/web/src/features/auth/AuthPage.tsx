import type { ReactNode } from "react";
import { Link } from "react-router";
import { BrandMark, Wordmark } from "../../branding";

/** Moldura das telas sem sessão. */
export function AuthPage({ children }: { children: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-4 text-text">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-3">
          <BrandMark className="size-10" />
          <Wordmark className="text-2xl" onSurface />
        </div>
        <div className="rounded-xl border border-border bg-surface p-6">{children}</div>
        <nav aria-label="Páginas legais" className="mt-4 flex justify-center gap-5 text-xs text-muted">
          <Link to="/termos" className="hover:text-text">
            Termos de uso
          </Link>
          <Link to="/privacidade" className="hover:text-text">
            Privacidade
          </Link>
        </nav>
      </div>
    </main>
  );
}
