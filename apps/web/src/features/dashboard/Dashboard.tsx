import { Banknote, Package, ShoppingBag, Tags } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Link } from "react-router";
import { Alert, Card, EmptyState, ErrorState, MetricCard, Metrics, PageHeader, PageSkeleton, Skeleton, StatusBadge } from "../../components/shared";
import { Button, buttonVariants } from "../../components/ui/button";
import { Field, SelectField } from "../../components/ui/form";
import { useToast } from "../../components/ui/toast";
import { useAccounts, useGet, useRefresh, useSelectedAccount } from "../../hooks/queries";
import { formatDateTime, formatLag, formatMoney, formatMoneyList, localDay, moneyVariation, plural, shortDay, variation } from "../../lib/format";
import { accountStatus, batchStatus, orderStatus } from "../../lib/status";
import { query } from "../../lib/utils";
import { api, type DashboardSummary, type Order, type Page, type Recipient, type Schedule } from "../../services/api";
import { useAuth } from "../../services/auth";
import { batchName } from "../batches/Batches";

const SalesChart = lazy(() => import("../../components/charts/SalesChart"));

type Period = "today" | "yesterday" | "7" | "30" | "custom";
const PERIODS: [Period, string, [number, number]][] = [
  ["today", "Hoje", [0, 0]],
  ["yesterday", "Ontem", [-1, -1]],
  ["7", "7 dias", [-6, 0]],
  ["30", "30 dias", [-29, 0]],
];
/** Sem sincronizar há mais que isso, os números podem estar velhos. */
const STALE_SECONDS = 30 * 60;

