import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatMoney, plural } from "../../lib/format";
import type { Money } from "../../services/api";

export interface SalesPoint {
  label: string;
  orders: number;
  gross: Money[];
}

const compact = (currency: string) => new Intl.NumberFormat("pt-BR", { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 });

/** Faturamento bruto por hora ou dia, em uma moeda. Outras moedas aparecem na tabela, sem somar. */
export default function SalesChart({ data, currency }: { data: SalesPoint[]; currency: string }) {
  const amount = (p: SalesPoint) => Number(p.gross.find((g) => g.currency === currency)?.amount ?? 0);
  const axis = compact(currency);
  const points = data.map((p) => ({ ...p, value: amount(p) }));
  return (
    <>
      <div className="h-64" aria-hidden>
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 600, height: 256 }}>
          <BarChart data={points} margin={{ top: 8, right: 0, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--muted)", fontSize: 12 }} minTickGap={16} />
            <YAxis tickFormatter={(v: number) => axis.format(v)} tickLine={false} axisLine={false} tick={{ fill: "var(--muted)", fontSize: 12 }} width={72} />
            <Tooltip
              cursor={{ fill: "var(--subtle)" }}
              content={({ active, payload }) => {
                const p = payload?.[0]?.payload as (typeof points)[number] | undefined;
                return active && p ? (
                  <div className="rounded-lg border border-border bg-surface px-3 py-2 text-[13px] shadow-lg">
                    <div className="text-muted">{p.label}</div>
                    <div className="font-semibold tabular-nums">{formatMoney(String(p.value), currency)}</div>
                    <div>{plural(p.orders, "pedido", "pedidos")}</div>
                  </div>
                ) : null;
              }}
            />
            <Bar dataKey="value" fill="var(--primary)" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <details className="mt-3 text-[13px]">
        <summary className="inline-flex min-h-9 items-center text-muted">Ver os dados em tabela</summary>
        <div className="max-h-64 overflow-auto">
          <table className="w-full">
            <thead className="text-left text-muted">
              <tr>
                <th className="py-1 font-medium">Período</th>
                <th className="py-1 text-right font-medium">Pedidos</th>
                <th className="py-1 text-right font-medium">Bruto</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {data.map((p) => (
                <tr key={p.label} className="border-t border-border">
                  <td className="py-1">{p.label}</td>
                  <td className="py-1 text-right">{p.orders}</td>
                  <td className="py-1 text-right">{p.gross.length ? p.gross.map((g) => formatMoney(g.amount, g.currency)).join(" + ") : formatMoney("0", currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
