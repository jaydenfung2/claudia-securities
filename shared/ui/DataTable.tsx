import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import "./table.css";

export type SortValue = string | number | null;

export interface Column<T> {
  key: string;
  header: string;
  /** Numbers are right-aligned with tabular figures, text is left-aligned. */
  numeric?: boolean;
  render: (row: T) => ReactNode;
  /** Value to sort by. Omit to make the column unsortable. */
  sortValue?: (row: T) => SortValue;
  /** Optional raw value used when exporting CSV. Defaults to sortValue when present. */
  csvValue?: (row: T) => string | number | null | undefined;
  width?: string;
}

export interface TotalsRow {
  key: string;
  /** Cells by column key. Columns left out are blank. */
  cells: Record<string, ReactNode>;
  /** Column keys whose cell is the key total, shown in the accent colour. */
  accent?: string[];
}

export interface SortState {
  key: string;
  dir: "asc" | "desc";
}

export interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Accessible name of the table. */
  label: string;
  initialSort?: SortState;
  totals?: TotalsRow[];
  onRowClick?: (row: T) => void;
  selectedKey?: string | null;
  /** Extra class on a row, for example "muted" for cancelled trades. */
  rowClassName?: (row: T) => string | undefined;
  /** Show a compact Export CSV button. Pass a string to set the downloaded filename stem. */
  exportCsv?: boolean | string;
}

function escapeCsvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

export function buildCsv<T>(columns: Column<T>[], rows: T[]): string {
  const header = columns.map((c) => escapeCsvCell(c.header)).join(",");
  const lines = rows.map((row) =>
    columns
      .map((c) => {
        const raw = c.csvValue ? c.csvValue(row) : c.sortValue ? c.sortValue(row) : "";
        return escapeCsvCell(raw);
      })
      .join(","),
  );
  return [header, ...lines].join("\r\n");
}

const COLLATOR = new Intl.Collator("en-GB", { numeric: true, sensitivity: "base" });

function compare(a: SortValue, b: SortValue): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return COLLATOR.compare(String(a), String(b));
}

/**
 * Dense table (doc 07): sticky surface header, 22 px rows, sortable headers with a small
 * arrow, numbers right-aligned, optional bold totals rows. With `onRowClick`, rows are
 * focusable: Up and Down move between rows, Enter activates.
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  label,
  initialSort,
  totals,
  onRowClick,
  selectedKey,
  rowClassName,
  exportCsv,
}: DataTableProps<T>) {
  const [sort, setSort] = useState<SortState | null>(initialSort ?? null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);

  const sorted = useMemo(() => {
    const col = sort ? columns.find((c) => c.key === sort.key) : undefined;
    if (!sort || !col?.sortValue) return rows;
    const get = col.sortValue;
    const factor = sort.dir === "asc" ? 1 : -1;
    return rows
      .map((row, i) => ({ row, i, val: get(row) }))
      .sort((x, y) => factor * compare(x.val, y.val) || x.i - y.i)
      .map((x) => x.row);
  }, [rows, columns, sort]);

  const clickHeader = (col: Column<T>) => {
    if (!col.sortValue) return;
    setSort((prev) =>
      prev?.key === col.key ? { key: col.key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key: col.key, dir: "asc" },
    );
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTableRowElement>, row: T) => {
    if (e.key === "Enter") {
      e.preventDefault();
      onRowClick?.(row);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const trs = Array.from(bodyRef.current?.querySelectorAll<HTMLTableRowElement>("tr[data-row]") ?? []);
    const at = trs.indexOf(e.currentTarget);
    trs[at + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
  };

  const interactive = onRowClick !== undefined;
  const doExportCsv = () => {
    const csv = buildCsv(columns, sorted);
    const stem = (typeof exportCsv === "string" && exportCsv.trim() ? exportCsv.trim() : label)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "table";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${stem}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="ui-table-wrap">
      {exportCsv && rows.length > 0 && (
        <div className="ui-table-toolbar">
          <button type="button" className="ui-table__export" onClick={doExportCsv}>
            Export CSV
          </button>
        </div>
      )}
      <table className="ui-table" aria-label={label}>
        <thead>
          <tr>
            {columns.map((col) => {
              const active = sort?.key === col.key;
              return (
                <th
                  key={col.key}
                  scope="col"
                  className={col.numeric ? "num" : undefined}
                  style={col.width ? { width: col.width } : undefined}
                  aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                >
                  {col.sortValue ? (
                    <button type="button" className="ui-table__sort" onClick={() => clickHeader(col)}>
                      {col.header}
                      <span className="ui-table__arrow" aria-hidden="true">
                        {active ? (sort.dir === "asc" ? "▲" : "▼") : ""}
                      </span>
                    </button>
                  ) : (
                    col.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody ref={bodyRef}>
          {sorted.map((row, i) => {
            const key = rowKey(row);
            const selected = selectedKey === key;
            const classes = ["ui-table__row", selected ? "ui-table__row--selected" : "", rowClassName?.(row) ?? ""]
              .filter(Boolean)
              .join(" ");
            return (
              <tr
                key={key}
                data-row=""
                className={classes}
                aria-selected={interactive ? selected : undefined}
                tabIndex={interactive ? (selected || (i === 0 && !selectedKey) ? 0 : -1) : undefined}
                onClick={interactive ? () => onRowClick(row) : undefined}
                onKeyDown={interactive ? (e) => onKeyDown(e, row) : undefined}
              >
                {columns.map((col) => (
                  <td key={col.key} className={col.numeric ? "num" : undefined}>
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
        {totals && totals.length > 0 && (
          <tfoot>
            {totals.map((t) => (
              <tr key={t.key} className="ui-table__totals">
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={[col.numeric ? "num" : "", t.accent?.includes(col.key) ? "ui-table__key-total" : ""]
                      .filter(Boolean)
                      .join(" ") || undefined}
                  >
                    {t.cells[col.key] ?? null}
                  </td>
                ))}
              </tr>
            ))}
          </tfoot>
        )}
      </table>
    </div>
  );
}
