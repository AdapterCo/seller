import type { ReactNode } from "react";
import { BrandMark, Wordmark } from "../../branding";

/** Moldura das telas sem sessão. */
export function AuthPage({ children }: { children: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-3">
          <BrandMark className="size-10" />
          <Wordmark className="text-2xl" onSurface />
        </div>
        <div className="rounded-xl border border-border bg-surface p-6">{children}</div>
      </div>
    </main>
  );
}
