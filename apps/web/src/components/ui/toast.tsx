import { CircleCheck, X } from "lucide-react";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

const ToastContext = createContext<((text: string) => void) | null>(null);

/** Só sucesso confirmado pelo servidor. Erros ficam na própria tela. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: string; text: string }[]>([]);
  const remove = useCallback((id: string) => setItems((v) => v.filter((t) => t.id !== id)), []);
  const push = useCallback(
    (text: string) => {
      const id = crypto.randomUUID();
      setItems((v) => [...v.slice(-2), { id, text }]);
      setTimeout(() => remove(id), 6000);
    },
    [remove],
  );
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-36 z-50 flex flex-col items-end gap-2 md:bottom-6">
        {items.map((t) => (
          <div key={t.id} className="pointer-events-auto flex max-w-sm items-center gap-3 rounded-lg border border-border bg-surface py-1 pr-1 pl-4 shadow-lg">
            <CircleCheck className="size-5 flex-none text-success" aria-hidden />
            <span className="py-2">{t.text}</span>
            <button type="button" aria-label="Fechar aviso" onClick={() => remove(t.id)} className="grid size-11 flex-none place-items-center rounded-md hover:bg-subtle">
              <X className="size-4" aria-hidden />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast fora do ToastProvider");
  return ctx;
}
