import { cn } from "./lib/utils";

/** Nome do produto: "Adapter Seller" (decidido em 11/12/2026). Ainda configurável em build (VITE_APP_NAME). */
export const APP_NAME = import.meta.env.VITE_APP_NAME?.trim() || "Adapter Seller";

/** Símbolo provisório: caixa vista de cima com a fita. Troque aqui pela marca definitiva. */
export function BrandMark({ className }: { className?: string }) {
  return <img src="/favicon.svg" alt="" className={className} />;
}

export function Wordmark({ className, onSurface }: { className?: string; onSurface?: boolean }) {
  const [first, ...rest] = APP_NAME.split(" ");
  return (
    <span className={cn("font-bold tracking-tight", className)}>
      {first}
      {rest.length ? <span className={onSurface ? "text-primary" : "text-[#8cb0ff]"}>{rest.join(" ")}</span> : null}
    </span>
  );
}
