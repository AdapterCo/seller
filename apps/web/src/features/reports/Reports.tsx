import { Download } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { useSearchParams } from "react-router";
import { Alert, Card, EmptyState, ErrorState, MetricCard, Metrics, PageHeader, PageSkeleton, Skeleton } from "../../components/shared";
import { DataTable, FilterBar, type Column } from "../../components/tables";
import { Button, buttonVariants } from "../../components/ui/button";
import { Field, SelectField } from "../../components/ui/form";
import { useToast } from "../../components/ui/toast";
import { accountName, useAccounts, useGet, useRefresh, useSelectedAccount } from "../../hooks/queries";
import { formatBytes, formatDateTime, formatMoney, formatMoneyList, localDay, plural, shortDay } from "../../lib/format";
import { ORDER_STATUS } from "../../lib/status";
import { query } from "../../lib/utils";
import { api, fileUrl, type SalesReport } from "../../services/api";
import { useAuth } from "../../services/auth";

const SalesChart = lazy(() => import("../../components/charts/SalesChart"));

interface ExportItem {
  id: string;
  fileName: string;
  bytes: number;
  createdAt: string;
  expiresAt: string | null;
  available: boolean;
}

type Product = SalesReport["products"][number];
type Account = SalesReport["byAccount"][number];

const productColumns: Column<Product>[] = [
  { accessorKey: "sku", header: "SKU", cell: ({ row: { original: p } }) => p.sku ?? <span className="text-muted">Sem SKU</span> },
  {
    accessorKey: "title",
    header: "Produto",
    cell: ({ row: { original: p } }) => (
      <div className="max-w-[56ch]">
        {p.title}
        <span className="block text-xs text-muted">{[p.variationLabel, p.variationId ? `${p.itemId}/${p.variationId}` : p.itemId].filter(Boolean).join(", ")}</span>
      </div>
    ),
  },
  { accessorKey: "units", header: "Unidades", meta: { numeric: true } },
  { accessorKey: "orders", header: "Pedidos", meta: { numeric: true } },
  { id: "gross", accessorFn: (p) => Number(p.gross), header: "Bruto", cell: ({ row: { original: p } }) => formatMoney(p.gross, p.currency), meta: { numeric: true, className: "whitespace-nowrap" } },
];
const accountColumns: Column<Account>[] = [
  { accessorKey: "name", header: "Conta" },
  { accessorKey: "orders", header: "Pedidos", meta: { numeric: true } },
  { accessorKey: "units", header: "Unidades", meta: { numeric: true } },
  { id: "gross", header: "Bruto", cell: ({ row: { original: a } }) => formatMoneyList(a.gross), meta: { numeric: true } },
];

