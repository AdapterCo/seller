import { CircleCheckBig, Clock, Layers, RefreshCw, Tags } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert, Card, EmptyState, ErrorState, MetricCard, Metrics, PageHeader, PageSkeleton, StatusBadge } from "../../components/shared";
import { ConfirmDialog } from "../../components/shared/confirm";
import { DataTable, Pagination, type Column } from "../../components/tables";
import { Button, buttonVariants } from "../../components/ui/button";
import { Field, SelectField } from "../../components/ui/form";
import { useToast } from "../../components/ui/toast";
import { accountName, useAccounts, useDebounced, useGet, useIsMobile, usePaged, useRefresh, useSelectedAccount } from "../../hooks/queries";
import { plural } from "../../lib/format";
import { labelStatus } from "../../lib/status";
import { cn } from "../../lib/utils";
import { api, ApiError, type ShipmentRow, type ShipmentTotals } from "../../services/api";
import { useAuth } from "../../services/auth";

type Tab = "ELIGIBLE" | "WAITING" | "GENERATED" | "PROBLEMS";
const TABS: { id: Tab; label: string; states: string; count(t: ShipmentTotals): number }[] = [
  { id: "ELIGIBLE", label: "Disponíveis", states: "ELIGIBLE", count: (t) => t.eligible },
  { id: "WAITING", label: "Aguardando", states: "WAITING,RESERVED", count: (t) => t.waiting + t.reserved },
  { id: "GENERATED", label: "Geradas", states: "GENERATED", count: (t) => t.generated },
  { id: "PROBLEMS", label: "Problemas", states: "FAILED,INVALIDATED", count: (t) => t.failed + t.invalidated },
];
const EMPTY: Record<Tab, [string, string]> = {
  ELIGIBLE: ["Nenhuma etiqueta disponível", "Os envios aparecem aqui quando o pagamento é aprovado e o Mercado Livre libera a etiqueta."],
  WAITING: ["Nada aguardando", "Nenhum envio desta conta espera liberação."],
  GENERATED: ["Nenhuma etiqueta gerada", "As etiquetas geradas em lotes aparecem aqui."],
  PROBLEMS: ["Nenhum problema", "Falhas e etiquetas invalidadas aparecem aqui."],
};

const isEligible = (s: ShipmentRow) => s.labelApplicable && s.labelState === "ELIGIBLE";
const key = () => crypto.randomUUID();

function Products({ items }: { items: ShipmentRow["products"] }) {
  return (
    <>
      {items.slice(0, 3).map((p, i) => (
        <div key={i} className="max-w-[48ch]">
          <span className="font-medium">{p.quantity} × {p.sku ?? p.title}</span>
          {p.sku || p.variationLabel ? <span className="block truncate text-xs text-muted">{[p.sku ? p.title : null, p.variationLabel].filter(Boolean).join(", ")}</span> : null}
        </div>
      ))}
      {items.length > 3 ? <div className="text-xs text-muted">e mais {plural(items.length - 3, "item", "itens")}</div> : null}
    </>
  );
}

export default function Expedition() {
  const accounts = useAccounts();
  const { accountId: selectedId } = useSelectedAccount();
  const active = accounts.data?.items.filter((a) => a.status === "ACTIVE") ?? [];
  const account = active.find((a) => a.id === selectedId) ?? active[0];

  if (accounts.error && !accounts.data) return <ErrorState error={accounts.error} onRetry={() => void accounts.refetch()} />;
  if (!accounts.data) return <PageSkeleton />;
  if (!account)
    return (
      <>
        <PageHeader title="Central de expedição" />
        <Card>
          <EmptyState
            title="Nenhuma conta ativa"
            action={
              <Link to="/integracoes" className={buttonVariants({ className: "mt-2" })}>
                Ir para Integrações
              </Link>
            }
          >
            Conecte ou reconecte uma conta do Mercado Livre para gerar etiquetas.
          </EmptyState>
        </Card>
      </>
    );
  // A chave zera seleção e filtros ao mudar de conta: um lote nunca mistura contas.
  return <Queue key={account.id} accountId={account.id} name={accountName(account)} accounts={active.map((a) => ({ id: a.id, name: accountName(a) }))} requestedId={selectedId} />;
}