export default function Dashboard() {
  const { me, can } = useAuth();
  const tz = me?.tenant.timezone ?? "America/Sao_Paulo";
  const { accountId } = useSelectedAccount();
  const accounts = useAccounts();
  const [period, setPeriod] = useState<Period>("today");
  const [custom, setCustom] = useState({ from: localDay(-6, tz), to: localDay(0, tz) });

  const preset = PERIODS.find(([id]) => id === period)?.[2];
  const range = preset ? { from: localDay(preset[0], tz), to: localDay(preset[1], tz) } : custom;
  const valid = !!range.from && !!range.to && range.from <= range.to;
  const empty = accounts.data?.items.length === 0;
  const summary = useGet<DashboardSummary>(valid && !empty ? `/dashboard/summary?${query({ ...range, accountId })}` : null, { refetchInterval: 60_000 });
  const orders = useGet<Page<Order>>(empty ? null : `/orders?${query({ accountId, limit: 5 })}`, { refetchInterval: 60_000 });

  const data = summary.data;
  const s = data?.sales;
  const operate = can("shipping:operate");

  if (empty) return <Onboarding />;

  const oneDay = range.from === range.to;
  const base = period === "today" ? "contra ontem até a mesma hora" : period === "yesterday" ? "contra o dia anterior" : "contra o período anterior";
  const points = s ? (oneDay ? s.byHour.map((h) => ({ label: `${String(h.hour).padStart(2, "0")}h`, orders: h.orders, gross: h.gross })) : s.byDay.map((d) => ({ label: shortDay(d.day), orders: d.orders, gross: d.gross }))) : [];
  const attention = data?.accounts.filter((a) => a.status !== "ACTIVE") ?? [];
  const stale = data?.accounts.some((a) => a.status === "ACTIVE" && (a.lagSeconds === null || a.lagSeconds > STALE_SECONDS));

  return (
    <>
      <PageHeader title="Visão geral" description="Acompanhe suas vendas e sua operação.">
        <SelectField label="Período" value={period} onChange={(e) => setPeriod(e.target.value as Period)} className="w-40">
          {PERIODS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
          <option value="custom">Personalizado</option>
        </SelectField>
        {period === "custom" ? (
          <>
            <Field label="De" type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <Field label="Até" type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </>
        ) : null}
      </PageHeader>

      {!valid ? <Alert tone="warning">Escolha um período em que a primeira data venha antes da segunda.</Alert> : null}
      {summary.error ? <ErrorState error={summary.error} onRetry={() => void summary.refetch()} /> : null}
      {attention.length > 0 ? (
        <Alert tone="warning">
          {attention.map((a) => a.name).join(", ")}: reconecte para voltar a receber vendas.{" "}
          <Link className="link" to="/integracoes">
            Ver integrações
          </Link>
        </Alert>
      ) : null}
      {stale ? (
        <Alert tone="warning">
          Os números podem estar desatualizados. Última sincronização: {data?.lastSyncAt ? formatDateTime(data.lastSyncAt, tz) : "nenhuma"}.
        </Alert>
      ) : null}

      {!data && valid && !summary.error ? <PageSkeleton /> : null}
      {data && s ? (
        <>
          <Metrics label="Números do período">
            <MetricCard label="Faturamento bruto" value={formatMoneyList(s.gross)} icon={Banknote} change={moneyVariation(s.gross, s.previous.gross)} changeBase={base} />
            <MetricCard label="Pedidos" value={s.orders} icon={ShoppingBag} change={variation(s.orders, s.previous.orders)} changeBase={base} />
            <MetricCard label="Unidades vendidas" value={s.units} icon={Package} change={variation(s.units, s.previous.units)} changeBase={base} />
            <MetricCard label="Etiquetas disponíveis" value={data.backlog.available} icon={Tags} hint="Situação de agora, não do período" />
          </Metrics>

          <div className="grid grid-cols-1 gap-x-5 xl:grid-cols-[3fr_2fr]">
            <Card title={oneDay ? "Faturamento por hora" : "Faturamento por dia"} description={`${formatMoneyList(s.gross)} em ${plural(s.orders, "pedido", "pedidos")}. Não é lucro: tarifas, frete e impostos não são descontados.`}>
              {s.orders === 0 ? (
                <EmptyState title="Nenhuma venda no período" />
              ) : (
                <Suspense fallback={<Skeleton className="h-64" />}>
                  <SalesChart data={points} currency={s.gross[0]?.currency ?? "BRL"} />
                </Suspense>
              )}
            </Card>
            <Card title="Central de expedição" description="Situação de agora">
              <dl className="divide-y divide-border">
                <Line label="Disponíveis" value={data.backlog.available} />
                <Line label="Aguardando liberação" value={data.backlog.waiting} />
                <Line label="Geradas" value={data.backlog.generated} />
                <Line label="Geradas sem impressão confirmada" value={data.backlog.generatedNotPrinted} />
                {data.backlog.failed > 0 ? <Line label="Com falha" value={data.backlog.failed} danger /> : null}
                {data.batches.attention > 0 ? <Line label="Lotes que pedem atenção (7 dias)" value={data.batches.attention} danger /> : null}
              </dl>
              {operate ? (
                <Link to="/expedicao" className={buttonVariants({ className: "mt-4 w-full" })}>
                  Gerenciar expedição
                </Link>
              ) : null}
            </Card>
          </div>
        </>
      ) : null}

      <div className="grid grid-cols-1 gap-x-5 xl:grid-cols-[3fr_2fr]">
        <Card
          title="Últimos pedidos"
          actions={
            <Link to="/pedidos" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Ver todos
            </Link>
          }
        >
          {orders.error && !orders.data ? <ErrorState error={orders.error} onRetry={() => void orders.refetch()} /> : null}
          {!orders.data && !orders.error ? <Skeleton className="h-40" /> : null}
          {orders.data?.items.length === 0 ? <EmptyState title="Nenhum pedido importado" /> : null}
          <ul className="divide-y divide-border">
            {orders.data?.items.map((o) => (
              <li key={o.id} className="flex items-center justify-between gap-3 py-2.5">
                <span className="min-w-0">
                  <Link className="link tabular-nums" to={`/pedidos/${o.id}`}>
                    {o.externalId}
                  </Link>
                  <span className="block truncate text-xs text-muted">
                    {formatDateTime(o.dateCreated, tz)}
                    {o.items[0] ? `, ${o.items[0].title}` : ""}
                  </span>
                </span>
                <span className="flex flex-none flex-col items-end gap-1">
                  <span className="font-medium tabular-nums">{formatMoney(o.totalAmount, o.currency)}</span>
                  <StatusBadge status={orderStatus(o.status)} />
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <div>
          {s && s.topProducts.length > 0 ? (
            <Card title="Produtos mais vendidos" description="No período">
              <ol className="divide-y divide-border">
                {s.topProducts.map((p, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate">{p.title}</span>
                      <span className="text-xs text-muted">{[p.sku ?? "Sem SKU", p.variationLabel].filter(Boolean).join(", ")}</span>
                    </span>
                    <span className="whitespace-nowrap tabular-nums">{plural(p.units, "unidade", "unidades")}</span>
                  </li>
                ))}
              </ol>
            </Card>
          ) : null}
          {data ? <Health data={data} tz={tz} /> : null}
        </div>
      </div>
    </>
  );
}

const Line = ({ label, value, danger }: { label: string; value: number; danger?: boolean }) => (
  <div className="flex items-center justify-between gap-3 py-2">
    <dt className={danger ? "font-medium text-danger" : "text-muted"}>{label}</dt>
    <dd className="text-lg font-semibold tabular-nums">{value}</dd>
  </div>
);

function Health({ data, tz }: { data: DashboardSummary; tz: string }) {
  const { can } = useAuth();
  const refresh = useRefresh();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const active = data.accounts.filter((a) => a.status === "ACTIVE");

  async function sync() {
    setBusy(true);
    setError(null);
    try {
      for (const a of active) await api("POST", `/accounts/${a.id}/sync`, { body: {} });
      toast("Sincronização na fila.");
    } catch (err) {
      setError(err);
    } finally {
      await refresh("/accounts", "/dashboard");
      setBusy(false);
    }
  }

  return (
    <Card
      title="Saúde das integrações"
      actions={
        can("accounts:sync") && active.length > 0 ? (
          <Button variant="secondary" size="sm" loading={busy} onClick={() => void sync()}>
            Sincronizar agora
          </Button>
        ) : null
      }
    >
      {error ? <ErrorState error={error} /> : null}
      <ul className="divide-y divide-border">
        {data.accounts.map((a) => (
          <li key={a.id} className="py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{a.name}</span>
              <StatusBadge status={a.lastErrorMessage && a.status === "ACTIVE" ? { label: "Com falha", tone: "danger" } : accountStatus(a.status)} />
            </div>
            <p className="text-xs text-muted">Sincronizada {formatLag(a.lagSeconds)}</p>
            {a.lastErrorMessage ? <p className="text-xs text-danger">{a.lastErrorMessage}</p> : null}
          </li>
        ))}
        {can("shipping:operate") ? (
          <li className="py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Link className="link" to="/whatsapp">
                WhatsApp
              </Link>
              <StatusBadge status={data.deliveries.enabled ? { label: "Pronto para enviar", tone: "success" } : { label: "Sem envio", tone: "neutral" }} />
            </div>
            {data.deliveries.pending || data.deliveries.unknown || data.deliveries.failed ? (
              <p className="text-xs text-muted">
                {data.deliveries.pending} na fila, {data.deliveries.unknown} com resultado incerto, {data.deliveries.failed} com falha
              </p>
            ) : null}
          </li>
        ) : null}
      </ul>
      {data.batches.recent.length > 0 && can("shipping:operate") ? (
        <>
          <h3 className="mt-3 mb-1 text-[13px] font-semibold">Lotes recentes</h3>
          <ul className="divide-y divide-border">
            {data.batches.recent.map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-2 py-2">
                <span>
                  <Link className="link" to={`/lotes/${b.id}`}>
                    {batchName(b)}
                  </Link>
                  <span className="block text-xs text-muted">
                    {formatDateTime(b.createdAt, tz)}, {plural(b.shipmentCount, "envio", "envios")}
                  </span>
                </span>
                <StatusBadge status={batchStatus(b.status)} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </Card>
  );
}

/** Primeiro acesso: conectar é o único passo obrigatório. */
function Onboarding() {
  const { can } = useAuth();
  const operate = can("shipping:operate");
  const recipients = useGet<{ items: Recipient[] }>(operate ? "/recipients" : null);
  const schedules = useGet<{ items: Schedule[] }>("/schedules");
  const steps = [
    { title: "Conectar o Mercado Livre", text: "Você autoriza no site do Mercado Livre. Nenhuma senha é pedida aqui.", to: can("accounts:manage") ? "/integracoes" : null, done: false },
    { title: "Aguardar a primeira importação", text: "Pedidos e envios dos últimos dias chegam sozinhos.", to: null, done: false },
    { title: "Cadastrar um destinatário (opcional)", text: "Para receber resumos e documentos pelo WhatsApp.", to: can("recipients:manage") ? "/whatsapp" : null, done: !!recipients.data?.items.length },
    { title: "Criar um agendamento (opcional)", text: "Nada é enviado até você ativar.", to: can("schedules:manage") ? "/agendamentos" : null, done: !!schedules.data?.items.length },
  ];
  return (
    <>
      <PageHeader title="Visão geral" description="Faltam poucos passos para começar." />
      <Card>
        <ol className="divide-y divide-border">
          {steps.map((s, i) => (
            <li key={s.title} className="flex flex-wrap items-center gap-4 py-4">
              <span className="grid size-8 flex-none place-items-center rounded-full bg-info-bg font-semibold text-info">{i + 1}</span>
              <div className="min-w-0 flex-1 basis-60">
                <p className="font-semibold">{s.title}</p>
                <p className="text-muted">{s.text}</p>
              </div>
              {s.done ? (
                <StatusBadge status={{ label: "Feito", tone: "success" }} />
              ) : s.to ? (
                <Link to={s.to} className={buttonVariants({ variant: i === 0 ? "primary" : "secondary" })}>
                  {i === 0 ? "Conectar conta" : "Abrir"}
                </Link>
              ) : null}
            </li>
          ))}
        </ol>
        {can("accounts:manage") ? null : <p className="text-muted">Um administrador precisa conectar a conta.</p>}
      </Card>
    </>
  );
}
