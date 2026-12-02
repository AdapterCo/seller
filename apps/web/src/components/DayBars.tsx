import { useState } from "react";
import { formatMoneyList, shortDay, type DaySeries } from "../services/api";

/**
 * Pedidos válidos por dia (série única: sem legenda; o título do cartão nomeia a série).
 * Barras finas com topo arredondado, grade recessiva, tooltip ao passar o mouse/focar e
 * tabela equivalente para leitores de tela.
 */
export function DayBars({ data, label = "Pedidos por dia" }: { data: DaySeries[]; label?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.orders));
  const step = data.length > 16 ? Math.ceil(data.length / 8) : 1;
  const active = hover !== null ? data[hover] : null;
  return (
    <figure className="daybars" aria-label={label}>
      <div className="daybars-tooltip" aria-live="polite">
        {active ? (
          <>
            <strong>{shortDay(active.day)}</strong> · {active.orders} pedidos · {active.units} un. · {formatMoneyList(active.gross)}
          </>
        ) : (
          <span className="muted">Passe o mouse sobre um dia para ver os valores</span>
        )}
      </div>
      <div className="daybars-plot" role="presentation" onMouseLeave={() => setHover(null)}>
        <span className="daybars-max muted small">{max}</span>
        {data.map((d, i) => (
          <button
            type="button"
            key={d.day}
            className={`daybars-col${hover === i ? " is-active" : ""}`}
            aria-label={`${shortDay(d.day)}: ${d.orders} pedidos`}
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
          >
            <span className="daybars-bar" style={{ height: `${(d.orders / max) * 100}%` }} />
            <span className="daybars-tick small muted">{i % step === 0 ? shortDay(d.day) : ""}</span>
          </button>
        ))}
      </div>
      <table className="sr-only">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th>Dia</th>
            <th>Pedidos</th>
            <th>Unidades</th>
            <th>Faturamento bruto</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.day}>
              <td>{shortDay(d.day)}</td>
              <td>{d.orders}</td>
              <td>{d.units}</td>
              <td>{formatMoneyList(d.gross)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
