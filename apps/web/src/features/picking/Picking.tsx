import { Download } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Alert, Card, EmptyState, ErrorState, MetricCard, Metrics, PageHeader, PageSkeleton } from "../../components/shared";
import { DataTable, Pagination, type Column } from "../../components/tables";
import { buttonVariants } from "../../components/ui/button";
import { Field, SelectField } from "../../components/ui/form";
import { useGet, usePaged, useSelectedAccount } from "../../hooks/queries";
import { formatDateTime, plural } from "../../lib/format";
import { fileUrl, type BatchDetail, type BatchSummary, type Picking as PickingData } from "../../services/api";
import { useAuth } from "../../services/auth";
import { batchName, isRunning } from "../batches/Batches";

type Line = PickingData["lines"][number];

const columns: Column<Line>[] = [
  { accessorKey: "sku", header: "SKU", sortUndefined: "last", cell: ({ row: { original: l } }) => (l.sku ? <span className="font-medium">{l.sku}</span> : <span className="text-muted">Sem SKU ({l.variationId ? `${l.itemId}/${l.variationId}` : l.itemId})</span>) },
  { accessorKey: "title", header: "Produto" },
  { accessorKey: "variationLabel", header: "Variação", cell: ({ row: { original: l } }) => l.variationLabel ?? "—" },
  { accessorKey: "units", header: "Quantidade", cell: ({ row: { original: l } }) => <strong className="text-base">{l.units}</strong>, meta: { numeric: true } },
  { id: "orders", header: "Pedidos", enableSorting: false, cell: ({ row: { original: l } }) => l.orders.join(", "), meta: { className: "max-w-56 break-words tabular-nums" } },
  { id: "shipments", header: "Envios", enableSorting: false, cell: ({ row: { original: l } }) => l.shipments.join(", "), meta: { className: "max-w-56 break-words tabular-nums" } },
];

/** Lista do lote como foi gerada (snapshot do servidor); nunca recalculada a partir dos pedidos atuais. */
export default function Picking() {
  const { me } = useAuth();
  const { accountId } = useSelectedAccount();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const tz = me?.tenant.timezone;

  const list = usePaged<BatchSummary>("/batches", { accountId }, 30);
  const options = (list.items ?? []).filter((b) => b.counts.generated > 0);
  const requested = params.get("lote");
  const batchId = requested ?? options[0]?.id ?? null;
  const batch = useGet<BatchDetail>(batchId ? `/batches/${batchId}` : null);
  const picking = useGet<PickingData>(batchId ? `/batches/${batchId}/picking` : null);

  const b = batch.data;
  const p = picking.data;
  const term = search.trim().toLocaleLowerCase("pt-BR");
  const lines = p?.lines.filter((l) => !term || [l.sku, l.title, l.variationLabel].some((v) => v?.toLocaleLowerCase("pt-BR").includes(term))) ?? [];
  const files = b?.files.filter((f) => f.available && f.canDownload && (f.kind === "PICKING_PDF" || f.kind === "PICKING_CSV")) ?? [];
  const error = list.error ?? batch.error ?? picking.error;

  return (
    <>
      <PageHeader title="Lista de separação" description="Produtos de um lote já gerado, agrupados por SKU e variação.">
        {options.length > 0 ? (
          <SelectField label="Lote" className="w-72 max-md:w-full" value={batchId ?? ""} onChange={(e) => setParams({ lote: e.target.value }, { replace: true })}>
            {b && !options.some((o) => o.id === b.id) ? (
              <option value={b.id}>
                {batchName(b)}, {formatDateTime(b.createdAt, tz)}
              </option>
            ) : null}
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {batchName(o)}
                {o.kind === "REPRINT" ? " (reimpressão)" : ""}, {formatDateTime(o.createdAt, tz)}
              </option>
            ))}
          </SelectField>
        ) : null}
      </PageHeader>

      {error ? (
        <ErrorState
          error={error}
          onRetry={() => {
            void list.refetch();
            void batch.refetch();
            void picking.refetch();
          }}
        />
      ) : null}
      {list.items && !batchId ? (
        <Card>
          <EmptyState
            title="Nenhum lote com etiquetas"
            action={
              <Link to="/expedicao" className={buttonVariants({ className: "mt-2" })}>
                Ir para a Expedição
              </Link>
            }
          >
            A lista de separação nasce junto com o lote.
          </EmptyState>
        </Card>
      ) : null}
      {!error && (!list.items || (batchId && (!b || !p))) ? <PageSkeleton /> : null}

      {b && p ? (
        <>
          {isRunning(b.status) ? <Alert tone="info">Este lote ainda está sendo gerado. A lista mostra só o que já tem etiqueta.</Alert> : null}
          {b.status === "INVALIDATED" ? <Alert>Este lote foi invalidado. Não separe por esta lista.</Alert> : null}
          {b.status === "PARTIAL" ? <Alert tone="warning">Lote parcial: a lista tem só os envios com etiqueta gerada.</Alert> : null}
          <Metrics label="Totais do lote">
            <MetricCard label="Produtos" value={p.lines.length} />
            <MetricCard label="Unidades" value={p.totalUnits} />
            <MetricCard label="Envios" value={p.totalShipments} />
            <MetricCard label="Pedidos" value={p.totalOrders} />
          </Metrics>
          <Card
            flush
            title={
              <Link className="link" to={`/lotes/${b.id}`}>
                {batchName(b)}
              </Link>
            }
            description={`${b.accountName}, ${formatDateTime(b.createdAt, tz)}`}
            actions={files.map((f) => (
              <a key={f.id} className={buttonVariants({ variant: f.kind === "PICKING_PDF" ? "primary" : "secondary" })} href={fileUrl(f.id)}>
                <Download className="size-4" aria-hidden />
                Baixar {f.kind === "PICKING_PDF" ? "PDF" : "CSV"}
              </a>
            ))}
          >
            <div className="px-5 pb-4 max-md:px-4">
              <Field label="Buscar" type="search" placeholder="SKU ou produto" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-md" />
            </div>
            {files.length === 0 && !isRunning(b.status) ? <p className="px-5 pb-4 text-[13px] text-muted">Os arquivos desta lista expiraram ou não estão disponíveis para o seu papel.</p> : null}
            {lines.length === 0 ? (
              <EmptyState title={term ? "Nada encontrado" : "Nenhum produto com etiqueta neste lote"} />
            ) : (
              <DataTable
                label="Produtos para separar"
                columns={columns}
                data={lines}
                rowKey={(l) => l.key}
                sortable
                card={(l) => (
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-semibold">{l.sku ?? "Sem SKU"}</p>
                      <p>{l.title}</p>
                      {l.variationLabel ? <p className="text-[13px] text-muted">{l.variationLabel}</p> : null}
                      <p className="text-xs text-muted">
                        {plural(l.orders.length, "pedido", "pedidos")}, {plural(l.shipments.length, "envio", "envios")}
                      </p>
                    </div>
                    <span className="text-2xl font-bold tabular-nums">{l.units}</span>
                  </div>
                )}
              />
            )}
          </Card>
        </>
      ) : null}
      {list.items && (list.onNext || list.onPrevious) ? (
        <Card flush title="Lotes mais antigos" description="Muda as opções do seletor de lote.">
          <Pagination page={list.page} onPrevious={list.onPrevious} onNext={list.onNext} />
        </Card>
      ) : null}
    </>
  );
}
