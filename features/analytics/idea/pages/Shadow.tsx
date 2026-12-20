import { useMemo, useState } from "react";
import { errorText, useApi } from "@shared/api";
import { formatDate, formatPct, formatPrice } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useOpenCommand,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { buildShadowRows, summarizeShadow } from "../ideaLib";
import type { IdeaItem, ShadowRow } from "../types";
import { useLiveQuotes } from "../useLiveQuotes";
import "../idea.css";

export default function Shadow() {
  const openCommand = useOpenCommand();
  const setSubpage = useSetSubpage();
  const [includeArchived, setIncludeArchived] = useState(false);

  const queryPath = includeArchived
    ? "/api/idea/items?stage=passed&includeArchived=true"
    : "/api/idea/items?stage=passed";

  const res = useApi<{ items: IdeaItem[] }>(queryPath);
  const items = useMemo(() => res.data?.items ?? [], [res.data?.items]);
  const symbols = useMemo(() => items.map((i) => i.symbol), [items]);
  const liveQuotes = useLiveQuotes(symbols);

  const rows = useMemo(() => buildShadowRows(items, liveQuotes.quotes), [items, liveQuotes.quotes]);
  const summary = useMemo(() => summarizeShadow(rows), [rows]);

  useWindowStatus({
    source: res.error ? "error" : "shadow",
    rows: summary.trackedCount,
    stale: summary.pricedCount < summary.trackedCount,
  });

  const columns: Column<ShadowRow>[] = useMemo(
    () => [
      {
        key: "symbol",
        header: "Symbol",
        sortValue: (r) => r.item.symbol,
        render: (r) => <span className="id-sym">{r.item.symbol}</span>,
      },
      {
        key: "direction",
        header: "Dir",
        sortValue: (r) => r.item.direction,
        render: (r) => (
          <span className={`id-badge id-badge--${r.item.direction}`}>{r.item.direction.toUpperCase()}</span>
        ),
      },
      {
        key: "title",
        header: "Idea",
        sortValue: (r) => r.item.title,
        render: (r) => r.item.title,
      },
      {
        key: "passedAt",
        header: "Passed",
        sortValue: (r) => r.item.passedAt ?? r.item.updatedAt,
        render: (r) => (
          <span className="id-muted">
            {r.item.passedAt ? formatDate(r.item.passedAt) : formatDate(r.item.updatedAt)}
          </span>
        ),
      },
      {
        key: "refPrice",
        header: "Pass Price",
        numeric: true,
        sortValue: (r) => r.refPrice,
        render: (r) =>
          r.refPrice !== null ? (
            <span title={r.refSource === "entry_price" ? "Fallback from entry price" : "Recorded pass price"}>
              {formatPrice(r.refPrice, 2)}
              {r.refSource === "entry_price" ? " *" : ""}
            </span>
          ) : (
            <span className="id-muted">—</span>
          ),
      },
      {
        key: "livePrice",
        header: "Live Price",
        numeric: true,
        sortValue: (r) => r.livePrice,
        render: (r) =>
          r.livePrice !== null ? (
            <span title={r.liveSource ? `Source: ${r.liveSource}` : undefined}>
              {formatPrice(r.livePrice, 2)}
              {r.liveCurrency ? ` ${r.liveCurrency}` : ""}
            </span>
          ) : (
            <span className="id-muted">—</span>
          ),
      },
      {
        key: "stockMove",
        header: "Stock %",
        numeric: true,
        sortValue: (r) => r.stockReturnPct,
        render: (r) =>
          r.stockReturnPct !== null ? (
            <span className={r.stockReturnPct >= 0 ? "id-up" : "id-down"}>
              {formatPct(r.stockReturnPct, { signed: true })}
            </span>
          ) : (
            "—"
          ),
      },
      {
        key: "ideaReturn",
        header: "Idea Return %",
        numeric: true,
        sortValue: (r) => r.ideaReturnPct,
        render: (r) =>
          r.ideaReturnPct !== null ? (
            <span className={r.ideaReturnPct >= 0 ? "id-up" : "id-down"}>
              {formatPct(r.ideaReturnPct, { signed: true })}
            </span>
          ) : (
            "—"
          ),
      },
      {
        key: "passAlpha",
        header: "Pass Alpha %",
        numeric: true,
        sortValue: (r) => r.passAlphaPct,
        render: (r) =>
          r.passAlphaPct !== null ? (
            <span className={r.passAlphaPct >= 0 ? "id-up" : "id-down"}>
              {formatPct(r.passAlphaPct, { signed: true })}
            </span>
          ) : (
            "—"
          ),
      },
      {
        key: "outcome",
        header: "Outcome",
        sortValue: (r) => r.outcome,
        render: (r) =>
          r.outcome === "good_pass" ? (
            <span className="id-badge id-badge--good">Good Pass</span>
          ) : r.outcome === "missed_winner" ? (
            <span className="id-badge id-badge--miss">Missed Winner</span>
          ) : (
            <span className="id-badge id-badge--muted">Pending</span>
          ),
      },
      {
        key: "links",
        header: "Open",
        render: (r) => (
          <div className="id-toolbar-group" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="id-mini-btn"
              onClick={() => openCommand("THESIS", { ticker: r.item.symbol, mode: "tab" })}
            >
              THESIS
            </button>
            <button
              type="button"
              className="id-mini-btn"
              onClick={() => openCommand("NOTES", { ticker: r.item.symbol, mode: "tab" })}
            >
              NOTES
            </button>
          </div>
        ),
      },
    ],
    [openCommand],
  );

  return (
    <div className="id-root">
      <div className="id-toolbar">
        <div className="id-toolbar-group">
          <Button onClick={() => setSubpage("")}>← Pipeline</Button>
          <label className="id-check">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => setIncludeArchived(e.target.checked)}
            />
            Include archived
          </label>
        </div>
        <div className="id-toolbar-group">
          <Button onClick={() => { res.reload(); liveQuotes.refresh(); }}>
            {liveQuotes.loading ? "Refreshing..." : "Refresh Quotes"}
          </Button>
        </div>
      </div>

      <div className="id-kpi-strip" aria-label="Shadow tracker summary">
        <div className="id-kpi">
          <span className="id-kpi__label">Passed Ideas</span>
          <span className="id-kpi__value">{summary.trackedCount}</span>
        </div>
        <div className="id-kpi">
          <span className="id-kpi__label">Priced</span>
          <span className="id-kpi__value">{summary.pricedCount}</span>
        </div>
        <div className="id-kpi">
          <span className="id-kpi__label">Hit Rate (Good Passes)</span>
          <span className="id-kpi__value">
            {summary.hitRatePct !== null ? formatPct(summary.hitRatePct) : "—"}
          </span>
        </div>
        <div className="id-kpi">
          <span className="id-kpi__label">Good / Missed</span>
          <span className="id-kpi__value">
            <span className="id-up">{summary.goodPassCount}</span>
            {" / "}
            <span className="id-down">{summary.missedWinnerCount}</span>
          </span>
        </div>
        <div className="id-kpi">
          <span className="id-kpi__label">Avg Idea Return</span>
          <span
            className={`id-kpi__value${
              summary.avgIdeaReturnPct === null ? "" : summary.avgIdeaReturnPct >= 0 ? " id-up" : " id-down"
            }`}
          >
            {summary.avgIdeaReturnPct !== null ? formatPct(summary.avgIdeaReturnPct, { signed: true }) : "—"}
          </span>
        </div>
        <div className="id-kpi">
          <span className="id-kpi__label">Avg Pass Alpha</span>
          <span
            className={`id-kpi__value${
              summary.avgPassAlphaPct === null ? "" : summary.avgPassAlphaPct >= 0 ? " id-up" : " id-down"
            }`}
          >
            {summary.avgPassAlphaPct !== null ? formatPct(summary.avgPassAlphaPct, { signed: true }) : "—"}
          </span>
        </div>
      </div>

      {res.loading && !res.data ? (
        <LoadingRows rows={5} />
      ) : res.error ? (
        <ErrorState message={errorText(res.error)} onRetry={res.reload} />
      ) : rows.length === 0 ? (
        <EmptyState>
          No passed ideas yet. Move an idea to <strong>Passed</strong> on the Pipeline board to track shadow alpha.
        </EmptyState>
      ) : (
        <>
          <DataTable
            label="Passed ideas shadow tracker"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.item.ideaId}
            initialSort={{ key: "passAlpha", dir: "desc" }}
            filterable
            exportCsv="idea-shadow"
          />
          <div className="id-foot">
            * Pass price falls back to entry price when no explicit passed price is recorded.
            Idea Return is directional (short gains when price falls). Pass Alpha = −Idea Return (positive = avoided loss).
          </div>
        </>
      )}
    </div>
  );
}
