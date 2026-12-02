import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";

export function Button({
  variant = "primary",
  loading,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost"; loading?: boolean }) {
  return (
    <button className={`btn btn-${variant}`} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading ? <span className="spinner" aria-hidden /> : null}
      {children}
    </button>
  );
}

export function Field({ label, hint, id, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; id: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} {...rest} />
      {hint ? <small className="hint">{hint}</small> : null}
    </div>
  );
}

export function SelectField({
  label,
  id,
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string; id: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} {...rest}>
        {children}
      </select>
    </div>
  );
}

export function Alert({ kind = "error", children }: { kind?: "error" | "success" | "info"; children: ReactNode }) {
  return (
    <div className={`alert alert-${kind}`} role={kind === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function Loading({ label = "Carregando…" }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden /> {label}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export function Card({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      {title || actions ? (
        <header className="card-header">
          {title ? <h2>{title}</h2> : <span />}
          {actions}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/** Faixa de filtros no topo da página. */
export function Toolbar({ children }: { children: ReactNode }) {
  return <section className="toolbar">{children}</section>;
}

/** Números do período numa única faixa; o primeiro é o principal. */
export function Figures({ label, items }: { label: string; items: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <dl className="figures" aria-label={label}>
      {items.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface LabelCell {
  name: string;
  value: ReactNode;
  alert?: boolean;
}

/**
 * Painel em formato de etiqueta de envio: o compartimento principal diz o que falta fazer agora;
 * os demais seguem o caminho da etiqueta.
 */
export function ShippingLabel({ label, main, action, cells }: { label: string; main: LabelCell; action?: ReactNode; cells: LabelCell[] }) {
  return (
    <section className="ship-label" aria-label={label}>
      <div className="ship-main">
        <strong className="ship-number">{main.value}</strong>
        <span className="ship-name">{main.name}</span>
        {action ? <div className="ship-action">{action}</div> : null}
      </div>
      <dl className="ship-cells">
        {cells.map((c) => (
          <div key={c.name} className={c.alert ? "is-alert" : undefined}>
            <dt>{c.name}</dt>
            <dd>{c.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const dateFmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
export function formatDateTime(value: string | Date, timeZone?: string): string {
  const d = typeof value === "string" ? new Date(value) : value;
  return timeZone ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone }).format(d) : dateFmt.format(d);
}
