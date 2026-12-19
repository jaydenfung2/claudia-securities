import { useEffect, useMemo, useState } from "react";
import { api, type FundamentalsResponse, type Listing } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { computeCapAllocFromFundamentals, fmtCompactUsd, fmtPctPoints, fmtRatioPct } from "../ownMath";
import type { CapAllocYear } from "../types";

export default function CapAlloc({ ticker }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const symbol = ticker?.trim().toUpperCase() ?? "";

  const [fa, setFa] = useState<FundamentalsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!symbol) {
      setFa(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(symbol)}`);
        const listing = listings[0] ?? null;
        if (!listing) {
          if (!cancelled) {
            setFa(null);
            setLoading(false);
          }
          return;
        }
        const data = await api
          .get<FundamentalsResponse>(`/api/fundamentals/${encodeURIComponent(listing.listingId)}`)
          .catch(() => null);
        if (!cancelled) {
          setFa(data);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setFa(null);
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol]);

  const summary = useMemo(() => computeCapAllocFromFundamentals(fa), [fa]);

  useWindowStatus({
    source: symbol ? "SEC EDGAR XBRL fundamentals" : "Capital allocation",
    rows: summary.years.length,
    updatedAt: fa?.builtAt ?? null,
    stale: fa?.stale ?? false,
  });

  const cols: Column<CapAllocYear>[] = [
    { key: "fy", header: "Period", sortValue: (y) => y.end, render: (y) => <strong>{y.label}</strong> },
    { key: "rev", header: "Revenue", numeric: true, sortValue: (y) => y.revenue, render: (y) => fmtCompactUsd(y.revenue) },
    { key: "ebit", header: "Op Inc", numeric: true, sortValue: (y) => y.operatingIncome, render: (y) => fmtCompactUsd(y.operatingIncome) },
    { key: "ocf", header: "OCF", numeric: true, sortValue: (y) => y.ocf, render: (y) => fmtCompactUsd(y.ocf) },
    { key: "capex", header: "Capex", numeric: true, sortValue: (y) => y.capex, render: (y) => fmtCompactUsd(y.capex) },
    { key: "fcf", header: "FCF", numeric: true, sortValue: (y) => y.fcf, render: (y) => fmtCompactUsd(y.fcf) },
    { key: "rd", header: "R&D", numeric: true, sortValue: (y) => y.rd, render: (y) => fmtCompactUsd(y.rd) },
    { key: "buy", header: "Buybacks", numeric: true, sortValue: (y) => y.buybacks, render: (y) => fmtCompactUsd(y.buybacks) },
    { key: "div", header: "Dividends*", numeric: true, sortValue: (y) => y.dividends, render: (y) => fmtCompactUsd(y.dividends) },
    { key: "sbc", header: "SBC Proxy", numeric: true, sortValue: (y) => y.sbcIssuanceProxy, render: (y) => fmtCompactUsd(y.sbcIssuanceProxy) },
    { key: "reinv", header: "Capex/OCF", numeric: true, sortValue: (y) => y.fcfReinvestmentPct, render: (y) => fmtRatioPct(y.fcfReinvestmentPct) },
    { key: "payout", header: "Payout/FCF", numeric: true, sortValue: (y) => y.netPayoutRatio, render: (y) => fmtRatioPct(y.netPayoutRatio) },
    {
      key: "shchg",
      header: "Shares YoY",
      numeric: true,
      sortValue: (y) => y.sharesChangePct,
      render: (y) => (
        <span className={y.sharesChangePct === null ? "rs-muted" : y.sharesChangePct < 0 ? "rs-up" : y.sharesChangePct > 0 ? "rs-down" : ""}>
          {fmtPctPoints(y.sharesChangePct, true)}
        </span>
      ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Capital Allocation{symbol ? ` — ${symbol}` : ""}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Institutions</Button>
          <Button onClick={() => setSubpage("SHORT")}>Short Interest</Button>
        </div>
      </div>

      {!symbol ? (
        <EmptyState>
          Run <code>OWN NVDA CAP</code> to analyze multi-year cash flow deployment, payouts, and incremental ROIC.
        </EmptyState>
      ) : loading ? (
        <LoadingRows rows={6} />
      ) : summary.years.length === 0 ? (
        <EmptyState>No SEC EDGAR annual fundamentals available for {symbol}.</EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Cumul. OCF</span>
              <span className="rs-cell__value">{fmtCompactUsd(summary.totalOcf)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Cumul. Capex</span>
              <span className="rs-cell__value">{fmtCompactUsd(summary.totalCapex)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Cumul. FCF</span>
              <span className="rs-cell__value">{fmtCompactUsd(summary.totalFcf)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Dividends*</span>
              <span className="rs-cell__value">{fmtCompactUsd(summary.totalDividends)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Capex / OCF</span>
              <span className="rs-cell__value">{fmtRatioPct(summary.fcfReinvestmentPct)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Net Payout / FCF</span>
              <span className="rs-cell__value">{fmtRatioPct(summary.netPayoutRatio)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Avg Shares YoY</span>
              <span className="rs-cell__value">{fmtPctPoints(summary.avgShareChangePct, true)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">3Y Incr. ROIC</span>
              <span className="rs-cell__value">{fmtRatioPct(summary.incrementalRoic3Y)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">5Y Incr. ROIC</span>
              <span className="rs-cell__value">{fmtRatioPct(summary.incrementalRoic5Y)}</span>
            </div>
          </div>

          <DataTable
            label={`Multi-year capital allocation for ${symbol}`}
            columns={cols}
            rows={summary.years}
            rowKey={(y) => `${y.fiscalYear}-${y.end}`}
            initialSort={{ key: "fy", dir: "desc" }}
            exportCsv={`own-${symbol.toLowerCase()}-capalloc`}
          />

          <p className="rs-note">
            * Dividends are estimated from SEC EDGAR <code>dividendsPerShare × dilutedShares</code>. Direct R&amp;D,
            buyback, and SBC cash-flow lines are not included in the compact EDGAR summary endpoint and display n/a.
            Incremental ROIC uses <code>ΔEBIT × (1 − 0.21) / Δ(Equity + Debt − Cash)</code> when capital expanded.
          </p>
        </>
      )}
    </div>
  );
}
