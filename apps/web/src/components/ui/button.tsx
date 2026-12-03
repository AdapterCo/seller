import { cva, type VariantProps } from "class-variance-authority";
import { LoaderCircle } from "lucide-react";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

const variants = cva(
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold transition-colors duration-150 disabled:opacity-55 max-md:min-h-11",
  {
    variants: {
      variant: {
        primary: "border-transparent bg-primary text-primary-text not-disabled:hover:bg-primary-hover",
        secondary: "border-control/60 bg-surface text-text not-disabled:hover:bg-subtle",
        danger: "border-danger/60 bg-surface text-danger not-disabled:hover:bg-danger-bg",
        ghost: "border-transparent bg-transparent text-text not-disabled:hover:bg-subtle",
      },
      size: { md: "", sm: "min-h-9 px-3 py-1.5 text-[13px]", icon: "size-10 px-0 max-md:size-11" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

/** Resolve conflitos entre a base e o tamanho (ex.: px-4 e px-0). */
export const buttonVariants = (props?: Parameters<typeof variants>[0]) => cn(variants(props));

export function Button({
  variant,
  size,
  loading,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof variants> & { loading?: boolean }) {
  return (
    <button type={type} className={cn(buttonVariants({ variant, size }), className)} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
      {children}
    </button>
  );
}