/** Todos os pedidos válidos do período, inclusive Full. Diferente da separação, que é de um lote. */
export default function Reports() {
  const { me } = useAuth();
  const tz = me?.tenant.timezone ?? "America/Sao_Paulo";
  const { accountId, setAccountId } = useSelectedAccount();
  const accounts = useAccounts();
  const toast = useToast();
  const refresh = useRefresh();
  const [params, setParams] = useSearchParams();
  const [exporting, setExporting] = useState<"products" | "orders" | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [exported, setExported] = useState<{ fileId: string; fileName: string; rows: number } | null>(null);

  const set = (k: string, v: string) =>
    setParams(
      (p) => {
        if (v) p.set(k, v);
        else p.delete(k);
        return p;
      },
      { replace: true },
    );
  const from = params.get("de") ?? localDay(-6, tz);
  const to = params.get("ate") ?? localDay(0, tz);
  const status = params.get("status") ?? "";
  const valid = from <= to;
  const filters = { accountId, from, to, status };
  const report = useGet<SalesReport>(valid ? `/reports/sales?${query(filters)}` : null);
  const exports = useGet<{ items: ExportItem[] }>("/reports/exports");
  const r = report.data;

  async function exportCsv(type: "products" | "orders") {
    setExporting(type);
    setFailure(null);
    try {
      const body = { type, ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) };
      const res = await api<{ fileId: string; fileName: string; rows: number }>("POST", "/reports/export", { body });
      setExported(res);
      toast(`${plural(res.rows, "linha exportada", "linhas exportadas")}.`);
      await refresh("/reports/exports");
    } catch (err) {
      setFailure(err);
    } finally {
      setExporting(null);
    }
  }

  return (
    <>
      <PageHeader title="Relatórios" description={`Vendas pela data de criação do pedido, no fuso ${tz}. Até 366 dias por vez.`} />
      <Card flush>
        <FilterBar>
          {(accounts.data?.items.length ?? 0) > 1 ? (
            <SelectField label="Conta" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Todas</option>
              {accounts.data?.items.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a)}
                </option>
              ))}
            </SelectField>
          ) : null}
          <Field label="De" type="date" value={from} max={to} onChange={(e) => set("de", e.target.value)} />
          <Field label="Até" type="date" value={to} min={from} onChange={(e) => set("ate", e.target.value)} />
          <SelectField label="Situação" value={status} onChange={(e) => set("status", e.target.value)}>
            <option value="">Pedidos válidos</option>
            {Object.entries(ORDER_STATUS).map(([k, s]) => (
              <option key={k} value={k}>
                {s.label}
              </option>
            ))}
          </SelectField>
          {params.size > 0 ? (
            <Button variant="ghost" onClick={() => setParams({}, { replace: true })}>
              Limpar filtros
            </Button>
          ) : null}
        </FilterBar>
      </Card>

      {!valid ? <Alert tone="warning">A primeira data precisa vir antes da segunda.</Alert> : null}
      {report.error ? <ErrorState error={report.error} onRetry={() => void report.refetch()} /> : null}
      {!r && valid && !report.error ? <PageSkeleton /> : null}

      {r ? (
        <>
          <Metrics label="Números do período">
            <MetricCard label="Faturamento bruto" value={formatMoneyList(r.gross)} hint="Soma dos pedidos válidos, sem descontar tarifas, frete, impostos ou devoluções. Não é lucro." />
            <MetricCard label="Pedidos" value={r.orders} hint={`Inclui ${plural(r.fullOrders, "pedido Full", "pedidos Full")}. Aguardando pagamento: ${r.awaitingPayment}.`} />
            <MetricCard label="Unidades" value={r.units} hint={plural(r.distinctProducts, "produto diferente", "produtos diferentes")} />
            <MetricCard label="Cancelados" value={r.cancelled} hint="Não entram nos outros números" />
          </Metrics>

          <div className="grid grid-cols-1 gap-x-5 xl:grid-cols-[3fr_2fr]">
            <Card title="Faturamento por dia" description={`${formatMoneyList(r.gross)} em ${plural(r.orders, "pedido", "pedidos")}`}>
              {r.orders === 0 ? (
                <EmptyState title="Nenhuma venda no período" />
              ) : (
                <Suspense fallback={<Skeleton className="h-64" />}>
                  <SalesChart data={r.byDay.map((d) => ({ label: shortDay(d.day), orders: d.orders, gross: d.gross }))} currency={r.gross[0]?.currency ?? "BRL"} />
                </Suspense>
              )}
            </Card>
            <div>
              {r.byAccount.length > 0 ? (
                <Card flush title="Por conta">
                  <DataTable label="Vendas por conta" columns={accountColumns} data={r.byAccount} rowKey={(a) => a.accountId} />
                </Card>
              ) : null}
              <Card title="Exportar CSV" description="Abre no Excel. Não contém dados de compradores.">
                {failure ? <ErrorState error={failure} /> : null}
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" loading={exporting === "products"} disabled={!!exporting} onClick={() => void exportCsv("products")}>
                    Gerar por produto
                  </Button>
                  <Button variant="secondary" loading={exporting === "orders"} disabled={!!exporting} onClick={() => void exportCsv("orders")}>
                    Gerar por pedido
                  </Button>
                </div>
                {exported ? (
                  <Alert tone="success" className="mt-3 mb-0">
                    <a className="link" href={fileUrl(exported.fileId)}>
                      Baixar {exported.fileName}
                    </a>
                  </Alert>
                ) : null}
                {exports.error ? <ErrorState error={exports.error} onRetry={() => void exports.refetch()} /> : null}
                {exports.data && exports.data.items.length > 0 ? (
                  <details className="mt-3">
                    <summary className="inline-flex min-h-9 items-center text-[13px] text-muted">Exportações recentes ({exports.data.items.length})</summary>
                    <ul className="divide-y divide-border">
                      {exports.data.items.map((x) => (
                        <li key={x.id} className="flex items-center justify-between gap-3 py-2">
                          <span className="min-w-0">
                            <span className="block truncate">{x.fileName}</span>
                            <span className="text-xs text-muted">
                              {formatDateTime(x.createdAt, tz)}, {formatBytes(x.bytes)}
                              {x.available ? "" : ". Expirado: gere de novo."}
                            </span>
                          </span>
                          {x.available ? (
                            <a href={fileUrl(x.id)} aria-label={`Baixar ${x.fileName}`} className={buttonVariants({ variant: "secondary", size: "icon" })}>
                              <Download className="size-4" aria-hidden />
                            </a>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </Card>
            </div>
          </div>

          {r.products.length > 0 ? (
            <Card flush title={`Produtos (${r.distinctProducts})`} description={r.productsTruncated ? "Mostra os primeiros 1.000. O CSV por produto traz a lista completa." : undefined}>
              <DataTable label="Produtos vendidos" columns={productColumns} data={r.products} rowKey={(p) => `${p.key}-${p.currency}`} sortable={!r.productsTruncated} />
            </Card>
          ) : null}
        </>
      ) : null}
    </>
  );
}