function Queue({ accountId, name, accounts, requestedId }: { accountId: string; name: string; accounts: { id: string; name: string }[]; requestedId: string }) {
  const { can } = useAuth();
  const { setAccountId } = useSelectedAccount();
  const navigate = useNavigate();
  const refresh = useRefresh();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("ELIGIBLE");
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim());
  const [selected, setSelected] = useState<Map<string, ShipmentRow>>(new Map());
  const [dialog, setDialog] = useState<"selected" | "all" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // A mesma chave vale enquanto o pedido não tiver resposta definitiva: repetir não cria outro lote.
  const idempotency = useRef(key());

  // Trocar de conta ou sair da tela desfaz a seleção: avisa em vez de perder em silêncio.
  const pending = useRef(0);
  pending.current = selected.size;
  useEffect(
    () => () => {
      if (pending.current > 0) toast("A seleção de envios foi desfeita.");
    },
    [toast],
  );

  const current = TABS.find((t) => t.id === tab)!;
  const totals = useGet<ShipmentTotals>(`/shipments/summary?accountId=${accountId}`, { refetchInterval: 60_000 });
  const list = usePaged<ShipmentRow>("/shipments", { accountId, applicable: "true", labelState: current.states, q });
  const canOperate = can("shipping:operate");
  const selectable = canOperate && tab === "ELIGIBLE";
  const rows = list.items ?? [];
  const pageRows = rows.filter(isEligible);
  const pageSelected = pageRows.filter((s) => selected.has(s.id)).length;
  const chosen = [...selected.values()];
  const chosenOrders = new Set(chosen.flatMap((s) => s.orderExternalIds)).size;
  const chosenUnits = chosen.reduce((n, s) => n + s.units, 0);

  const change = (update: (m: Map<string, ShipmentRow>) => void) => {
    const next = new Map(selected);
    update(next);
    setSelected(next);
    idempotency.current = key();
  };
  const toggle = (s: ShipmentRow) => change((m) => (m.has(s.id) ? m.delete(s.id) : m.set(s.id, s)));
  const togglePage = () => change((m) => pageRows.forEach((s) => (pageSelected === pageRows.length ? m.delete(s.id) : m.set(s.id, s))));
  const clear = () => change((m) => m.clear());

  async function generate(scope: "selected" | "all") {
    setNotice(null);
    try {
      const res = await api<{ batchId: string }>("POST", "/batches", {
        body: { accountId, ...(scope === "selected" ? { shipmentIds: chosen.map((s) => s.id) } : {}) },
        headers: { "Idempotency-Key": idempotency.current },
      });
      idempotency.current = key();
      setSelected(new Map());
      await refresh("/batches", "/shipments", "/dashboard");
      toast("Lote criado.");
      navigate(`/lotes/${res.batchId}`);
    } catch (err) {
      const e = err as ApiError;
      // Sem resposta ou falha do servidor: o lote pode ter sido criado. Mantém a chave para repetir com segurança.
      if (e.status === 0 || e.status >= 500) throw new ApiError(e.status, e.code, `${e.message} Se tentar de novo, o mesmo lote é usado: não haverá duplicidade.`, undefined, e.requestId);
      idempotency.current = key();
      if (e.status !== 409) throw err;
      setSelected(new Map());
      setNotice(`${e.message} A fila foi atualizada e a seleção foi desfeita. Selecione de novo os envios disponíveis.`);
      await refresh("/shipments", "/batches");
    }
  }

  const columns: Column<ShipmentRow>[] = [
    ...(selectable
      ? [
          {
            id: "select",
            header: () => (
              <input
                type="checkbox"
                aria-label="Selecionar os envios desta página"
                checked={pageRows.length > 0 && pageSelected === pageRows.length}
                ref={(el) => {
                  if (el) el.indeterminate = pageSelected > 0 && pageSelected < pageRows.length;
                }}
                disabled={pageRows.length === 0 || list.isPlaceholderData}
                onChange={togglePage}
              />
            ),
            cell: ({ row: { original: s } }) => <input type="checkbox" aria-label={`Selecionar envio ${s.externalId}`} checked={selected.has(s.id)} disabled={!isEligible(s)} onChange={() => toggle(s)} />,
          } satisfies Column<ShipmentRow>,
        ]
      : []),
    { id: "shipment", header: "Envio", cell: ({ row: { original: s } }) => <span className="font-medium tabular-nums">{s.externalId}</span> },
    { id: "orders", header: "Pedidos", cell: ({ row: { original: s } }) => <span className="tabular-nums">{s.orderExternalIds.join(", ")}</span>, meta: { className: "max-w-48 break-words" } },
    { id: "products", header: "Produtos", cell: ({ row: { original: s } }) => <Products items={s.products} /> },
    { id: "units", header: "Unidades", cell: ({ row: { original: s } }) => s.units, meta: { numeric: true } },
    {
      id: "state",
      header: "Situação",
      cell: ({ row: { original: s } }) => (
        <>
          <StatusBadge status={labelStatus(s.labelState)} />
          {s.labelReason && s.labelState !== "ELIGIBLE" ? <div className="mt-1 max-w-[36ch] text-xs text-muted">{s.labelReason}</div> : null}
          {s.labelState === "GENERATED" ? <div className="mt-1 text-xs text-muted">{s.printStatus === "CONFIRMED" ? "Impressão confirmada" : "Impressão não confirmada"}</div> : null}
        </>
      ),
    },
  ];

  const t = totals.data;
  return (
    <div className={cn(selected.size > 0 && "max-md:pb-40")}>
      <PageHeader title="Central de expedição" description={`Conta ${name}. Cada linha é um envio: pedidos do mesmo pacote usam uma única etiqueta.`}>
        {accounts.length > 1 ? (
          <SelectField label="Conta" value={accountId} onChange={(e) => setAccountId(e.target.value)} className="min-w-44">
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </SelectField>
        ) : null}
        <Button variant="secondary" loading={list.isFetching} onClick={() => void refresh("/shipments")}>
          <RefreshCw className="size-4" aria-hidden />
          Atualizar
        </Button>
      </PageHeader>

      {requestedId && requestedId !== accountId ? <Alert tone="warning">A conta escolhida no topo não está ativa. Mostrando {name}.</Alert> : null}
      {notice ? <Alert tone="warning">{notice}</Alert> : null}
      {totals.error ? <ErrorState error={totals.error} onRetry={() => void totals.refetch()} /> : null}

      <Metrics label="Situação das etiquetas da conta">
        <MetricCard label="Disponíveis" value={t?.eligible ?? "—"} icon={Tags} />
        <MetricCard label="Aguardando liberação" value={t?.waiting ?? "—"} icon={Clock} hint={t?.reserved ? `${plural(t.reserved, "envio", "envios")} em lote agora` : undefined} />
        <MetricCard label="Geradas" value={t?.generated ?? "—"} icon={CircleCheckBig} hint={t ? `${t.printConfirmed} com impressão confirmada` : undefined} />
        <MetricCard label="Lotes hoje" value={t?.batchesToday ?? "—"} icon={Layers} />
      </Metrics>

      <Card flush>
        <div className="flex flex-wrap items-end justify-between gap-4 px-5 pt-4 pb-4 max-md:px-4">
          <div role="group" aria-label="Filtrar por situação" className="flex flex-wrap gap-1 rounded-lg bg-subtle p-1">
            {TABS.map((x) => (
              <button
                key={x.id}
                type="button"
                aria-pressed={tab === x.id}
                onClick={() => setTab(x.id)}
                className={cn("min-h-9 rounded-md px-3 text-[13px] font-medium text-muted max-md:min-h-11", tab === x.id && "bg-surface text-text shadow-sm")}
              >
                {x.label}
                {t ? <span className="ml-1.5 tabular-nums">{x.count(t)}</span> : null}
              </button>
            ))}
          </div>
          <div className="flex w-full flex-wrap items-end gap-3 md:w-auto">
            <Field label="Buscar" type="search" placeholder="Envio, pedido, SKU ou produto" maxLength={80} value={search} onChange={(e) => setSearch(e.target.value)} className="min-w-0 max-md:w-full md:w-72" />
            {selectable && t && t.eligible > 0 ? (
              <Button variant="secondary" onClick={() => setDialog("all")}>
                Gerar lote com todos ({t.eligible})
              </Button>
            ) : null}
          </div>
        </div>

        {list.error && !list.items ? (
          <div className="px-5">
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          </div>
        ) : !list.items ? (
          <div className="px-5 pb-5">
            <PageSkeleton metrics={false} />
          </div>
        ) : rows.length === 0 ? (
          q ? (
            <EmptyState
              title="Nada encontrado"
              action={
                <Button variant="secondary" onClick={() => setSearch("")}>
                  Limpar busca
                </Button>
              }
            >
              Nenhum envio desta situação combina com “{q}”.
            </EmptyState>
          ) : (
            <EmptyState title={EMPTY[tab][0]}>{EMPTY[tab][1]}</EmptyState>
          )
        ) : (
          <>
            {selectable ? <PageSelect count={pageRows.length} selected={pageSelected} onToggle={togglePage} /> : null}
            <DataTable
              label="Envios"
              columns={columns}
              data={rows}
              rowKey={(s) => s.id}
              isSelected={(s) => selected.has(s.id)}
              stale={list.isPlaceholderData}
              card={(s) => (
                <label className="flex gap-3">
                  {selectable ? (
                    <span className="-m-2 grid size-11 flex-none place-items-center">
                      <input type="checkbox" aria-label={`Selecionar envio ${s.externalId}`} checked={selected.has(s.id)} disabled={!isEligible(s)} onChange={() => toggle(s)} />
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold tabular-nums">{s.externalId}</span>
                      <StatusBadge status={labelStatus(s.labelState)} />
                    </span>
                    <Products items={s.products} />
                    <span className="mt-1 block text-xs text-muted">
                      {plural(s.orderExternalIds.length, "pedido", "pedidos")}, {plural(s.units, "unidade", "unidades")}
                    </span>
                    {s.labelReason && s.labelState !== "ELIGIBLE" ? <span className="block text-xs text-muted">{s.labelReason}</span> : null}
                  </span>
                </label>
              )}
            />
            <Pagination page={list.page} onPrevious={list.onPrevious} onNext={list.onNext} />
          </>
        )}
      </Card>

      {selected.size > 0 ? (
        <div
          role="region"
          aria-label="Envios selecionados"
          className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-5 py-3 shadow-lg max-md:fixed max-md:inset-x-0 max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] max-md:rounded-none max-md:px-4"
        >
          <p aria-live="polite">
            <strong>{plural(selected.size, "envio selecionado", "envios selecionados")}</strong>, {plural(chosenOrders, "pedido", "pedidos")}, {plural(chosenUnits, "unidade", "unidades")}
          </p>
          <div className="flex gap-2 max-md:w-full max-md:[&>*]:flex-1">
            <Button variant="secondary" onClick={clear}>
              Limpar seleção
            </Button>
            <Button onClick={() => setDialog("selected")}>Gerar lote PDF</Button>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={dialog !== null}
        onClose={() => setDialog(null)}
        title={dialog === "all" ? "Gerar lote com todos os disponíveis" : "Gerar lote de etiquetas"}
        confirm="Gerar lote"
        onConfirm={() => generate(dialog!)}
      >
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
          <dt className="text-muted">Conta</dt>
          <dd className="font-medium">{name}</dd>
          <dt className="text-muted">Envios</dt>
          <dd className="font-medium">{dialog === "all" ? `${t?.eligible ?? 0} disponíveis agora, em todas as páginas` : selected.size}</dd>
          {dialog === "selected" ? (
            <>
              <dt className="text-muted">Pedidos</dt>
              <dd className="font-medium">{chosenOrders}</dd>
              <dt className="text-muted">Unidades</dt>
              <dd className="font-medium">{chosenUnits}</dd>
            </>
          ) : null}
          <dt className="text-muted">Arquivos</dt>
          <dd className="font-medium">Etiquetas em PDF no formato original e lista de separação (PDF e CSV)</dd>
        </dl>
        <p className="mt-4 text-[13px] text-muted">
          {dialog === "all" ? "O sistema confere a fila na hora e usa todos os envios disponíveis. O total pode mudar." : "Cada envio é conferido de novo antes de gerar."} Gerar o PDF não confirma impressão nem despacho.
        </p>
      </ConfirmDialog>
    </div>
  );
}

/** No celular não há cabeçalho de tabela para marcar a página. */
function PageSelect({ count, selected, onToggle }: { count: number; selected: number; onToggle(): void }) {
  if (!useIsMobile()) return null;
  return (
    <label className="flex min-h-11 items-center gap-3 border-t border-border px-4">
      <input
        type="checkbox"
        checked={count > 0 && selected === count}
        ref={(el) => {
          if (el) el.indeterminate = selected > 0 && selected < count;
        }}
        onChange={onToggle}
      />
      Selecionar os envios desta página
    </label>
  );
}
