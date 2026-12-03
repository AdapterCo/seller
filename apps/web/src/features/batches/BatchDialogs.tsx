import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert, ErrorState, Skeleton } from "../../components/shared";
import { ConfirmDialog } from "../../components/shared/confirm";
import { CheckField, Field, Fieldset } from "../../components/ui/form";
import { useToast } from "../../components/ui/toast";
import { useGet, useRefresh } from "../../hooks/queries";
import { plural } from "../../lib/format";
import { api, type BatchDetail, type Recipient } from "../../services/api";
import { batchName } from "./Batches";

interface Props {
  batch: BatchDetail;
  open: boolean;
  onClose(): void;
}

/** Aviso obrigatório antes de usar um lote incompleto. */
export function PartialNotice({ batch }: { batch: BatchDetail }) {
  if (batch.status !== "PARTIAL") return null;
  const missing = batch.counts.failed + batch.counts.invalidated + batch.counts.pending;
  return (
    <Alert tone="warning">
      Lote parcial: {plural(batch.counts.generated, "etiqueta gerada", "etiquetas geradas")} e {plural(missing, "envio sem etiqueta", "envios sem etiqueta")}. O arquivo não tem todos os envios.
    </Alert>
  );
}

export function SendDialog({ batch, open, onClose }: Props) {
  const recipients = useGet<{ items: Recipient[] }>(open ? "/recipients" : null);
  const verified = recipients.data?.items.filter((r) => r.status === "VERIFIED") ?? [];
  const [chosen, setChosen] = useState<string[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const refresh = useRefresh();
  const toast = useToast();
  const needsReview = !!batch.errorSummary;

  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title="Enviar pelo WhatsApp"
      confirm={chosen.length > 0 ? `Enviar para ${chosen.length}` : "Enviar"}
      disabled={chosen.length === 0 || (needsReview && !reviewed)}
      onConfirm={async () => {
        await api("POST", `/batches/${batch.id}/send`, { body: { recipientIds: chosen, acknowledgeReview: reviewed } });
        setChosen([]);
        setReviewed(false);
        await refresh("/deliveries", "/whatsapp");
        toast("Mensagens na fila de envio.");
      }}
    >
      <PartialNotice batch={batch} />
      <p className="mb-3">
        {batchName(batch)}, {batch.accountName}: {plural(batch.counts.generated, "etiqueta", "etiquetas")}. A mensagem leva o resumo do lote, sem dados de compradores, e os arquivos permitidos para cada pessoa.
      </p>
      {recipients.error ? <ErrorState error={recipients.error} onRetry={() => void recipients.refetch()} /> : null}
      {recipients.isLoading ? <Skeleton className="h-24" /> : null}
      {recipients.data && verified.length === 0 ? (
        <Alert tone="warning">
          Nenhum destinatário verificado.{" "}
          <Link className="link" to="/whatsapp">
            Cadastrar no WhatsApp
          </Link>
        </Alert>
      ) : null}
      {verified.length > 0 ? (
        <Fieldset legend="Quem recebe">
          {verified.map((r) => (
            <CheckField
              key={r.id}
              label={`${r.name} (${r.phoneE164})`}
              hint={r.canReceiveLabels ? "Resumo, lista de separação e etiquetas" : "Resumo e lista de separação, sem etiquetas"}
              checked={chosen.includes(r.id)}
              onChange={() => setChosen(chosen.includes(r.id) ? chosen.filter((x) => x !== r.id) : [...chosen, r.id])}
            />
          ))}
        </Fieldset>
      ) : null}
      {verified.some((r) => r.canReceiveLabels && chosen.includes(r.id)) ? (
        <Alert tone="warning" className="mt-3 mb-0">
          As etiquetas têm nome e endereço de compradores. Depois de enviadas, não podem ser apagadas do aparelho de quem recebeu.
        </Alert>
      ) : null}
      {needsReview ? <CheckField className="mt-3" label="Li o aviso deste lote e quero enviar mesmo assim" hint={batch.errorSummary} checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> : null}
    </ConfirmDialog>
  );
}

export function ReprintDialog({ batch, open, onClose }: Props) {
  const [reason, setReason] = useState("");
  const idempotency = useRef(crypto.randomUUID());
  const navigate = useNavigate();
  const refresh = useRefresh();
  const toast = useToast();
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title="Reimprimir etiquetas"
      confirm="Criar reimpressão"
      disabled={reason.trim().length < 5}
      onConfirm={async () => {
        const res = await api<{ batchId: string }>("POST", `/batches/${batch.id}/reprint`, { body: { reason }, headers: { "Idempotency-Key": idempotency.current } });
        idempotency.current = crypto.randomUUID();
        setReason("");
        await refresh("/batches");
        toast("Reimpressão criada.");
        navigate(`/lotes/${res.batchId}`);
      }}
    >
      <p className="mb-3">Um novo lote de reimpressão será criado com as etiquetas geradas em {batchName(batch)}. Descarte as etiquetas antigas para não despachar o mesmo envio duas vezes.</p>
      <Field
        label="Motivo"
        hint="De 5 a 300 letras. Fica na auditoria."
        value={reason}
        maxLength={300}
        required
        onChange={(e) => {
          setReason(e.target.value);
          idempotency.current = crypto.randomUUID();
        }}
      />
    </ConfirmDialog>
  );
}

export function ConfirmPrintDialog({ batch, open, onClose }: Props) {
  const refresh = useRefresh();
  const toast = useToast();
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title="Confirmar impressão"
      confirm="Confirmar impressão"
      onConfirm={async () => {
        await api("POST", `/batches/${batch.id}/confirm-print`, { body: {} });
        await refresh("/batches", "/shipments", "/dashboard");
        toast("Impressão confirmada.");
      }}
    >
      <PartialNotice batch={batch} />
      <p>
        Confirme só depois de conferir no papel {plural(batch.counts.generated, "a etiqueta gerada", "as etiquetas geradas")} deste lote. Seu nome e o horário ficam na auditoria. Isto não informa despacho ao Mercado Livre.
      </p>
    </ConfirmDialog>
  );
}
