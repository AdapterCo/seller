import { getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useIsMobile } from "../../hooks/queries";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { control } from "../ui/form";

declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData, TValue> {
    numeric?: boolean;
    className?: string;
  }
}

/**
 * Chama a função da coluna em vez de usá-la como componente (flexRender): as colunas são recriadas
 * a cada render, e um componente novo remontaria a célula, perdendo o foco do teclado.
 */
const render = <C extends object>(def: unknown, context: C): ReactNode => (typeof def === "function" ? (def as (c: C) => ReactNode)(context) : (def as ReactNode));

export type Column<T> = ColumnDef<T, unknown>;

/**
 * Tabela com rolagem confinada; no celular, se houver `card`, cada linha vira um cartão.
 * `sortable` só deve ser usado com o conjunto completo em memória (nunca sobre uma página).
 */
export function DataTable<T>({
  label,
  columns,
  data,
  rowKey,
  card,
  sortable,
  isSelected,
  stale,
}: {
  label: string;
  columns: Column<T>[];
  data: T[];
  rowKey(row: T): string;
  card?(row: T): ReactNode;
  sortable?: boolean;
  isSelected?(row: T): boolean;
  /** Dados da página anterior enquanto a nova carrega. */
  stale?: boolean;
}) {
  const mobile = useIsMobile();
  const [sorting, setSorting] = useState<SortingState>([]);
  const table = useReactTable({
    data,
    columns,
    getRowId: rowKey,
    getCoreRowModel: getCoreRowModel(),
    ...(sortable ? { getSortedRowModel: getSortedRowModel(), state: { sorting }, onSortingChange: setSorting } : {}),
    enableSorting: !!sortable,
  });

  if (mobile && card)
    return (
      <ul aria-label={label} aria-busy={stale} className={cn("divide-y divide-border border-t border-border", stale && "opacity-60")}>
        {table.getRowModel().rows.map((r) => (
          <li key={r.id} className={cn("px-4 py-3", isSelected?.(r.original) && "bg-info-bg")}>
            {card(r.original)}
          </li>
        ))}
      </ul>
    );

  return (
    <div className={cn("relative overflow-x-auto border-t border-border", stale && "opacity-60")} aria-busy={stale} role="region" aria-label={label} tabIndex={0}>
      <table className="w-full border-collapse text-[13px]">
        <thead>
          {table.getHeaderGroups().map((g) => (
            <tr key={g.id} className="bg-subtle/60 text-left text-muted">
              {g.headers.map((h) => {
                const sorted = h.column.getIsSorted();
                const Icon = sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ChevronsUpDown;
                return (
                  <th
                    key={h.id}
                    scope="col"
                    aria-sort={sorted ? (sorted === "asc" ? "ascending" : "descending") : undefined}
                    className={cn("px-3 py-2 font-medium whitespace-nowrap first:pl-5 last:pr-5", h.column.columnDef.meta?.numeric && "text-right")}
                  >
                    {h.column.getCanSort() ? (
                      <button type="button" onClick={h.column.getToggleSortingHandler()} className="inline-flex min-h-6 items-center gap-1 font-medium hover:text-text">
                        {render(h.column.columnDef.header, h.getContext())}
                        <Icon className="size-3.5" aria-hidden />
                      </button>
                    ) : (
                      render(h.column.columnDef.header, h.getContext())
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody className="divide-y divide-border">
          {table.getRowModel().rows.map((r) => (
            <tr key={r.id} className={cn("hover:bg-subtle/50", isSelected?.(r.original) && "bg-info-bg hover:bg-info-bg")}>
              {r.getVisibleCells().map((c) => (
                <td key={c.id} className={cn("px-3 py-2.5 align-top first:pl-5 last:pr-5", c.column.columnDef.meta?.numeric && "text-right tabular-nums", c.column.columnDef.meta?.className)}>
                  {render(c.column.columnDef.cell, c.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pagination({ page, onPrevious, onNext }: { page: number; onPrevious?: () => void; onNext?: () => void }) {
  if (page === 1 && !onNext) return null;
  return (
    <nav aria-label="Páginas" className="flex items-center justify-between gap-3 border-t border-border px-5 py-3 max-md:px-4">
      <span className="text-[13px] text-muted">Página {page}</span>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" disabled={!onPrevious} onClick={onPrevious}>
          <ChevronLeft className="size-4" aria-hidden />
          Anterior
        </Button>
        <Button variant="secondary" size="sm" disabled={!onNext} onClick={onNext}>
          Próxima
          <ChevronRight className="size-4" aria-hidden />
        </Button>
      </div>
    </nav>
  );
}

export const FilterBar = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-1 items-end gap-3 px-5 pt-4 pb-4 max-md:px-4 sm:grid-cols-2 md:flex md:flex-wrap md:[&>*]:w-44" role="search">
    {children}
  </div>
);

export const inlineControl = cn(control, "w-auto");
