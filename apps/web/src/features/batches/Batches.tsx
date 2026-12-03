import { Link, useSearchParams } from "react-router";
import { Card, EmptyState, ErrorState, PageHeader, PageSkeleton, StatusBadge } from "../../components/shared";
import { DataTable, FilterBar, Pagination, type Column } from "../../components/tables";
import { Button, buttonVariants } from "../../components/ui/button";
import { Field, SelectField } from "../../components/ui/form";
import { pollInterval, usePaged, useSelectedAccount } from "../../hooks/queries";
import { formatDateTime, plural } from "../../lib/format";
import { BATCH_STATUS, batchStatus } from "../../lib/status";
import type { BatchSummary } from "../../services/api";
import { useAuth } from "../../services/auth";

export const batchName = (b: { number: number | null; id: string }) => `Lote ${b.number ?? b.id.slice(0, 8)}`;
export const isRunning = (s: BatchSummary["status"] | undefined) => s === "PENDING" || s === "PROCESSING";

const created = (b: BatchSummary) => (b.origin === "SCHEDULED" ? "Agendado" : "Manual");

export function BatchCounts({ batch: b }: { batch: BatchSummary }) {
  const parts = [`${b.counts.generated} de ${b.shipmentCount} geradas`, b.counts.failed ? `${b.counts.failed} com falha` : null, b.counts.invalidated ? `${b.counts.invalidated} invalidadas` : null];
  return <>{parts.filter(Boolean).join(", ")}</>;
}

export default function Batches() {
  const { me } = useAuth();
  const { accountId } = useSelectedAccount();
  const [params, setParams] = useSearchParams();
  const filter = (k: string) => params.get(k) ?? "";
  const set = (k: string, v: string) =>
    setParams(
      (p) => {
        if (v) p.set(k, v);
        else p.delete(k);
        return p;
      },
      { replace: true },
    );
  const filters = { accountId, status: filter("status"), from: filter("from"), to: filter("to") };
  const filtered = !!(filters.status || filters.from || filters.to);
  const list = usePaged<BatchSummary>("/batches", filters, 30, {
    refetchInterval: (q) => (q.state.data?.items.some((b) => isRunning(b.status)) ? pollInterval(q.state.dataUpdateCount) : false),
  });

  const columns: Column<BatchSummary>[] = [
    {
      id: "name",
      header: "Lote",
      cell: ({ row: { original: b } }) => (
        <>
          <Link className="link" to={`/lotes/${b.id}`}>
            {batchName(b)}
          </Link>
          {b.kind === "REPRINT" ? <div className="text-xs text-muted">Reimpressão</div> : null}
        </>
      ),
    },
    { id: "created", header: "Criado em", cell: ({ row: { original: b } }) => formatDateTime(b.createdAt, me?.tenant.timezone) },
    { id: "account", header: "Conta", cell: ({ row: { original: b } }) => b.accountName },
    { id: "origin", header: "Origem", cell: ({ row: { original: b } }) => created(b) },
    { id: "author", header: "Autor", cell: ({ row: { original: b } }) => b.createdByName ?? "Sistema" },
    { id: "shipments", header: "Envios", cell: ({ row: { original: b } }) => b.shipmentCount, meta: { numeric: true } },
    {
      id: "status",
      header: "Situação",
      cell: ({ row: { original: b } }) => (
        <>
          <StatusBadge status={batchStatus(b.status)} />
          <div className="mt-1 text-xs text-muted">
            <BatchCounts batch={b} />
          </div>
        </>
      ),
    },
  ];

  return (
    <>
      <PageHeader title="Lotes" description="Histórico de etiquetas geradas, com os arquivos de cada lote.">
        <Link to="/expedicao" className={buttonVariants()}>
          Novo lote
        </Link>
      </PageHeader>
      <Card flush>
        <FilterBar>
          <SelectField label="Situação" value={filters.status} onChange={(e) => set("status", e.target.value)}>
            <option value="">Todas</option>
            {Object.entries(BATCH_STATUS).map(([k, s]) => (
              <option key={k} value={k}>
                {s.label}
              </option>
            ))}
          </SelectField>
          <Field label="De" type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => set("from", e.target.value)} />
          <Field label="Até" type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => set("to", e.target.value)} />
          {filtered ? (
            <Button variant="ghost" onClick={() => setParams({}, { replace: true })}>
              Limpar filtros
            </Button>
          ) : null}
        </FilterBar>
        {list.error && !list.items ? (
          <div className="px-5">
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          </div>
        ) : !list.items ? (
          <div className="px-5 pb-5">
            <PageSkeleton metrics={false} />
          </div>
        ) : list.items.length === 0 ? (
          <EmptyState title={filtered ? "Nenhum lote com esses filtros" : "Nenhum lote gerado"}>{filtered ? "Mude ou limpe os filtros." : "Gere o primeiro lote na Central de expedição."}</EmptyState>
        ) : (
          <>
            <DataTable
              label="Lotes"
              columns={columns}
              data={list.items}
              rowKey={(b) => b.id}
              stale={list.isPlaceholderData}
              card={(b) => (
                <Link to={`/lotes/${b.id}`} className="block min-h-11">
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{batchName(b)}</span>
                    <StatusBadge status={batchStatus(b.status)} />
                  </span>
                  <span className="block text-[13px]">
                    {b.accountName}, {plural(b.shipmentCount, "envio", "envios")}
                  </span>
                  <span className="block text-xs text-muted">
                    {formatDateTime(b.createdAt, me?.tenant.timezone)}, {created(b).toLowerCase()}
                    {b.kind === "REPRINT" ? ", reimpressão" : ""}
                  </span>
                </Link>
              )}
            />
            <Pagination page={list.page} onPrevious={list.onPrevious} onNext={list.onNext} />
          </>
        )}
      </Card>
    </>
  );
}
