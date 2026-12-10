import { useApi, usePortfolio, type Position, type Trade } from "@shared/api";
import { DataTable, EmptyState, ErrorState, LoadingRows, useWindowStatus } from "@shared/ui";
import { holdingColumns, totalsByCurrency } from "../holdings";
import { TradesTable } from "../TradesTable";
import { useSecurity } from "../useSecurity";

/** One ticker: its holding (or "Not held") above its trades. */
export function TickerView({ ticker }: { ticker: string }) {
  const sec = useSecurity(ticker);
  const { portfolio, error: pError, retry } = usePortfolio();
  const base = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}` : null;
  const positions = useApi<Position[]>(base ? `${base}/positions?all=1` : null);
  const trades = useApi<Trade[]>(
    base && sec.security ? `${base}/trades?limit=200&securityId=${encodeURIComponent(sec.security.securityId)}` : null,
  );
  const position = positions.data?.find((p) => p.symbol.toUpperCase() === ticker.toUpperCase()) ?? null;
  useWindowStatus({
    source: "book · no prices yet",
    rows: positions.data ? (position ? 1 : 0) : null,
    updatedAt: positions.updatedAt,
  });

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (!position && sec.unknown) return <EmptyState>No security {ticker}. Type SEC to browse securities.</EmptyState>;
  if (positions.error && !positions.data) {
    return <ErrorState message="Could not load holdings." details={positions.error.message} onRetry={positions.reload} />;
  }
  if (sec.error && !position) return <ErrorState message="Could not look up this security." details={sec.error.message} onRetry={sec.reload} />;
  if (!positions.data || (sec.loading && !position)) return <LoadingRows />;

  const held = position !== null && Number(position.quantity) !== 0;
  return (
    <div className="page">
      {position ? (
        <DataTable
          label={`Holding in ${ticker}`}
          columns={holdingColumns}
          rows={[position]}
          rowKey={(p) => p.securityId}
          totals={totalsByCurrency([position])}
        />
      ) : null}
      {!held && <p className="muted">{position ? `Closed. ${ticker} is held at zero.` : `Not held. ${ticker} has no position.`}</p>}
      <h2 className="page__subheading">Trades</h2>
      {trades.error && !trades.data ? (
        <ErrorState message="Could not load trades." details={trades.error.message} onRetry={trades.reload} />
      ) : !trades.data ? (
        <LoadingRows rows={3} />
      ) : trades.data.length === 0 ? (
        <EmptyState>No trades in {ticker}. Book one with TRADE {ticker}.</EmptyState>
      ) : (
        <TradesTable label={`Trades in ${ticker}`} trades={trades.data} />
      )}
    </div>
  );
}
