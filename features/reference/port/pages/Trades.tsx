import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { TickerTrades } from "./TickerTrades";
import { useApi, usePortfolio, type Trade } from "@shared/api";
import { EmptyState, ErrorState, LoadingRows, useWindowStatus } from "@shared/ui";
import { TradesTable } from "../TradesTable";

function BookTrades() {
  const { portfolio, error: pError, retry } = usePortfolio();
  const path = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades?limit=200` : null;
  const { data, updatedAt, error, reload } = useApi<Trade[]>(path);
  useWindowStatus({ source: "book", rows: data?.length ?? null, updatedAt });
  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (error && !data) return <ErrorState message="Could not load trades." details={error.message} onRetry={reload} />;
  if (!data) return <LoadingRows />;
  if (data.length === 0) return <EmptyState>No trades yet. Book one with TRADE.</EmptyState>;
  return (
    <div className="page">
      <TradesTable label="Trades" trades={data} />
    </div>
  );
}

export default function Trades({ ticker }: FeaturePageProps) {
  return ticker ? <TickerTrades ticker={ticker} /> : <BookTrades />;
}
