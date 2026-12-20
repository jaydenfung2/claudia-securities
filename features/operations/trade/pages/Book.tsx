import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useApi, usePortfolio, type Trade, type TradeSide } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { formatDay, todayUk } from "@shared/format";
import { EmptyState, ErrorState, LoadingRows, useWindowStatus } from "@shared/ui";
import { TradeForm } from "../TradeForm";
import { TradeGrid } from "../TradeGrid";
import { usePresetSecurity } from "../usePresetSecurity";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_SIDES = new Set<TradeSide>(["buy", "sell", "short", "cover"]);

export default function Book({ ticker, options }: FeaturePageProps) {
  const canTrade = useHasRole("trade");
  const { portfolio, error: pError, retry } = usePortfolio();
  const preset = usePresetSecurity(ticker);
  const asked = options["date"];
  const day = asked && DAY_RE.test(asked) ? asked : todayUk();
  const rawSide = options["side"]?.toLowerCase() as TradeSide | undefined;
  const presetSide = rawSide && VALID_SIDES.has(rawSide) ? rawSide : undefined;
  const presetQty = options["qty"] && Number(options["qty"]) > 0 ? options["qty"] : undefined;

  const base = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades` : null;
  const { data, updatedAt, error, reload } = useApi<Trade[]>(base ? `${base}?date=${day}&limit=200` : null);
  useWindowStatus({ source: "book", rows: data?.length ?? null, updatedAt });

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (!portfolio) return <LoadingRows />;

  return (
    <div className="page">
      {canTrade ? (
        <TradeForm
          portfolioId={portfolio.portfolioId}
          startingCapital={portfolio.startingCapital ?? "10000"}
          baseCurrency={portfolio.baseCurrency}
          preset={preset}
          presetSide={presetSide}
          presetQty={presetQty}
          onDone={reload}
        />
      ) : (
        <p>{noPermissionText("trade")}</p>
      )}
      <h2 className="page__subheading">
        {day === todayUk() ? "Today's trades" : "Trades"}, {formatDay(day)}
      </h2>
      {asked && !DAY_RE.test(asked) && <p className="muted">date= takes a date like 2026-12-10. Showing today.</p>}
      {error && !data ? (
        <ErrorState message="Could not load trades." details={error.message} onRetry={reload} />
      ) : !data ? (
        <LoadingRows rows={4} />
      ) : data.length === 0 ? (
        <EmptyState>No trades on {formatDay(day)}. Enter one above.</EmptyState>
      ) : (
        <TradeGrid label="Trades" trades={data} />
      )}
    </div>
  );
}
