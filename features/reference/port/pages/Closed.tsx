import { useMemo } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useApi, usePortfolio, type Position, type Trade } from "@shared/api";
import { evaluatePortfolio, type ValuatedPosition } from "@shared/portfolio/valuation";
import { Amount, DataTable, EmptyState, ErrorState, LoadingRows, useSetActiveTicker, useWindowStatus, type Column } from "@shared/ui";
import { PositionsList } from "./PositionsList";
import { TickerView } from "./TickerView";

const fmtGbp = (n: number, signed = false) => {
  const s = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  return `${s}£${Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export default function Closed({ ticker, options }: FeaturePageProps) {
  if (ticker) return <TickerView ticker={ticker} />;
  return <ClosedPositions sort={options["sort"]} />;
}

function ClosedPositions({ sort }: { sort: string | undefined }) {
  const { portfolio, error: pError, retry } = usePortfolio();
  const pid = portfolio?.portfolioId ?? null;
  const posRes = useApi<Position[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/positions?all=1` : null);
  const trRes = useApi<Trade[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/trades?limit=200` : null);
  const setActiveTicker = useSetActiveTicker();

  const closedRows = useMemo(() => {
    if (!trRes.data || trRes.data.length === 0) return null;
    return evaluatePortfolio({
      startingCapital: portfolio?.startingCapital ?? "10000",
      baseCurrency: portfolio?.baseCurrency ?? "GBP",
      trades: trRes.data,
    }).closedPositions;
  }, [trRes.data, portfolio?.startingCapital, portfolio?.baseCurrency]);

  const posById = useMemo(() => new Map((posRes.data ?? []).map((p) => [p.securityId, p])), [posRes.data]);

  useWindowStatus({ source: "book", rows: closedRows?.length ?? null, updatedAt: posRes.updatedAt });

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (!closedRows) {
    return <PositionsList closed sort={sort} emptyText="No closed positions yet." />;
  }
  if (closedRows.length === 0) return <EmptyState>No closed positions yet.</EmptyState>;

  const cols: Column<ValuatedPosition>[] = [
    { key: "symbol", header: "Symbol", sortValue: (p) => p.symbol, render: (p) => p.symbol },
    { key: "exchange", header: "Exchange", sortValue: (p) => p.exchange, render: (p) => p.exchange },
    { key: "name", header: "Name", sortValue: (p) => p.name, render: (p) => p.name },
    { key: "currency", header: "Ccy", sortValue: (p) => p.currency, render: (p) => p.currency },
    {
      key: "localPnl",
      header: "Realised (local)",
      numeric: true,
      sortValue: (p) => Number(posById.get(p.securityId)?.realisedPnl ?? 0),
      render: (p) => <Amount kind="money" value={posById.get(p.securityId)?.realisedPnl ?? "0"} signed colour />,
    },
    {
      key: "realisedPnlGbp",
      header: "Realised (£)",
      numeric: true,
      sortValue: (p) => p.realisedPnlGbp,
      render: (p) => (
        <span className={p.realisedPnlGbp > 0 ? "up" : p.realisedPnlGbp < 0 ? "down" : "muted"}>
          {fmtGbp(p.realisedPnlGbp, true)}
        </span>
      ),
    },
  ];

  return (
    <div className="page">
      {posRes.loading && !posRes.data ? (
        <LoadingRows />
      ) : (
        <DataTable
          label="Closed positions"
          columns={cols}
          rows={closedRows}
          rowKey={(p) => p.securityId}
          initialSort={{ key: sort === "pnl" ? "realisedPnlGbp" : "symbol", dir: sort === "pnl" ? "desc" : "asc" }}
          onRowClick={(p) => setActiveTicker(p.symbol)}
          exportCsv="port-closed"
        />
      )}
    </div>
  );
}
