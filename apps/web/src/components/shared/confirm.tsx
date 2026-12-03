import { useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorState } from ".";

/** Foco inicial no Cancelar; erro fica na própria janela, sem perder o que foi preenchido. */
export function ConfirmDialog({
  open,
  onClose,
  title,
  children,
  confirm,
  danger,
  onConfirm,
  disabled,
}: {
  open: boolean;
  onClose(): void;
  title: string;
  children: ReactNode;
  confirm: string;
  danger?: boolean;
  disabled?: boolean;
  onConfirm(): Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const close = () => {
    setError(null);
    onClose();
  };
  async function run() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      close();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onClose={() => !busy && close()}
      title={title}
      footer={
        <>
          <Button variant="secondary" autoFocus disabled={busy} onClick={close}>
            Cancelar
          </Button>
          <Button variant={danger ? "danger" : "primary"} loading={busy} disabled={disabled} onClick={() => void run()}>
            {confirm}
          </Button>
        </>
      }
    >
      {error ? <ErrorState error={error} /> : null}
      {children}
    </Dialog>
  );
}
