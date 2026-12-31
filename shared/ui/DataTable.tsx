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
  /** Optional raw value used when exporting CSV/TSV/Markdown. Defaults to sortValue when present. */
  csvValue?: (row: T) => string | number | null | undefined;
  /** Optional ASCII-safe header used when exporting CSV. Defaults to header. */
  csvHeader?: string;
  /** Omit this column (e.g. action buttons) from CSV/TSV/Markdown exports. */
  csvExclude?: boolean;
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
  /** Show compact Export CSV, Copy TSV, and Copy MD buttons. Pass a string to set the downloaded filename stem. */
  exportCsv?: boolean | string;
  /** Optional custom CSV export handler invoked with the currently filtered and sorted rows. */
  onExportCsv?: (sortedRows: T[]) => void;
  /** Show a compact inline quick-filter input above the table. */
  filterable?: boolean;
}

function rawCellValue<T>(col: Column<T>, row: T): string {
  const raw = col.csvValue ? col.csvValue(row) : col.sortValue ? col.sortValue(row) : "";
  return raw === null || raw === undefined ? "" : String(raw);
}

/** Normalizes display typography into pure ASCII so CSV exports open cleanly in Excel and web parsers. */
export function sanitizeCsvText(value: string): string {
  return value
    .replace(/\u2192/g, "->")
    .replace(/\u2190/g, "<-")
    .replace(/\(\u00A3\)/g, "(GBP)")
    .replace(/\u00A3/g, "GBP")
    .replace(/[\u2212\u2013\u2014]/g, "-")
    .replace(/\u00B7/g, "|");
}

function escapeCsvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

function escapeTsvCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, " ");
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

export function buildCsv<T>(columns: Column<T>[], rows: T[]): string {
  const exportCols = columns.filter((c) => !c.csvExclude);
  const header = exportCols.map((c) => escapeCsvCell(sanitizeCsvText(c.csvHeader ?? c.header))).join(",");
  const lines = rows.map((row) => exportCols.map((c) => escapeCsvCell(sanitizeCsvText(rawCellValue(c, row)))).join(","));
  return [header, ...lines].join("\r\n");
}

export function buildTsv<T>(columns: Column<T>[], rows: T[]): string {
  const exportCols = columns.filter((c) => !c.csvExclude);
  const header = exportCols.map((c) => escapeTsvCell(c.header)).join("\t");
  const lines = rows.map((row) => exportCols.map((c) => escapeTsvCell(rawCellValue(c, row))).join("\t"));
  return [header, ...lines].join("\n");
}

export function buildMarkdown<T>(columns: Column<T>[], rows: T[]): string {
  const exportCols = columns.filter((c) => !c.csvExclude);
  const header = `| ${exportCols.map((c) => escapeMdCell(c.header)).join(" | ")} |`;
  const sep = `| ${exportCols.map((c) => (c.numeric ? "---:" : "---")).join(" | ")} |`;
  const lines = rows.map((row) => `| ${exportCols.map((c) => escapeMdCell(rawCellValue(c, row))).join(" | ")} |`);
  return [header, sep, ...lines].join("\n");
}

/** Triggers a browser download for a UTF-8 CSV file with a sanitized filename stem. */
export function downloadCsv(stem: string, csv: string): void {
  const cleanStem =
    stem
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "table";
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${cleanStem}.csv`;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function extractNodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join(" ");
  if (typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: ReactNode } }).props;
    return extractNodeText(props?.children);
  }
  return "";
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
  onExportCsv,
  filterable,
}: DataTableProps<T>) {
  const [sort, setSort] = useState<SortState | null>(initialSort ?? null);
  const [filter, setFilter] = useState("");
  const [copied, setCopied] = useState<"tsv" | "md" | null>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);

  const filtered = useMemo(() => {
    if (!filterable) return rows;
    const q = filter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) =>
      columns.some((col) => {
        const raw = rawCellValue(col, row);
        if (raw && raw.toLowerCase().includes(q)) return true;
        return extractNodeText(col.render(row)).toLowerCase().includes(q);
      }),
    );
  }, [rows, columns, filterable, filter]);

  const sorted = useMemo(() => {
    const col = sort ? columns.find((c) => c.key === sort.key) : undefined;
    if (!sort || !col?.sortValue) return filtered;
    const get = col.sortValue;
    const factor = sort.dir === "asc" ? 1 : -1;
    return filtered
      .map((row, i) => ({ row, i, val: get(row) }))
      .sort((x, y) => factor * compare(x.val, y.val) || x.i - y.i)
      .map((x) => x.row);
  }, [filtered, columns, sort]);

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
    if (onExportCsv) {
      onExportCsv(sorted);
      return;
    }
    const stem = typeof exportCsv === "string" && exportCsv.trim() ? exportCsv.trim() : label;
    downloadCsv(stem, buildCsv(columns, sorted));
  };

  const copyText = (kind: "tsv" | "md") => {
    const text = kind === "tsv" ? buildTsv(columns, sorted) : buildMarkdown(columns, sorted);
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(kind);
    setTimeout(() => setCopied((prev) => (prev === kind ? null : prev)), 1200);
  };

  const showToolbar = Boolean(filterable || (exportCsv && rows.length > 0));

  return (
    <div className="ui-table-wrap">
      {showToolbar && (
        <div className="ui-table-toolbar" style={{ gap: 4, alignItems: "center" }}>
          {filterable && (
            <input
              type="search"
              aria-label={`Filter ${label}`}
              placeholder="Filter..."
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              style={{
                marginRight: "auto",
                fontSize: 11,
                padding: "1px 6px",
                color: "var(--color-text)",
                background: "var(--color-surface)",
                border: "1px solid var(--color-border)",
                borderRadius: 2,
                maxWidth: 200,
              }}
            />
          )}
          {exportCsv && rows.length > 0 && (
            <>
              <button type="button" className="ui-table__export" onClick={doExportCsv}>
                Export CSV
              </button>
              <button type="button" className="ui-table__export" onClick={() => copyText("tsv")}>
                {copied === "tsv" ? "Copied TSV" : "Copy TSV"}
              </button>
              <button type="button" className="ui-table__export" onClick={() => copyText("md")}>
                {copied === "md" ? "Copied MD" : "Copy MD"}
              </button>
            </>
          )}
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
                onClick={
                  interactive
                    ? (e) => {
                        const target = e.target as HTMLElement | null;
                        if (target && target !== e.currentTarget && target.closest("button, a, input, select, textarea, label")) {
                          return;
                        }
                        onRowClick(row);
                      }
                    : undefined
                }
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
                    className={
                      [col.numeric ? "num" : "", t.accent?.includes(col.key) ? "ui-table__key-total" : ""]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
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
