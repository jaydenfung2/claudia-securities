import { useMemo } from "react";
import { useApi, usePortfolio, type Position } from "@shared/api";
import { DataTable, EmptyState, ErrorState, LoadingRows, useSetActiveTicker, useWindowStatus } from "@shared/ui";
import { usePrices } from "@shared/market";
import { holdingColumns, partialNote, priceStatus, pricedColumns, sortFromOption, totalsByCurrency, totalsWithPrices, type PriceView } from "../holdings";

/** The positions table shared by the Holdings and Closed pages. */
export function PositionsList({ closed, sort, emptyText }: { closed: boolean; sort: string | undefined; emptyText: string }) {
  const { portfolio, error: pError, retry } = usePortfolio();
  const path = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/positions${closed ? "?all=1" : ""}` : null;
  const { data, updatedAt, error, reload } = useApi<Position[]>(path);
  const setActiveTicker = useSetActiveTicker();
  const rows = useMemo(
    () => (data ? data.filter((p) => (Number(p.quantity) === 0) === closed) : null),
    [data, closed],
  );
  const prices = usePrices(rows && !closed ? rows.map((p) => p.securityId) : []);
  const view: PriceView = useMemo(
    () => ({ quotes: prices.quotes, missing: prices.missing, fx: prices.fx, loaded: prices.loaded || prices.error !== null }),
    [prices.quotes, prices.missing, prices.fx, prices.loaded, prices.error],
  );
  const columns = useMemo(() => (closed ? holdingColumns : pricedColumns(view)), [closed, view]);
  const totals = useMemo(() => (rows ? (closed ? totalsByCurrency(rows) : totalsWithPrices(rows, view)) : []), [rows, closed, view]);
  const status = useMemo(
    () => (closed || !rows ? { source: "book", dataAgeSeconds: null, stale: false } : priceStatus(rows, view, prices.fetchedAt)),
    [closed, rows, view, prices.fetchedAt],
  );
  useWindowStatus({ ...status, rows: rows?.length ?? null, updatedAt });
  const note = rows && !closed ? partialNote(rows, view) : null;

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (error && !data) return <ErrorState message="Could not load holdings." details={error.message} onRetry={reload} />;
  if (!rows) return <LoadingRows />;
  if (rows.length === 0) return <EmptyState>{emptyText}</EmptyState>;
  return (
    <div className="page">
      <DataTable
        label={closed ? "Closed positions" : "Holdings"}
        columns={columns}
        rows={rows}
        rowKey={(p) => p.securityId}
        initialSort={sortFromOption(sort)}
        totals={totals}
        onRowClick={(p) => setActiveTicker(p.symbol)}
      />
      {note && <p className="muted">{note}</p>}
    </div>
  );
}
