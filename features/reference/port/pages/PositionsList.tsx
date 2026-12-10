import { useMemo } from "react";
import { useApi, usePortfolio, type Position } from "@shared/api";
import { DataTable, EmptyState, ErrorState, LoadingRows, useSetActiveTicker, useWindowStatus } from "@shared/ui";
import { holdingColumns, sortFromOption, totalsByCurrency } from "../holdings";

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
  const totals = useMemo(() => (rows ? totalsByCurrency(rows) : []), [rows]);
  useWindowStatus({ source: "book · no prices yet", rows: rows?.length ?? null, updatedAt });

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (error && !data) return <ErrorState message="Could not load holdings." details={error.message} onRetry={reload} />;
  if (!rows) return <LoadingRows />;
  if (rows.length === 0) return <EmptyState>{emptyText}</EmptyState>;
  return (
    <div className="page">
      <DataTable
        label={closed ? "Closed positions" : "Holdings"}
        columns={holdingColumns}
        rows={rows}
        rowKey={(p) => p.securityId}
        initialSort={sortFromOption(sort)}
        totals={totals}
        onRowClick={(p) => setActiveTicker(p.symbol)}
      />
    </div>
  );
}
