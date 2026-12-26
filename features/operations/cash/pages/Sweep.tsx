import { useMemo } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useApi, usePortfolio, type Position, type Trade } from "@shared/api";
import { formatMoney } from "@shared/format";
import { usePrices } from "@shared/market";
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
  type TotalsRow,
} from "@shared/ui";
import { aggregateCashBalances, computeFxSweeps, type FxSweepSuggestion } from "../cashMath";
import "../cash.css";

export default function Sweep(_props: FeaturePageProps) {
  void _props;
  const { portfolio, error: pError, retry } = usePortfolio();
  const openCommand = useOpenCommand();
  const setSubpage = useSetSubpage();

  const pid = portfolio?.portfolioId ?? null;
  const baseCcy = (portfolio?.baseCurrency ?? "GBP").toUpperCase();
  const startingCapital = portfolio?.startingCapital ?? "10000";

  const posRes = useApi<Position[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/positions?all=1` : null);
  const trRes = useApi<Trade[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/trades?limit=200` : null);
  const priceIds = useMemo(() => (posRes.data ?? []).filter((p) => Number(p.quantity) !== 0).map((p) => p.securityId), [posRes.data]);
  const prices = usePrices(priceIds);

  const summary = useMemo(
    () =>
      aggregateCashBalances({
        startingCapital,
        baseCurrency: baseCcy,
        positions: posRes.data ?? [],
        trades: trRes.data ?? [],
        quotes: prices.quotes,
        fx: prices.fx,
      }),
    [startingCapital, baseCcy, posRes.data, trRes.data, prices.quotes, prices.fx],
  );

  const plan = useMemo(() => computeFxSweeps({ summary, fx: prices.fx }), [summary, prices.fx]);

  useWindowStatus({
    source: "FX sweep",
    rows: plan.suggestions.length,
    updatedAt: prices.fetchedAt ?? posRes.updatedAt,
  });

  const columns: Column<FxSweepSuggestion>[] = useMemo(
    () => [
      {
        key: "currency",
        header: "Currency",
        sortValue: (s) => s.currency,
        render: (s) => <strong>CASH:{s.currency}</strong>,
      },
      {
        key: "deficitLocal",
        header: "Deficit Balance",
        numeric: true,
        sortValue: (s) => s.deficitLocal,
        render: (s) => <span className="rs-down">{formatMoney(s.deficitLocal, s.currency)}</span>,
      },
      {
        key: "suggestedUnits",
        header: "Buy Units",
        numeric: true,
        sortValue: (s) => s.suggestedUnits,
        render: (s) => <span className="rs-up">+{formatMoney(s.suggestedUnits, s.currency)}</span>,
      },
      {
        key: "spotFxToBase",
        header: `Spot FX to ${baseCcy}`,
        numeric: true,
        sortValue: (s) => s.spotFxToBase,
        render: (s) => (
          <span title={`1 ${baseCcy} = ${(1 / s.spotFxToBase).toFixed(4)} ${s.currency}`}>
            {s.spotFxToBase.toFixed(4)}
          </span>
        ),
      },
      {
        key: "rateSource",
        header: "Rate Src",
        sortValue: (s) => s.rateSource,
        render: (s) => (
          <span className={`rs-tag ${s.rateSource === "live" ? "rs-tag--accent" : ""}`}>
            {s.rateSource.toUpperCase()}
          </span>
        ),
      },
      {
        key: "estimatedCostBase",
        header: `Est. Cost (${baseCcy})`,
        numeric: true,
        sortValue: (s) => s.estimatedCostBase,
        render: (s) => formatMoney(s.estimatedCostBase, baseCcy),
      },
      {
        key: "commandPreview",
        header: "Order Params",
        render: (s) => <span className="cash-code">{s.commandPreview}</span>,
      },
      {
        key: "open",
        header: "Ticket",
        render: (s) => (
          <Button
            primary
            onClick={() =>
              openCommand(s.tradeParams.command, {
                subpage: s.tradeParams.subpage,
                options: s.tradeParams.options,
              })
            }
          >
            Open in TRADE FX
          </Button>
        ),
      },
    ],
    [baseCcy, openCommand],
  );

  const totals: TotalsRow[] = useMemo(
    () => [
      {
        key: "sweep-total",
        cells: {
          currency: `Total (${plan.suggestions.length} leg${plan.suggestions.length === 1 ? "" : "s"})`,
          estimatedCostBase: formatMoney(plan.totalCoverCostBase, baseCcy),
        },
        accent: ["estimatedCostBase"],
      },
    ],
    [plan.suggestions.length, plan.totalCoverCostBase, baseCcy],
  );

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (posRes.error && !posRes.data) return <ErrorState message="Could not load positions." details={posRes.error.message} onRetry={posRes.reload} />;
  if (trRes.error && !trRes.data) return <ErrorState message="Could not load trades." details={trRes.error.message} onRetry={trRes.reload} />;
  if (!portfolio || !posRes.data || !trRes.data) return <LoadingRows />;

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">FX Cash Sweep Suggestions</h2>
          <div className="rs-head__sub">
            Detects negative foreign CASH:&lt;CCY&gt; balances and computes exact buy orders using live spot FX
          </div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Balances</Button>
          <Button onClick={() => setSubpage("SETTLE")}>Settlement</Button>
          <Button onClick={() => openCommand("TRADE", { subpage: "FX" })}>Manual FX</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Negative FX Legs</span>
          <span className={`rs-cell__value ${plan.suggestions.length > 0 ? "rs-down" : "rs-up"}`}>
            {plan.suggestions.length}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Total Sweep Cost</span>
          <span className="rs-cell__value">{formatMoney(plan.totalCoverCostBase, baseCcy)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Free Cash ({baseCcy})</span>
          <span className="rs-cell__value">{formatMoney(plan.freeCashBase, baseCcy)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Post-Sweep Free Cash</span>
          <span className={`rs-cell__value ${plan.remainingFreeCashBase < 0 ? "rs-down" : "rs-up"}`}>
            {formatMoney(plan.remainingFreeCashBase, baseCcy)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Funding Status</span>
          <span className={`rs-tag ${plan.canCoverAll ? "rs-tag--up" : "rs-tag--down"}`}>
            {plan.canCoverAll ? "COVERED" : "SHORTFALL"}
          </span>
        </div>
      </div>

      {plan.suggestions.length === 0 ? (
        <EmptyState>
          No negative foreign cash balances detected. All foreign CASH:&lt;CCY&gt; accounts are flat or positive. Use CASH to review balances or TRADE FX for a manual conversion.
        </EmptyState>
      ) : (
        <>
          <DataTable
            label="FX sweep suggestions"
            columns={columns}
            rows={plan.suggestions}
            rowKey={(s) => s.currency}
            totals={totals}
            exportCsv="cash-fx-sweeps"
          />
          {!plan.canCoverAll && (
            <p className="rs-note rs-down">
              Free {baseCcy} cash is insufficient to cover all negative foreign legs by{" "}
              {formatMoney(Math.abs(plan.remainingFreeCashBase), baseCcy)}. Consider trimming positions or sweeping partially.
            </p>
          )}
        </>
      )}
    </div>
  );
}
