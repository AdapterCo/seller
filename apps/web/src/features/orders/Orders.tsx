import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Card, EmptyState, ErrorState, PageHeader, PageSkeleton, StatusBadge } from "../../components/shared";
import { DataTable, FilterBar, Pagination, type Column } from "../../components/tables";
import { Button, buttonVariants } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { Field, SelectField } from "../../components/ui/form";
import { accountName, useAccounts, useDebounced, usePaged, useSelectedAccount } from "../../hooks/queries";
import { formatDateTime, formatMoney, localDay, plural } from "../../lib/format";
import { ORDER_STATUS, orderStatus } from "../../lib/status";
import type { Order } from "../../services/api";
import { useAuth } from "../../services/auth";
import { OrderContent, shipmentBadge } from "./OrderDetail";

const units = (o: Order) => o.items.reduce((n, i) => n + i.quantity, 0);

function ItemsSummary({ order: o }: { order: Order }) {
  const first = o.items[0];
  if (!first) return <span className="text-muted">Sem itens</span>;
  return (
    <div className="max-w-[44ch]">
      {first.title}
      <span className="block text-xs text-muted">
        {[first.sku, first.variationLabel, o.items.length > 1 ? `e mais ${plural(o.items.length - 1, "item", "itens")}` : null].filter(Boolean).join(", ") || "Sem SKU"}
      </span>
    </div>
  );
}

function Shipments({ order: o }: { order: Order }) {
  if (o.shipments.length === 0) return <span className="text-muted">—</span>;
  return (
    <div className="flex flex-col items-start gap-1">
      {o.shipments.map((s) => (
        <StatusBadge key={s.id} status={shipmentBadge(s)} />
      ))}
    </div>
  );
}

