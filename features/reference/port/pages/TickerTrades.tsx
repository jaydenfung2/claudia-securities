import { useApi, usePortfolio, type Trade } from "@shared/api";
import { EmptyState, ErrorState, LoadingRows, useWindowStatus } from "@shared/ui";
import { TradesTable } from "../TradesTable";
import { useSecurity } from "../useSecurity";

/** Trades of one security, newest first. */
export function TickerTrades({ ticker }: { ticker: string }) {
  const sec = useSecurity(ticker);
  const { portfolio, error: pError, retry } = usePortfolio();
  const path =
    portfolio && sec.security
      ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades?limit=200&securityId=${encodeURIComponent(sec.security.securityId)}`
      : null;
  const { data, updatedAt, error, reload } = useApi<Trade[]>(path);
  const visibleTrades = (data ?? []).filter((t) => t.status !== "cancelled");
  useWindowStatus({ source: "book", rows: data ? visibleTrades.length : null, updatedAt });

  if (sec.unknown) return <EmptyState>No security {ticker}. Type SEC to browse securities.</EmptyState>;
  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (sec.error) return <ErrorState message="Could not look up this security." details={sec.error.message} onRetry={sec.reload} />;
  if (error && !data) return <ErrorState message="Could not load trades." details={error.message} onRetry={reload} />;
  if (!data) return <LoadingRows />;
  if (visibleTrades.length === 0) return <EmptyState>No trades in {ticker}. Book one with TRADE {ticker}.</EmptyState>;
  return (
    <div className="page">
      <TradesTable label={`Trades in ${ticker}`} trades={visibleTrades} />
    </div>
  );
}
