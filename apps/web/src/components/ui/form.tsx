import { useId, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export const control =
  "min-h-10 w-full min-w-0 rounded-lg border border-control/70 bg-surface px-3 py-2 text-sm text-text placeholder:text-muted disabled:bg-subtle disabled:text-muted aria-invalid:border-danger max-md:min-h-11 max-md:text-base";

interface Wrap {
  label: string;
  hint?: ReactNode;
  error?: string;
  className?: string;
}

function Shell({ id, label, hint, error, className, children }: Wrap & { id: string; children: ReactNode }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const describe = (id: string, hint: unknown, error: unknown) => [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;

/** `children` fica sobreposto ao campo (ex.: botão de mostrar senha). */
export function Field({ label, hint, error, className, children, ...rest }: InputHTMLAttributes<HTMLInputElement> & Wrap & { ref?: Ref<HTMLInputElement>; children?: ReactNode }) {
  const auto = useId();
  const id = rest.id ?? auto;
  return (
    <Shell id={id} label={label} hint={hint} error={error} className={className}>
      <div className="relative">
        <input {...rest} id={id} className={cn(control, children && "pr-12")} aria-invalid={error ? true : undefined} aria-describedby={describe(id, hint, error)} />
        {children}
      </div>
    </Shell>
  );
}

export function SelectField({ label, hint, error, className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & Wrap & { ref?: Ref<HTMLSelectElement> }) {
  const auto = useId();
  const id = rest.id ?? auto;
  return (
    <Shell id={id} label={label} hint={hint} error={error} className={className}>
      <select {...rest} id={id} className={control} aria-invalid={error ? true : undefined} aria-describedby={describe(id, hint, error)}>
        {children}
      </select>
    </Shell>
  );
}

export function CheckField({ label, hint, className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: ReactNode; hint?: ReactNode; ref?: Ref<HTMLInputElement> }) {
  return (
    <label className={cn("flex min-h-9 items-start gap-2.5 py-1.5 text-sm max-md:min-h-11", className)}>
      <input type="checkbox" className="mt-0.5" {...rest} />
      <span className="min-w-0">
        {label}
        {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
      </span>
    </label>
  );
}

export function Fieldset({ legend, children, className }: { legend: string; children: ReactNode; className?: string }) {
  return (
    <fieldset className={cn("min-w-0", className)}>
      <legend className="mb-1 text-[13px] font-medium">{legend}</legend>
      {children}
    </fieldset>
  );
}
