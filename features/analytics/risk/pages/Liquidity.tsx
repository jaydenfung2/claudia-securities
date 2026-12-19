import { useMemo } from "react";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { computeLiquidity, herfindahlIndex } from "../riskMath";
import type { LiquidityRow } from "../types";
import { fmtGbp, fmtPct, useRiskData } from "../useRiskData";

export default function Liquidity() {
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();
  const data = useRiskData();

  const rows = useMemo(
    () => computeLiquidity(data.positions, data.adv20BySymbol, data.navGbp),
    [data.positions, data.adv20BySymbol, data.navGbp],
  );

  const stats = useMemo(() => {
    const weights = rows.map((r) => (data.navGbp > 0 ? r.marketValueGbp / data.navGbp : 0));
    const hhi = herfindahlIndex(weights);
    const effectiveN = hhi > 0 ? 10000 / hhi : 0;

    let wtSum = 0;
    let wDays10 = 0;
    let wDays20 = 0;
    let maxDays10: number | null = null;
    let missingAdv = 0;

    for (const r of rows) {
      if (r.daysAt10PctAdv === null || r.daysAt20PctAdv === null) {
        missingAdv += 1;
        continue;
      }
      const w = Math.abs(r.weightPct);
      wtSum += w;
      wDays10 += w * r.daysAt10PctAdv;
      wDays20 += w * r.daysAt20PctAdv;
      if (maxDays10 === null || r.daysAt10PctAdv > maxDays10) maxDays10 = r.daysAt10PctAdv;
    }

    return {
      hhi,
      effectiveN,
      weightedDays10: wtSum > 0 ? wDays10 / wtSum : null,
      weightedDays20: wtSum > 0 ? wDays20 / wtSum : null,
      maxDays10,
      missingAdv,
    };
  }, [rows, data.navGbp]);

  useWindowStatus({
    source: "Portfolio liquidity (20D ADV)",
    rows: rows.length,
    updatedAt: null,
    stale: false,
  });

  const cols: Column<LiquidityRow>[] = [
    {
      key: "symbol",
      header: "Ticker",
      render: (r) => (
        <button type="button" className="rs-link" onClick={() => setActiveTicker(r.symbol)}>
          <strong>{r.symbol}</strong>
        </button>
      ),
      sortValue: (r) => r.symbol,
    },
    { key: "exchange", header: "Exch", render: (r) => r.exchange || "—", sortValue: (r) => r.exchange },
    { key: "ccy", header: "Ccy", render: (r) => r.currency, sortValue: (r) => r.currency },
    {
      key: "qty",
      header: "Qty",
      numeric: true,
      render: (r) => r.quantity.toLocaleString("en-GB", { maximumFractionDigits: 4 }),
      sortValue: (r) => r.quantity,
    },
    { key: "mv", header: "Mkt Value GBP", numeric: true, render: (r) => fmtGbp(r.marketValueGbp), sortValue: (r) => r.marketValueGbp },
    { key: "wt", header: "Weight %", numeric: true, render: (r) => fmtPct(r.weightPct, 1), sortValue: (r) => r.weightPct },
    {
      key: "advShares",
      header: "ADV20 Shares",
      numeric: true,
      render: (r) => (r.adv20Shares !== null ? Math.round(r.adv20Shares).toLocaleString("en-GB") : "—"),
      sortValue: (r) => r.adv20Shares,
    },
    {
      key: "advValue",
      header: "ADV20 Value GBP",
      numeric: true,
      render: (r) => fmtGbp(r.adv20ValueGbp),
      sortValue: (r) => r.adv20ValueGbp,
    },
    {
      key: "pctAdv",
      header: "% of ADV",
      numeric: true,
      render: (r) => fmtPct(r.pctOfAdv, 2),
      sortValue: (r) => r.pctOfAdv,
    },
    {
      key: "d10",
      header: "Days @10%",
      numeric: true,
      render: (r) => (r.daysAt10PctAdv !== null ? `${r.daysAt10PctAdv.toFixed(2)}d` : "—"),
      sortValue: (r) => r.daysAt10PctAdv,
    },
    {
      key: "d20",
      header: "Days @20%",
      numeric: true,
      render: (r) => (r.daysAt20PctAdv !== null ? `${r.daysAt20PctAdv.toFixed(2)}d` : "—"),
      sortValue: (r) => r.daysAt20PctAdv,
    },
    {
      key: "tier",
      header: "Tier",
      render: (r) => {
        const cls =
          r.tier === "Liquid"
            ? "rs-tag rs-tag--up"
            : r.tier === "Watch"
              ? "rs-tag rs-tag--accent"
              : r.tier === "Illiquid"
                ? "rs-tag rs-tag--down"
                : "rs-tag";
        return <span className={cls}>{r.tier}</span>;
      },
      sortValue: (r) => r.tier,
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Portfolio Liquidity &amp; Concentration</h2>
          <div className="rs-head__sub">Days to exit at 10% and 20% of 20-day average daily volume</div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Overview</Button>
          <Button onClick={() => setSubpage("STRESS")}>Stress Tests</Button>
        </div>
      </div>

      {data.loading ? (
        <LoadingRows rows={6} />
      ) : data.error ? (
        <ErrorState message="Could not load portfolio positions." details={data.error} onRetry={data.reloadPositions} />
      ) : rows.length === 0 ? (
        <EmptyState>No priced open positions found to evaluate liquidity.</EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">NAV (GBP)</span>
              <span className="rs-cell__value">{fmtGbp(data.navGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Wtd Days @10% ADV</span>
              <span className="rs-cell__value">
                {stats.weightedDays10 !== null ? `${stats.weightedDays10.toFixed(2)}d` : "—"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Wtd Days @20% ADV</span>
              <span className="rs-cell__value">
                {stats.weightedDays20 !== null ? `${stats.weightedDays20.toFixed(2)}d` : "—"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Max Days @10% ADV</span>
              <span className={`rs-cell__value ${stats.maxDays10 !== null && stats.maxDays10 > 5 ? "rs-down" : ""}`}>
                {stats.maxDays10 !== null ? `${stats.maxDays10.toFixed(2)}d` : "—"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">HHI</span>
              <span className="rs-cell__value">{Math.round(stats.hhi).toLocaleString("en-GB")}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Effective N</span>
              <span className="rs-cell__value">{stats.effectiveN > 0 ? stats.effectiveN.toFixed(1) : "—"}</span>
            </div>
          </div>

          {stats.missingAdv > 0 && (
            <p className="rs-note">
              {stats.missingAdv} holding{stats.missingAdv === 1 ? "" : "s"} lack 20-day volume data (e.g. manual-only closes).
            </p>
          )}
          {data.historyLoading && <p className="rs-note">Loading daily volume bars...</p>}

          <div className="rs-card">
            <h3 className="rs-card__title">Position Exit Schedule</h3>
            <DataTable
              label="Portfolio liquidity schedule"
              columns={cols}
              rows={rows}
              rowKey={(r) => r.symbol}
              initialSort={{ key: "d10", dir: "desc" }}
              exportCsv="risk-liquidity"
            />
          </div>
        </>
      )}
    </div>
  );
}