export default function Orders() {
  const { me } = useAuth();
  const tz = me?.tenant.timezone ?? "America/Sao_Paulo";
  const { accountId, setAccountId } = useSelectedAccount();
  const accounts = useAccounts();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<string | null>(null);

  const get = (k: string) => params.get(k) ?? "";
  const set = (k: string, v: string) =>
    setParams(
      (p) => {
        if (v) p.set(k, v);
        else p.delete(k);
        return p;
      },
      { replace: true },
    );
  const [search, setSearch] = useState(get("q"));
  const q = useDebounced(search.trim());
  useEffect(() => {
    if (q !== get("q")) set("q", q);
    // Só o texto já digitado (com atraso) vai para o endereço.
  }, [q]);

  // Sem período no endereço: últimos 7 dias. "tudo" mostra o histórico inteiro.
  const all = get("periodo") === "tudo";
  const from = get("de") || (all ? "" : localDay(-6, tz));
  const to = get("ate") || (all ? "" : localDay(0, tz));
  const list = usePaged<Order>("/orders", { accountId, from, to, status: get("status"), logistic: get("logistica"), q: get("q") });
  const filtered = params.size > 0;
  const clear = () => {
    setSearch("");
    setParams({}, { replace: true });
  };
  const many = (accounts.data?.items.length ?? 0) > 1;
  const accountOf = (o: Order) => {
    const a = accounts.data?.items.find((x) => x.id === o.accountId);
    return a ? accountName(a) : "";
  };

  const columns: Column<Order>[] = [
    {
      id: "order",
      header: "Pedido",
      cell: ({ row: { original: o } }) => (
        <>
          <button type="button" className="link min-h-6 tabular-nums" onClick={() => setOpen(o.id)}>
            {o.externalId}
          </button>
          {many ? <div className="text-xs text-muted">{accountOf(o)}</div> : null}
        </>
      ),
    },
    { id: "date", header: "Data", cell: ({ row: { original: o } }) => <span className="whitespace-nowrap">{formatDateTime(o.dateCreated, tz)}</span> },
    { id: "items", header: "Produtos", cell: ({ row: { original: o } }) => <ItemsSummary order={o} /> },
    { id: "units", header: "Unidades", cell: ({ row: { original: o } }) => units(o), meta: { numeric: true } },
    { id: "gross", header: "Valor bruto", cell: ({ row: { original: o } }) => <span className="whitespace-nowrap">{formatMoney(o.totalAmount, o.currency)}</span>, meta: { numeric: true } },
    { id: "status", header: "Pagamento", cell: ({ row: { original: o } }) => <StatusBadge status={orderStatus(o.status)} /> },
    { id: "shipment", header: "Envio", cell: ({ row: { original: o } }) => <Shipments order={o} /> },
  ];

  return (
    <>
      <PageHeader title="Pedidos" description={`Vendas pela data de criação, no fuso ${tz}. Começa pelas mais recentes.`} />
      <Card flush>
        <FilterBar>
          <Field label="Buscar" type="search" placeholder="Pedido, SKU ou produto" maxLength={80} value={search} onChange={(e) => setSearch(e.target.value)} />
          {many ? (
            <SelectField label="Conta" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Todas</option>
              {accounts.data?.items.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a)}
                </option>
              ))}
            </SelectField>
          ) : null}
          <Field label="De" type="date" value={from} max={to || undefined} onChange={(e) => set("de", e.target.value)} />
          <Field label="Até" type="date" value={to} min={from || undefined} onChange={(e) => set("ate", e.target.value)} />
          <SelectField label="Pagamento e situação" value={get("status")} onChange={(e) => set("status", e.target.value)}>
            <option value="">Todos</option>
            {Object.entries(ORDER_STATUS).map(([k, s]) => (
              <option key={k} value={k}>
                {s.label}
              </option>
            ))}
          </SelectField>
          <SelectField label="Logística" value={get("logistica")} onChange={(e) => set("logistica", e.target.value)}>
            <option value="">Todas</option>
            <option value="seller">Envio pelo vendedor</option>
            <option value="full">Full</option>
          </SelectField>
          {all ? null : (
            <Button variant="ghost" onClick={() =>
                setParams(
                  (p) => {
                    p.delete("de");
                    p.delete("ate");
                    p.set("periodo", "tudo");
                    return p;
                  },
                  { replace: true },
                )
              }>
              Todo o período
            </Button>
          )}
          {filtered ? (
            <Button variant="ghost" onClick={clear}>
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
          accounts.data?.items.length === 0 ? (
            <EmptyState
              title="Nenhuma conta conectada"
              action={
                <Link to="/integracoes" className={buttonVariants({ className: "mt-2" })}>
                  Ir para Integrações
                </Link>
              }
            >
              Os pedidos aparecem aqui depois de conectar o Mercado Livre.
            </EmptyState>
          ) : (
            <EmptyState
              title="Nenhum pedido encontrado"
              action={
                filtered ? (
                  <Button variant="secondary" onClick={clear}>
                    Limpar filtros
                  </Button>
                ) : null
              }
            >
              Mude o período ou os filtros.
            </EmptyState>
          )
        ) : (
          <>
            <DataTable
              label="Pedidos"
              columns={columns}
              data={list.items}
              rowKey={(o) => o.id}
              stale={list.isPlaceholderData}
              card={(o) => (
                <Link to={`/pedidos/${o.id}`} className="block">
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-semibold tabular-nums">{o.externalId}</span>
                    <span className="font-semibold tabular-nums">{formatMoney(o.totalAmount, o.currency)}</span>
                  </span>
                  <ItemsSummary order={o} />
                  <span className="block text-xs text-muted">
                    {formatDateTime(o.dateCreated, tz)}, {plural(units(o), "unidade", "unidades")}
                  </span>
                  <span className="mt-1 flex flex-wrap gap-1">
                    <StatusBadge status={orderStatus(o.status)} />
                    {o.shipments.map((s) => (
                      <StatusBadge key={s.id} status={shipmentBadge(s)} />
                    ))}
                  </span>
                </Link>
              )}
            />
            <Pagination page={list.page} onPrevious={list.onPrevious} onNext={list.onNext} />
          </>
        )}
      </Card>
      <Dialog
        open={open !== null}
        onClose={() => setOpen(null)}
        side="right"
        title={`Pedido ${list.items?.find((o) => o.id === open)?.externalId ?? ""}`}
      >
        {open ? <OrderContent id={open} /> : null}
      </Dialog>
    </>
  );
}
