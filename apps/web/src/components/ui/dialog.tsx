import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "../../lib/utils";

/**
 * Janela sobre o <dialog> nativo: foco contido, Escape e retorno de foco são do navegador e não
 * exigem estilos injetados (a CSP do site os bloqueia). No celular sobe da parte de baixo da tela.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  side = "center",
  wide,
}: {
  open: boolean;
  onClose(): void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  side?: "center" | "right" | "left";
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className={cn(
        "max-h-none max-w-none overflow-hidden bg-surface p-0 text-text shadow-2xl",
        side === "center" && cn("m-auto w-[calc(100vw-32px)] rounded-xl max-md:mb-0 max-md:w-screen max-md:rounded-b-none", wide ? "md:max-w-3xl" : "md:max-w-lg"),
        side === "right" && "mr-0 ml-auto h-dvh max-h-dvh w-full md:max-w-xl",
        side === "left" && "mr-auto ml-0 h-dvh max-h-dvh w-72 max-w-[85vw] bg-sidebar text-white",
      )}
    >
      {open ? (
        <div className={cn("flex flex-col", side === "center" ? "max-h-[calc(100dvh-32px)]" : "h-full")}>
          <header className={cn("flex items-center justify-between gap-3 border-b px-5 py-2", side === "left" ? "border-white/10" : "border-border")}>
            <h2 id={titleId} className="text-base font-semibold">
              {title}
            </h2>
            <button type="button" aria-label="Fechar" onClick={onClose} className={cn("grid size-11 place-items-center rounded-lg", side === "left" ? "hover:bg-white/10" : "hover:bg-subtle")}>
              <X className="size-5" aria-hidden />
            </button>
          </header>
          <div className={cn("min-h-0 flex-1 overflow-y-auto", side !== "left" && "px-5 py-4")}>{children}</div>
          {footer ? <footer className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">{footer}</footer> : null}
        </div>
      ) : null}
    </dialog>
  );
}
