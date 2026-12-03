import { Link, useParams } from "react-router";
import { Alert, Card, ErrorState, PageHeader, PageSkeleton, StatusBadge } from "../../components/shared";
import { useGet } from "../../hooks/queries";
import { formatDateTime, formatMoney } from "../../lib/format";
import { batchStatus, labelStatus, orderStatus, type Status } from "../../lib/status";
import type { Order, OrderDetail as Detail } from "../../services/api";
import { useAuth } from "../../services/auth";
import { batchName } from "../batches/Batches";

export const FULL: Status = { label: "Full", tone: "info" };
const NO_LABEL: Status = { label: "Sem etiqueta do vendedor", tone: "neutral" };
export const isFull = (o: Order) => o.shipments.some((s) => s.logisticType === "fulfillment");
export const shipmentBadge = (s: Order["shipments"][number]): Status => (s.logisticType === "fulfillment" ? FULL : s.labelApplicable ? labelStatus(s.labelState) : NO_LABEL);

/** Conteúdo do pedido, usado no painel lateral e na página. Sem dados do comprador. */
export function OrderContent({ id }: { id: string }) {
  const { me, can } = useAuth();
  const tz = me?.tenant.timezone;
  const { data: o, error, refetch } = useGet<Detail>(`/orders/${id}`);
  if (error && !o) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!o) return <PageSkeleton metrics={false} />;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge status={orderStatus(o.status)} />
        {isFull(o) ? <StatusBadge status={FULL} /> : null}
      </div>
      {isFull(o) ? <Alert tone="info">Pedido Full: o Mercado Livre separa e despacha. Não há etiqueta para imprimir.</Alert> : null}
      <dl className="mb-5 grid grid-cols-2 gap-4 md:grid-cols-3">
        <Info label="Conta" value={o.accountName} />
        <Info label="Data do pedido" value={formatDateTime(o.dateCreated, tz)} />
        <Info label="Valor bruto" value={formatMoney(o.totalAmount, o.currency)} />
        {o.packId ? <Info label="Pacote" value={o.packId} /> : null}
        {o.dateUpdated ? <Info label="Última mudança" value={formatDateTime(o.dateUpdated, tz)} /> : null}
        {o.cancelledAt ? <Info label="Cancelado em" value={formatDateTime(o.cancelledAt, tz)} /> : null}
      </dl>

      <h3 className="mb-1 font-semibold">Itens</h3>
      <ul className="mb-5 divide-y divide-border">
        {o.items.map((i, n) => (
          <li key={n} className="flex justify-between gap-4 py-2">
            <span className="min-w-0">
              {i.title}
              <span className="block text-xs text-muted">{[i.sku ? `SKU ${i.sku}` : "Sem SKU", i.variationLabel].filter(Boolean).join(", ")}</span>
            </span>
            <span className="text-right whitespace-nowrap tabular-nums">
              {i.quantity} × {formatMoney(i.unitPrice, o.currency)}
            </span>
          </li>
        ))}
      </ul>

      <h3 className="mb-1 font-semibold">Envios</h3>
      {o.shipments.length === 0 ? <p className="mb-5 text-muted">Nenhum envio informado pelo Mercado Livre.</p> : null}
      <ul className="mb-5 divide-y divide-border">
        {o.shipments.map((s) => (
          <li key={s.id} className="py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium tabular-nums">{s.externalId}</span>
              <StatusBadge status={shipmentBadge(s)} />
            </div>
            <p className="text-xs text-muted">
              Mercado Livre: {[s.status, s.substatus].filter(Boolean).join(", ") || "sem situação"}
              {s.labelReason ? `. ${s.labelReason}` : ""}
            </p>
            {s.labelState === "GENERATED" ? <p className="text-xs text-muted">{s.printStatus === "CONFIRMED" ? "Impressão confirmada" : "Impressão não confirmada"}</p> : null}
          </li>
        ))}
      </ul>

      {o.batches.length > 0 ? (
        <>
          <h3 className="mb-1 font-semibold">Histórico de lotes</h3>
          <ul className="divide-y divide-border">
            {o.batches.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  {can("shipping:operate") ? (
                    <Link className="link" to={`/lotes/${b.id}`}>
                      {batchName(b)}
                    </Link>
                  ) : (
                    batchName(b)
                  )}
                  <span className="block text-xs text-muted">{formatDateTime(b.createdAt, tz)}</span>
                </span>
                <StatusBadge status={batchStatus(b.status)} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

const Info = ({ label, value }: { label: string; value: string }) => (
  <div className="min-w-0">
    <dt className="text-xs text-muted">{label}</dt>
    <dd className="font-medium break-words">{value}</dd>
  </div>
);

export default function OrderPage() {
  const { orderId } = useParams();
  return (
    <>
      <PageHeader title="Pedido" />
      <Card>
        <OrderContent id={orderId!} />
      </Card>
    </>
  );
}
