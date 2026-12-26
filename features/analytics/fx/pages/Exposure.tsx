import { useMemo } from "react";
import { useApi, usePortfolio, type Trade } from "@shared/api";
import { formatMoney, formatMoneyShort } from "@shared/format";
import { usePrices } from "@shared/market";
import { evaluatePortfolio } from "@shared/portfolio/valuation";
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
} from "@shared/ui";
import {
  computeCurrencyExposure,
  normalizeExposureCcy,
  realisedVolPct,
  type CurrencyExposureRow,
  type ExposureLeg,
} from "../fxMath";
import { useFxHistories } from "../useFxHistories";
import "../fx.css";

function fmtSignedGbp(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return "—";
  const body = formatMoney(Math.abs(val), "GBP");
  if (Math.abs(val) < 0.005) return formatMoney(0, "GBP");
  return val < 0 ? `−${body}` : `+${body}`;
}

export default function Exposure() {
  const setSubpage = useSetSubpage();
  const openCommand = useOpenCommand();
  const port = usePortfolio();

  const tradesPath = port.portfolio
    ? `/api/portfolio/${encodeURIComponent(port.portfolio.portfolioId)}/trades?limit=500`
    : null;
  const tradesRes = useApi<Trade[]>(tradesPath);

  const securityIds = useMemo(() => {
    const ids = new Set<string>();
    for (const t of tradesRes.data ?? []) ids.add(t.securityId);
    return [...ids];
  }, [tradesRes.data]);

  const prices = usePrices(securityIds);

  const valuation = useMemo(
    () =>
      evaluatePortfolio({
        startingCapital: port.portfolio?.startingCapital ?? "10000",
        baseCurrency: port.portfolio?.baseCurrency ?? "GBP",
        trades: tradesRes.data ?? [],
        quotes: prices.quotes,
        fx: prices.fx,
      }),
    [port.portfolio?.startingCapital, port.portfolio?.baseCurrency, tradesRes.data, prices.quotes, prices.fx],
  );

  // Collect foreign currencies across open equities + foreign cash legs for live vol lookup.
  const foreignCcys = useMemo(() => {
    const set = new Set<string>();
    for (const p of valuation.openPositions) {
      const c = normalizeExposureCcy(p.currency);
      if (c !== "GBP") set.add(c);
    }
    for (const cPos of valuation.cashPositions) {
      const c = normalizeExposureCcy(cPos.symbol);
      if (c !== "GBP") set.add(c);
    }
    return [...set].sort();
  }, [valuation.openPositions, valuation.cashPositions]);

  const volPairKeys = useMemo(() => foreignCcys.map((c) => `${c}GBP`), [foreignCcys]);
  const fxHist = useFxHistories(volPairKeys);

  const exposure = useMemo(() => {
    const legs: ExposureLeg[] = [];
    // Equity positions (GBX normalised to GBP).
    for (const p of valuation.openPositions) {
      legs.push({
        currency: normalizeExposureCcy(p.currency),
        kind: "equity",
        marketValueGbp: p.marketValueGbp,
      });
    }
    // Foreign cash holdings (CASH:<CCY>).
    for (const cPos of valuation.cashPositions) {
      legs.push({
        currency: normalizeExposureCcy(cPos.symbol),
        kind: "cash",
        marketValueGbp: cPos.marketValueGbp,
      });
    }
    // Home GBP cash (free cash + segregated short proceeds).
    const gbpCash = valuation.freeCashGbp + valuation.shortProceedsGbp;
    if (Math.abs(gbpCash) > 0.005) {
      legs.push({ currency: "GBP", kind: "cash", marketValueGbp: gbpCash });
    }

    const fxToGbp: Record<string, number> = { GBP: 1 };
    const annVolByCcy: Record<string, number | null> = {};
    for (const c of foreignCcys) {
      const rate = Number(prices.fx[c]?.rate ?? NaN);
      if (Number.isFinite(rate) && rate > 0) fxToGbp[c] = rate;
      const bars = fxHist.barsByKey[`${c}GBP`] ?? [];
      annVolByCcy[c] = realisedVolPct(bars.map((b) => b.close), 60);
    }

    return computeCurrencyExposure(legs, valuation.totalNavGbp, fxToGbp, annVolByCcy);
  }, [valuation, foreignCcys, prices.fx, fxHist.barsByKey]);

  useWindowStatus({
    source: port.portfolio ? `Portfolio FX Exposure (${port.portfolio.name})` : "Portfolio FX Exposure",
    rows: exposure.rows.length,
    updatedAt: prices.fetchedAt ?? fxHist.oldestFetchedAt,
    stale: fxHist.anyStale,
  });

  if (port.error) return <ErrorState message="Could not load portfolio." details={port.error.message} onRetry={port.retry} />;
  if (tradesRes.error) return <ErrorState message="Could not load portfolio trades." details={tradesRes.error.message} onRetry={tradesRes.reload} />;

  const maxAbsNet = Math.max(1, ...exposure.rows.map((r) => Math.abs(r.netGbp)));

  const columns: Column<CurrencyExposureRow>[] = [
    { key: "ccy", header: "CCY", sortValue: (r) => r.currency, render: (r) => <strong>{r.currency}</strong> },
    { key: "eq", header: "Equities (GBP)", numeric: true, sortValue: (r) => r.equityGbp, render: (r) => formatMoney(r.equityGbp, "GBP") },
    { key: "cash", header: "Cash (GBP)", numeric: true, sortValue: (r) => r.cashGbp, render: (r) => formatMoney(r.cashGbp, "GBP") },
    { key: "net", header: "Net Exp (GBP)", numeric: true, sortValue: (r) => r.netGbp, render: (r) => <strong>{formatMoney(r.netGbp, "GBP")}</strong> },
    { key: "gross", header: "Gross Exp (GBP)", numeric: true, sortValue: (r) => r.grossGbp, render: (r) => formatMoney(r.grossGbp, "GBP") },
    {
      key: "bar",
      header: "Net % NAV",
      numeric: true,
      sortValue: (r) => r.netWeightNavPct,
      render: (r) => (
        <div className="fx-exp-bar">
          <div className="fx-exp-bar__track">
            <div
              className={`fx-exp-bar__fill ${r.currency === "GBP" ? "" : r.netGbp >= 0 ? "fx-exp-bar__fill--pos" : "fx-exp-bar__fill--neg"}`}
              style={{ width: `${Math.min(100, (Math.abs(r.netGbp) / maxAbsNet) * 100).toFixed(1)}%` }}
            />
          </div>
          <span>{`${r.netWeightNavPct >= 0 ? "+" : ""}${r.netWeightNavPct.toFixed(1)}%`}</span>
        </div>
      ),
    },
    {
      key: "fx",
      header: "FX to GBP",
      numeric: true,
      csvValue: (r) => (r.fxToGbp !== null ? Number(r.fxToGbp.toFixed(4)) : ""),
      render: (r) => (r.fxToGbp !== null ? r.fxToGbp.toFixed(4) : <span className="rs-muted">—</span>),
    },
    {
      key: "vol",
      header: "60D Vol / 1σ",
      numeric: true,
      render: (r) =>
        r.currency === "GBP" ? (
          <span className="rs-muted">base</span>
        ) : r.annVolPct !== null && r.sigma1dPct !== null ? (
          `${r.annVolPct.toFixed(1)}% / ${r.sigma1dPct.toFixed(2)}%`
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
    {
      key: "p1",
      header: "+1% CCY P&L",
      numeric: true,
      sortValue: (r) => r.pnlPlus1PctGbp,
      render: (r) =>
        r.currency === "GBP" ? (
          <span className="rs-muted">—</span>
        ) : (
          <span className={r.pnlPlus1PctGbp >= 0 ? "rs-up" : "rs-down"}>{fmtSignedGbp(r.pnlPlus1PctGbp)}</span>
        ),
    },
    {
      key: "m1",
      header: "−1% CCY P&L",
      numeric: true,
      sortValue: (r) => r.pnlMinus1PctGbp,
      render: (r) =>
        r.currency === "GBP" ? (
          <span className="rs-muted">—</span>
        ) : (
          <span className={r.pnlMinus1PctGbp >= 0 ? "rs-up" : "rs-down"}>{fmtSignedGbp(r.pnlMinus1PctGbp)}</span>
        ),
    },
    {
      key: "s1",
      header: "±1σ (1D) P&L",
      numeric: true,
      render: (r) =>
        r.currency === "GBP" ? (
          <span className="rs-muted">—</span>
        ) : r.pnlPlus1SigmaGbp !== null ? (
          `±${formatMoney(Math.abs(r.pnlPlus1SigmaGbp), "GBP")}`
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Portfolio Currency Exposure (GBP Base)</h2>
          <span className="rs-head__sub">Live net &amp; gross exposure across equity holdings + cash legs with FX shock sensitivity</span>
        </div>
        <div className="rs-actions">
          <Button primary onClick={() => openCommand("TRADE", { subpage: "FX" })}>Trade FX</Button>
          <Button onClick={() => setSubpage("")}>Spot</Button>
          <Button onClick={() => setSubpage("HIST")}>History</Button>
          <Button onClick={() => setSubpage("RATES")}>Rates &amp; Carry</Button>
        </div>
      </div>

      {port.loading || (tradesRes.loading && !tradesRes.data) ? (
        <LoadingRows rows={6} />
      ) : exposure.rows.length === 0 ? (
        <EmptyState>No open positions or cash legs found. Book a trade with TRADE to analyse FX exposure.</EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Portfolio NAV</span>
              <span className="rs-cell__value">{formatMoneyShort(valuation.totalNavGbp, "GBP")}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Foreign Net Exp</span>
              <span className="rs-cell__value">
                {formatMoneyShort(exposure.foreignNetGbp, "GBP")} ({exposure.foreignNetPctNav.toFixed(1)}%)
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Foreign Gross Exp</span>
              <span className="rs-cell__value">
                {formatMoneyShort(exposure.foreignGrossGbp, "GBP")} ({exposure.foreignGrossPctNav.toFixed(1)}%)
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">All FX +1% vs GBP</span>
              <span className={`rs-cell__value ${exposure.allForeignPlus1PctGbp >= 0 ? "rs-up" : "rs-down"}`}>
                {fmtSignedGbp(exposure.allForeignPlus1PctGbp)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">All FX −1% vs GBP</span>
              <span className={`rs-cell__value ${exposure.allForeignMinus1PctGbp >= 0 ? "rs-up" : "rs-down"}`}>
                {fmtSignedGbp(exposure.allForeignMinus1PctGbp)}
              </span>
            </div>
          </div>

          <DataTable
            label="Portfolio currency exposure and GBP P&L sensitivity"
            columns={columns}
            rows={exposure.rows}
            rowKey={(r) => r.currency}
            exportCsv="fx-exposure"
            totals={[
              {
                key: "total",
                cells: {
                  ccy: "Total (excl. GBP)",
                  net: formatMoney(exposure.foreignNetGbp, "GBP"),
                  gross: formatMoney(exposure.foreignGrossGbp, "GBP"),
                  bar: `${exposure.foreignNetPctNav.toFixed(1)}%`,
                  p1: fmtSignedGbp(exposure.allForeignPlus1PctGbp),
                  m1: fmtSignedGbp(exposure.allForeignMinus1PctGbp),
                },
                accent: ["net"],
              },
            ]}
          />
          <p className="rs-note">
            GBX-denominated London equities are normalised to GBP (1 GBX = 0.01 GBP). Cash legs include free GBP cash, segregated short proceeds, and foreign CASH:&lt;CCY&gt; balances.
          </p>
        </>
      )}
    </div>
  );
}
