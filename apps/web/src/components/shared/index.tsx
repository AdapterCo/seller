import { CircleAlert, CircleCheck, Inbox, Info, TrendingDown, TrendingUp, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { formatNumber } from "../../lib/format";
import type { Status, Tone } from "../../lib/status";
import { cn } from "../../lib/utils";
import { ApiError } from "../../services/api";
import { Button } from "../ui/button";

export function PageHeader({ title, description, children }: { title: ReactNode; description?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[26px]/8 font-bold">{title}</h1>
        {description ? <p className="mt-1 max-w-[75ch] text-muted">{description}</p> : null}
      </div>
      {children ? <div className="flex flex-wrap items-end gap-2">{children}</div> : null}
    </header>
  );
}

export function Card({ title, description, actions, children, className, flush }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={cn("mb-5 min-w-0 rounded-xl border border-border bg-surface", className)}>
      {title || actions ? (
        <header className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4 pb-3 max-md:px-4">
          <div className="min-w-0">
            {title ? <h2 className="text-base/6 font-semibold">{title}</h2> : null}
            {description ? <p className="text-[13px] text-muted">{description}</p> : null}
          </div>
          {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
        </header>
      ) : null}
      <div className={cn(!flush && "px-5 pb-5 max-md:px-4", !flush && !title && !actions && "pt-5")}>{children}</div>
    </section>
  );
}

export function MetricCard({ label, value, icon: Icon, hint, change, changeBase, tone }: { label: string; value: ReactNode; icon?: LucideIcon; hint?: ReactNode; change?: number | null; changeBase?: string; tone?: "danger" }) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-surface px-5 py-4 max-md:px-4">
      <div className="flex items-start justify-between gap-2 text-[13px] text-muted">
        <span>{label}</span>
        {Icon ? <Icon className="size-[18px] flex-none" aria-hidden /> : null}
      </div>
      <div className={cn("mt-1 text-[28px]/9 font-bold [overflow-wrap:anywhere] tabular-nums max-md:text-[22px]/8", tone === "danger" && "text-danger")}>
        {typeof value === "number" ? formatNumber(value) : value}
      </div>
      {change !== undefined ? (
        <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted">
          {change === null ? (
            "Sem base para comparar"
          ) : (
            <>
              <span className={cn("inline-flex items-center gap-1 font-semibold", change >= 0 ? "text-success" : "text-danger")}>
                {change >= 0 ? <TrendingUp className="size-3.5" aria-hidden /> : <TrendingDown className="size-3.5" aria-hidden />}
                {change >= 0 ? "+" : ""}
                {change}%
              </span>
              {changeBase}
            </>
          )}
        </p>
      ) : null}
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

export const Metrics = ({ children, label }: { children: ReactNode; label: string }) => (
  <section aria-label={label} className="mb-5 grid grid-cols-2 gap-4 max-md:gap-3 xl:grid-cols-4">
    {children}
  </section>
);

const TONE_BG: Record<Tone, string> = { success: "bg-success-bg", warning: "bg-warning-bg", danger: "bg-danger-bg", info: "bg-info-bg", neutral: "bg-subtle" };
const TONE_TEXT: Record<Tone, string> = { success: "text-success", warning: "text-warning", danger: "text-danger", info: "text-info", neutral: "text-muted" };
const TONE_ICON: Record<Tone, LucideIcon> = { success: CircleCheck, warning: TriangleAlert, danger: CircleAlert, info: Info, neutral: Info };

/** Ícone + texto: a cor nunca é o único sinal. */
export function StatusBadge({ status }: { status: Status }) {
  const Icon = status.icon ?? TONE_ICON[status.tone];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap", TONE_BG[status.tone], TONE_TEXT[status.tone])}>
      <Icon className="size-3.5 flex-none" aria-hidden />
      {status.label}
    </span>
  );
}

export function Alert({ tone = "danger", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  const Icon = TONE_ICON[tone];
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cn("mb-4 flex gap-3 rounded-lg px-4 py-3 text-sm text-text", TONE_BG[tone], className)}>
      <Icon className={cn("mt-0.5 size-[18px] flex-none", TONE_TEXT[tone])} aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function EmptyState({ title, children, action, icon: Icon = Inbox }: { title: string; children?: ReactNode; action?: ReactNode; icon?: LucideIcon }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <Icon className="size-8 text-muted" aria-hidden />
      <p className="font-semibold">{title}</p>
      {children ? <div className="max-w-[60ch] text-muted">{children}</div> : null}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const requestId = error instanceof ApiError ? error.requestId : null;
  return (
    <Alert>
      <p className="font-medium">{error instanceof Error ? error.message : "Não foi possível carregar."}</p>
      {requestId ? <p className="text-xs text-muted">Código para suporte: {requestId}</p> : null}
      {onRetry ? (
        <Button variant="secondary" size="sm" className="mt-2" onClick={onRetry}>
          Tentar novamente
        </Button>
      ) : null}
    </Alert>
  );
}

export const Skeleton = ({ className }: { className?: string }) => <div aria-hidden className={cn("animate-pulse rounded-lg bg-border/70", className)} />;

export function PageSkeleton({ metrics = true }: { metrics?: boolean }) {
  return (
    <div role="status" aria-label="Carregando">
      {metrics ? (
        <div className="mb-5 grid grid-cols-2 gap-4 xl:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-26" />
          ))}
        </div>
      ) : null}
      <Skeleton className="h-72" />
    </div>
  );
}
