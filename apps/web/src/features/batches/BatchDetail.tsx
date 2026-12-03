import { Download, FileText, MessageCircle, Printer, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { Alert, Card, EmptyState, ErrorState, PageHeader, PageSkeleton, StatusBadge } from "../../components/shared";
import { ConfirmDialog } from "../../components/shared/confirm";
import { DataTable, type Column } from "../../components/tables";
import { Button, buttonVariants } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { pollInterval, useGet, useRefresh } from "../../hooks/queries";
import { formatBytes, formatDateTime, plural } from "../../lib/format";
import { batchItemStatus, batchStatus, deliveryStatus, printStatus } from "../../lib/status";
import { api, FILE_KIND_LABEL, fileUrl, type BatchDetail as Batch, type Delivery, type Page } from "../../services/api";
import { useAuth } from "../../services/auth";
import { batchName, isRunning } from "./Batches";
import { ConfirmPrintDialog, PartialNotice, ReprintDialog, SendDialog } from "./BatchDialogs";

type Item = Batch["items"][number];
type File = Batch["files"][number];

const pages = (i: Item) => (i.pageStart ? `${i.pageStart}${i.pageCount && i.pageCount > 1 ? ` a ${i.pageStart + i.pageCount - 1}` : ""}` : "—");

const columns: Column<Item>[] = [
  { id: "position", header: "Nº", cell: ({ row: { original: i } }) => i.position, meta: { numeric: true } },
  { id: "shipment", header: "Envio", cell: ({ row: { original: i } }) => <span className="font-medium tabular-nums">{i.shipmentExternalId}</span> },
  { id: "orders", header: "Pedidos", cell: ({ row: { original: i } }) => <span className="tabular-nums">{i.orderExternalIds.join(", ")}</span> },
  { id: "units", header: "Unidades", cell: ({ row: { original: i } }) => i.units, meta: { numeric: true } },
  {
    id: "status",
    header: "Etiqueta",
    cell: ({ row: { original: i } }) => (
      <>
        <StatusBadge status={batchItemStatus(i.status)} />
        {i.errorMessage ? <div className="mt-1 max-w-[48ch] text-xs text-danger">{i.errorMessage}</div> : null}
      </>
    ),
  },
  { id: "pages", header: "Páginas", cell: ({ row: { original: i } }) => pages(i) },
  { id: "print", header: "Impressão", cell: ({ row: { original: i } }) => <StatusBadge status={printStatus(i.printStatus)} /> },
];

export default function BatchDetail() {
  const { batchId } = useParams();
  const { can, me } = useAuth();
  const refresh = useRefresh();
  const toast = useToast();
  const [dialog, setDialog] = useState<"send" | "reprint" | "print" | "retry" | null>(null);
  const [download, setDownload] = useState<File | null>(null);
  const tz = me?.tenant.timezone;

  const { data: batch, error, refetch } = useGet<Batch>(`/batches/${batchId}`, {
    refetchInterval: (q) => (isRunning(q.state.data?.status) ? pollInterval(q.state.dataUpdateCount) : false),
  });
  const deliveries = useGet<Page<Delivery>>(`/deliveries?batchId=${batchId}&limit=50`);

  if (error && !batch) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!batch) return <PageSkeleton />;

  const operate = can("shipping:operate");
  const running = isRunning(batch.status);
  const invalid = batch.status === "INVALIDATED";
  const done = batch.counts.generated + batch.counts.failed + batch.counts.invalidated;
  const available = batch.files.filter((f) => f.available);
  const expired = batch.files.length > 0 && available.length === 0;
  const hasLabels = batch.counts.generated > 0 && !running;
  const allPrinted = batch.items.filter((i) => i.status === "GENERATED").every((i) => i.printStatus === "CONFIRMED");
  const canReprint = hasLabels && can("labels:reprint");
  const close = () => setDialog(null);

  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {batchName(batch)} <StatusBadge status={batchStatus(batch.status)} />
          </span>
        }
        description={`${batch.accountName}, ${plural(batch.shipmentCount, "envio", "envios")}. Criado em ${formatDateTime(batch.createdAt, tz)}, ${batch.origin === "SCHEDULED" ? "por agendamento" : `por ${batch.createdByName ?? "Sistema"}`}${batch.finishedAt ? `. Concluído em ${formatDateTime(batch.finishedAt, tz)}` : ""}.`}
      >
        <Link to={`/separacao?lote=${batch.id}`} className={buttonVariants({ variant: "secondary" })}>
          Ver lista de separação
        </Link>
      </PageHeader>

      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : null}
      {invalid ? <Alert>Este lote foi invalidado. Não use nem envie estes arquivos: algum pedido mudou depois da geração.</Alert> : null}
      {batch.errorSummary ? <Alert tone="warning">{batch.errorSummary}</Alert> : null}
      <PartialNotice batch={batch} />
      {batch.reprintReason ? (
        <Alert tone="info">
          Reimpressão do{" "}
          <Link className="link" to={`/lotes/${batch.reprintOfId}`}>
            lote de origem
          </Link>
          . Motivo: {batch.reprintReason}
        </Alert>
      ) : null}

      {running ? (
        <Card title="Gerando etiquetas" description="Você pode sair desta tela. A geração continua no servidor.">
          <progress className="h-2 w-full accent-primary" max={batch.shipmentCount} value={done > 0 ? done : undefined} aria-label="Progresso da geração" />
          <p aria-live="polite" className="mt-2 text-[13px] text-muted">
            {done} de {batch.shipmentCount} processados
          </p>
        </Card>
      ) : null}

      <Card title="Arquivos" description={available.length ? "Imprima em tamanho real (100%), sem ajustar à página. Confira o tamanho e se o código é lido antes de imprimir tudo." : undefined}>
        {available.length > 0 ? (
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {available.map((f) => (
              <li key={f.id} className="flex items-center gap-3 rounded-lg border border-border px-4 py-3">
                <FileText className="size-5 flex-none text-muted" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">
                    {FILE_KIND_LABEL[f.kind] ?? f.fileName}
                    {f.volume ? `, volume ${f.volume}` : ""}
                  </span>
                  <span className="block text-xs text-muted">
                    {f.pages ? `${plural(f.pages, "página", "páginas")}, ` : ""}
                    {formatBytes(f.bytes)}
                    {f.expiresAt ? `. Disponível até ${formatDateTime(f.expiresAt, tz)}` : ""}
                  </span>
                </span>
                {f.canDownload && !invalid ? (
                  batch.status === "PARTIAL" ? (
                    <Button variant="secondary" size="icon" aria-label={`Baixar ${FILE_KIND_LABEL[f.kind] ?? f.fileName}`} onClick={() => setDownload(f)}>
                      <Download className="size-[18px]" aria-hidden />
                    </Button>
                  ) : (
                    <a className={buttonVariants({ variant: "secondary", size: "icon" })} aria-label={`Baixar ${FILE_KIND_LABEL[f.kind] ?? f.fileName}`} href={fileUrl(f.id)}>
                      <Download className="size-[18px]" aria-hidden />
                    </a>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title={running ? "Os arquivos aparecem aqui quando ficarem prontos" : expired ? "Arquivos expirados" : "Nenhum arquivo gerado"}>
            {expired ? `O prazo de guarda terminou e os arquivos foram apagados. ${canReprint && !invalid ? "Use Reimprimir para gerar de novo." : ""}` : null}
          </EmptyState>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {hasLabels && operate && !invalid && available.length > 0 ? (
            <Button onClick={() => setDialog("send")}>
              <MessageCircle className="size-4" aria-hidden />
              Enviar pelo WhatsApp
            </Button>
          ) : null}
          {hasLabels && operate && !invalid && !allPrinted ? (
            <Button variant="secondary" onClick={() => setDialog("print")}>
              <Printer className="size-4" aria-hidden />
              Confirmar impressão
            </Button>
          ) : null}
          {(batch.status === "PARTIAL" || batch.status === "FAILED") && operate ? (
            <Button variant="secondary" onClick={() => setDialog("retry")}>
              <RotateCcw className="size-4" aria-hidden />
              Tentar pendentes novamente
            </Button>
          ) : null}
          {canReprint && !invalid ? (
            <Button variant="ghost" onClick={() => setDialog("reprint")}>
              Reimprimir
            </Button>
          ) : null}
        </div>
      </Card>

      <Card
        flush
        title="Envios do lote"
        description={[
          `${batch.counts.generated} com etiqueta`,
          batch.counts.failed ? `${batch.counts.failed} com falha` : "",
          batch.counts.pending ? `${batch.counts.pending} pendentes` : "",
          batch.counts.invalidated ? `${batch.counts.invalidated} invalidados` : "",
        ]
          .filter(Boolean)
          .join(", ")}
      >
        <DataTable
          label="Envios do lote"
          columns={columns}
          data={batch.items}
          rowKey={(i) => i.shipmentId}
          card={(i) => (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold tabular-nums">{i.shipmentExternalId}</span>
                <StatusBadge status={batchItemStatus(i.status)} />
              </div>
              <p className="text-[13px] text-muted">
                {plural(i.orderExternalIds.length, "pedido", "pedidos")}, {plural(i.units, "unidade", "unidades")}, página {pages(i)}
              </p>
              <p className="text-xs text-muted">Impressão: {printStatus(i.printStatus).label.toLowerCase()}</p>
              {i.errorMessage ? <p className="text-xs text-danger">{i.errorMessage}</p> : null}
            </>
          )}
        />
      </Card>

      {deliveries.data && deliveries.data.items.length > 0 ? (
        <Card title="Envios pelo WhatsApp">
          <ul className="divide-y divide-border">
            {deliveries.data.items.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  {d.recipientName}
                  <span className="block text-xs text-muted">{formatDateTime(d.sentAt ?? d.createdAt, tz)}</span>
                </span>
                <StatusBadge status={deliveryStatus(d.status)} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <SendDialog batch={batch} open={dialog === "send"} onClose={close} />
      <ReprintDialog batch={batch} open={dialog === "reprint"} onClose={close} />
      <ConfirmPrintDialog batch={batch} open={dialog === "print"} onClose={close} />
      <ConfirmDialog
        open={dialog === "retry"}
        onClose={close}
        title="Tentar pendentes novamente"
        confirm="Tentar novamente"
        onConfirm={async () => {
          await api("POST", `/batches/${batch.id}/retry`);
          await refresh("/batches", "/shipments");
          toast("Nova tentativa na fila.");
        }}
      >
        <p>Só os envios sem etiqueta serão processados. As etiquetas já geradas não mudam.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={download !== null}
        onClose={() => setDownload(null)}
        title="Baixar arquivo de lote parcial"
        confirm="Baixar mesmo assim"
        onConfirm={async () => window.location.assign(fileUrl(download!.id))}
      >
        <PartialNotice batch={batch} />
      </ConfirmDialog>
    </>
  );
}
