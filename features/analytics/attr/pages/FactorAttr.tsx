import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useThemeColours } from "@shared/theme";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useOpenCommand,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
  type TotalsRow,
  type XySeries,
} from "@shared/ui";
import {
  DETAILED_RATE_SYMBOLS,
  MACRO_FACTOR_META,
  MARKET_PROXIES,
  resolveSectorEtf,
  type MacroFactorKey,
  type MarketProxy,
} from "@features/analytics/risk/factorMath";
import { useFactorSeries, useRiskData } from "@features/analytics/risk/useRiskData";
import {
  computeFactorAttribution,
  FACTOR_ATTR_PERIODS,
  type FactorAttrPeriod,
  type FactorAttributionRow,
  type StockAttributionRow,
} from "../factorAttrMath";
import "./factorAttr.css";

const MACRO_ORDER: readonly MacroFactorKey[] = ["rates", "usd", "credit"];
const HISTORY_LOOKBACK_DAYS = 504;

function fmtPct(val: number | null | undefined, digits = 2, signed = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const rounded = Math.abs(val) < Math.pow(10, -(digits + 2)) ? 0 : val;
  const text = `${Math.abs(rounded).toFixed(digits)}%`;
  if (rounded < 0) return `−${text}`;
  return signed && rounded > 0 ? `+${text}` : text;
}

function fmtBps(val: number | null | undefined, signed = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const rounded = Math.abs(val) < 0.05 ? 0 : val;
  const text = `${Math.abs(rounded).toFixed(0)} bps`;
  if (rounded < 0) return `−${text}`;
  return signed && rounded > 0 ? `+${text}` : text;
}

function fmtNum(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const rounded = Math.abs(val) < Math.pow(10, -(digits + 2)) ? 0 : val;
  const text = Math.abs(rounded).toFixed(digits);
  return rounded < 0 ? `−${text}` : text;
}

function toneClass(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || Math.abs(val) < 1e-6) return "rs-muted";
  return val > 0 ? "rs-up" : "rs-down";
}

function parseInitialPeriod(raw?: string): FactorAttrPeriod {
  const up = (raw ?? "3M").toUpperCase();
  if ((FACTOR_ATTR_PERIODS as readonly string[]).includes(up)) return up as FactorAttrPeriod;
  return "3M";
}

export default function FactorAttr({ options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();
  const openCommand = useOpenCommand();
  const colours = useThemeColours();

  const [period, setPeriod] = useState<FactorAttrPeriod>(() => parseInitialPeriod(options["range"]));
  const [customFrom, setCustomFrom] = useState<string>("");
  const [customTo, setCustomTo] = useState<string>("");
  const [marketProxy, setMarketProxy] = useState<MarketProxy>("SPY");
  const [macroToggles, setMacroToggles] = useState<Record<MacroFactorKey, boolean>>({
    rates: true,
    usd: true,
    credit: true,
  });

  const enabledMacros = useMemo(
    () => MACRO_ORDER.filter((k) => macroToggles[k]),
    [macroToggles],
  );

  const data = useRiskData(HISTORY_LOOKBACK_DAYS);

  const requiredFactorSymbols = useMemo(() => {
    const syms = new Set<string>([marketProxy, ...DETAILED_RATE_SYMBOLS]);
    for (const p of data.positions) {
      syms.add(resolveSectorEtf(p.sector, p.industry));
    }
    for (const key of enabledMacros) {
      for (const s of MACRO_FACTOR_META[key].symbols) syms.add(s);
    }
    return [...syms];
  }, [marketProxy, data.positions, enabledMacros]);

  const factorSeriesState = useFactorSeries(requiredFactorSymbols, HISTORY_LOOKBACK_DAYS);

  const attr = useMemo(
    () =>
      computeFactorAttribution({
        positions: data.positions,
        positionSeries: data.returnSeries,
        factorSeries: factorSeriesState.series,
        navGbp: data.navGbp,
        marketProxy,
        enabledMacros,
        period,
        customFrom: period === "CUSTOM" ? customFrom || undefined : undefined,
        customTo: period === "CUSTOM" ? customTo || undefined : undefined,
        estimationLookbackDays: 252,
      }),
    [
      data.positions,
      data.returnSeries,
      factorSeriesState.series,
      data.navGbp,
      marketProxy,
      enabledMacros,
      period,
      customFrom,
      customTo,
    ],
  );

  useWindowStatus({
    source: `Factor attribution (${marketProxy} · ${attr.period} · ${attr.periodObs} days · β est ${attr.estimationObs}D)`,
    rows: attr.stocks.length,
    updatedAt: null,
    stale: false,
  });

  const toggleMacro = (key: MacroFactorKey) => {
    setMacroToggles((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCustomDate = (field: "from" | "to", value: string) => {
    if (field === "from") setCustomFrom(value);
    else setCustomTo(value);
    setPeriod("CUSTOM");
  };

  const factorCols: Column<FactorAttributionRow>[] = useMemo(
    () => [
      {
        key: "factor",
        header: "Factor",
        render: (r) => (
          <span>
            <strong>{r.label}</strong>{" "}
            <span className="rs-tag">{r.kind === "alpha" ? "Residual" : r.sourceLabel}</span>
          </span>
        ),
        sortValue: (r) => r.label,
      },
      {
        key: "kind",
        header: "Group",
        render: (r) => r.kind.charAt(0).toUpperCase() + r.kind.slice(1),
        sortValue: (r) => r.kind,
      },
      {
        key: "beta",
        header: "Beta",
        numeric: true,
        render: (r) => fmtNum(r.beta, 2),
        sortValue: (r) => r.beta,
      },
      {
        key: "factorRet",
        header: "Factor Ret %",
        numeric: true,
        render: (r) => (
          <span className={toneClass(r.factorReturnPct)}>
            {r.factorReturnPct !== null ? fmtPct(r.factorReturnPct, 2, true) : "—"}
          </span>
        ),
        sortValue: (r) => r.factorReturnPct,
      },
      {
        key: "contribPct",
        header: "Contrib %",
        numeric: true,
        render: (r) => <strong className={toneClass(r.contribPct)}>{fmtPct(r.contribPct, 2, true)}</strong>,
        sortValue: (r) => r.contribPct,
      },
      {
        key: "contribBps",
        header: "Contrib bps",
        numeric: true,
        render: (r) => <span className={toneClass(r.contribBps)}>{fmtBps(r.contribBps, true)}</span>,
        sortValue: (r) => r.contribBps,
      },
      {
        key: "share",
        header: "Share of Total %",
        numeric: true,
        render: (r) => (r.shareOfTotalPct !== null ? fmtPct(r.shareOfTotalPct, 1) : "—"),
        sortValue: (r) => r.shareOfTotalPct,
      },
    ],
    [],
  );

  const factorTotals: TotalsRow[] = useMemo(
    () => [
      {
        key: "total",
        cells: {
          factor: <strong>Total Portfolio Return ({attr.linked === "carino" ? "Carino" : "Arith"})</strong>,
          contribPct: <strong className={toneClass(attr.totalReturnPct)}>{fmtPct(attr.totalReturnPct, 2, true)}</strong>,
          contribBps: <strong className={toneClass(attr.totalReturnBps)}>{fmtBps(attr.totalReturnBps, true)}</strong>,
          share: <strong>100.0%</strong>,
        },
        accent: ["contribPct"],
      },
    ],
    [attr.linked, attr.totalReturnPct, attr.totalReturnBps],
  );

  const stockCols: Column<StockAttributionRow>[] = useMemo(
    () => [
      {
        key: "symbol",
        header: "Symbol",
        render: (r) => (
          <button type="button" className="rs-link" onClick={() => setActiveTicker(r.symbol)}>
            <strong>{r.symbol}</strong>
          </button>
        ),
        sortValue: (r) => r.symbol,
      },
      {
        key: "sector",
        header: "ETF",
        render: (r) => <span className="rs-tag">{r.sectorEtf}</span>,
        sortValue: (r) => r.sectorEtf,
      },
      {
        key: "weight",
        header: "Weight %",
        numeric: true,
        render: (r) => fmtPct(r.weightPct, 1),
        sortValue: (r) => Math.abs(r.weightPct),
      },
      {
        key: "periodRet",
        header: "Period Ret %",
        numeric: true,
        render: (r) => <strong className={toneClass(r.periodReturnPct)}>{fmtPct(r.periodReturnPct, 2, true)}</strong>,
        sortValue: (r) => r.periodReturnPct,
      },
      {
        key: "mkt",
        header: "Market %",
        numeric: true,
        render: (r) => <span className={toneClass(r.marketContribPct)}>{fmtPct(r.marketContribPct, 2, true)}</span>,
        sortValue: (r) => r.marketContribPct,
      },
      {
        key: "ind",
        header: "Industry ⊥ %",
        numeric: true,
        render: (r) => <span className={toneClass(r.industryContribPct)}>{fmtPct(r.industryContribPct, 2, true)}</span>,
        sortValue: (r) => r.industryContribPct,
      },
      {
        key: "macro",
        header: "Macro/Rates %",
        numeric: true,
        render: (r) => <span className={toneClass(r.macroContribPct)}>{fmtPct(r.macroContribPct, 2, true)}</span>,
        sortValue: (r) => r.macroContribPct,
      },
      {
        key: "alpha",
        header: "Idio Alpha %",
        numeric: true,
        render: (r) => <span className={toneClass(r.alphaPct)}>{fmtPct(r.alphaPct, 2, true)}</span>,
        sortValue: (r) => r.alphaPct,
      },
      {
        key: "totalBps",
        header: "Impact bps",
        numeric: true,
        render: (r) => <strong className={toneClass(r.totalImpactBps)}>{fmtBps(r.totalImpactBps, true)}</strong>,
        sortValue: (r) => r.totalImpactBps,
      },
      {
        key: "factorBps",
        header: "Factor bps",
        numeric: true,
        render: (r) => <span className={toneClass(r.factorImpactBps)}>{fmtBps(r.factorImpactBps, true)}</span>,
        sortValue: (r) => r.factorImpactBps,
      },
      {
        key: "alphaBps",
        header: "Alpha bps",
        numeric: true,
        render: (r) => <span className={toneClass(r.alphaImpactBps)}>{fmtBps(r.alphaImpactBps, true)}</span>,
        sortValue: (r) => r.alphaImpactBps,
      },
    ],
    [setActiveTicker],
  );

  const stockTotals: TotalsRow[] = useMemo(() => {
    const totalBps = attr.stocks.reduce((s, r) => s + r.totalImpactBps, 0);
    const factorBps = attr.stocks.reduce((s, r) => s + r.factorImpactBps, 0);
    const alphaBps = attr.stocks.reduce((s, r) => s + r.alphaImpactBps, 0);
    return [
      {
        key: "sum",
        cells: {
          symbol: <strong>Σ Holdings</strong>,
          totalBps: <strong className={toneClass(totalBps)}>{fmtBps(totalBps, true)}</strong>,
          factorBps: <span className={toneClass(factorBps)}>{fmtBps(factorBps, true)}</span>,
          alphaBps: <span className={toneClass(alphaBps)}>{fmtBps(alphaBps, true)}</span>,
        },
        accent: ["totalBps"],
      },
    ];
  }, [attr.stocks]);

  const cumulativeSeries: XySeries[] = useMemo(() => {
    if (attr.cumulativeSeries.length === 0) return [];
    return [
      {
        label: "Total Return %",
        tone: "primary",
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.totalPct, label: pt.date })),
      },
      {
        label: `Market (${marketProxy})`,
        tone: "secondary",
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.marketPct, label: pt.date })),
      },
      {
        label: "Industry ⊥",
        tone: "up",
        dashed: true,
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.industryPct, label: pt.date })),
      },
      {
        label: "Macro/Rates ⊥",
        tone: "muted",
        dashed: true,
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.macroPct, label: pt.date })),
      },
      {
        label: "Alpha",
        tone: "down",
        dashed: true,
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.alphaPct, label: pt.date })),
      },
    ];
  }, [attr.cumulativeSeries, marketProxy]);

  const xTicks = useMemo(() => {
    const n = attr.cumulativeSeries.length;
    if (n === 0) return [];
    const step = Math.max(1, Math.floor((n - 1) / 4));
    const ticks: { x: number; label: string }[] = [];
    for (let i = 0; i < n; i += step) {
      ticks.push({ x: i, label: attr.cumulativeSeries[i]!.date.slice(2) });
    }
    if (ticks[ticks.length - 1]?.x !== n - 1) {
      ticks.push({ x: n - 1, label: attr.cumulativeSeries[n - 1]!.date.slice(2) });
    }
    return ticks;
  }, [attr.cumulativeSeries]);

  const maxAbsBps = useMemo(() => {
    let m = 1;
    for (const r of attr.factorRows) {
      if (Math.abs(r.contribBps) > m) m = Math.abs(r.contribBps);
    }
    return m;
  }, [attr.factorRows]);

  const loading = data.loading || ((data.historyLoading || factorSeriesState.loading) && attr.periodObs === 0);
  const residualCheck = Math.abs(attr.factorContribPct + attr.alphaPct - attr.totalReturnPct);

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Factor Performance Attribution</h2>
          <div className="rs-head__sub">
            {attr.fromDate && attr.toDate
              ? `${attr.fromDate} to ${attr.toDate} (${attr.periodObs} trading days) · β estimated over ${attr.estimationObs}D ending ${attr.estimationEndDate ?? attr.toDate}`
              : "Exact Carino-linked orthogonalised factor & stock selection attribution"}
          </div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Summary</Button>
          <Button onClick={() => setSubpage("BRINS")}>Brinson</Button>
          <Button onClick={() => setSubpage("EXPOS")}>Exposure</Button>
          <Button onClick={() => openCommand("RISK FACTOR")}>Risk Factor</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Attribution period">
          <span className="rs-group__label">Period</span>
          {FACTOR_ATTR_PERIODS.filter((p) => p !== "CUSTOM").map((p) => (
            <Button
              key={p}
              className={period === p ? "rs-on" : ""}
              onClick={() => setPeriod(p)}
            >
              {p}
            </Button>
          ))}
        </div>

        <div className="fa-dates" aria-label="Custom date range">
          <span className="rs-group__label">Custom</span>
          <input
            type="date"
            className="fa-date-input"
            aria-label="Attribution start date"
            value={customFrom || attr.fromDate || ""}
            onChange={(e) => handleCustomDate("from", e.target.value)}
          />
          <span className="rs-muted">–</span>
          <input
            type="date"
            className="fa-date-input"
            aria-label="Attribution end date"
            value={customTo || attr.toDate || ""}
            onChange={(e) => handleCustomDate("to", e.target.value)}
          />
        </div>

        <div className="rs-group" role="group" aria-label="Market proxy">
          <span className="rs-group__label">Market</span>
          {MARKET_PROXIES.map((p) => (
            <Button
              key={p}
              className={marketProxy === p ? "rs-on" : ""}
              onClick={() => setMarketProxy(p)}
            >
              {p}
            </Button>
          ))}
        </div>

        <div className="rs-group" role="group" aria-label="Macro factor toggles">
          <span className="rs-group__label">Macro</span>
          {MACRO_ORDER.map((key) => (
            <Button
              key={key}
              className={macroToggles[key] ? "rs-on" : ""}
              onClick={() => toggleMacro(key)}
            >
              {MACRO_FACTOR_META[key].shortLabel}
            </Button>
          ))}
        </div>
      </div>

      {loading ? (
        <LoadingRows rows={6} />
      ) : data.error ? (
        <ErrorState message="Could not load portfolio positions." details={data.error} onRetry={data.reloadPositions} />
      ) : data.positions.length === 0 ? (
        <EmptyState>
          No priced open positions found. Book trades or ensure market quotes are available to run factor attribution.
        </EmptyState>
      ) : (
        <>
          {(data.historyLoading || factorSeriesState.loading) && (
            <p className="rs-note">Loading daily return series for holdings, sector ETFs, and Treasury curve tenors...</p>
          )}
          {attr.unavailableMacros.length > 0 && !factorSeriesState.loading && (
            <p className="rs-note">
              Unavailable macro series (skipped):{" "}
              {attr.unavailableMacros.map((k) => MACRO_FACTOR_META[k].shortLabel).join(", ")}.
            </p>
          )}

          {attr.periodObs === 0 ? (
            <EmptyState>
              Insufficient overlapping daily return history for the selected period ({attr.fromDate ?? "—"} to{" "}
              {attr.toDate ?? "—"}). Try a broader period or verify market data.
            </EmptyState>
          ) : (
            <>
              <div className="rs-strip">
                <div className="rs-cell">
                  <span className="rs-cell__label">Total Return</span>
                  <span className={`rs-cell__value ${toneClass(attr.totalReturnPct)}`}>
                    {fmtPct(attr.totalReturnPct, 2, true)}
                  </span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Market ({marketProxy})</span>
                  <span className={`rs-cell__value ${toneClass(attr.marketContribPct)}`}>
                    {fmtPct(attr.marketContribPct, 2, true)}
                  </span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Industry ⊥ Total</span>
                  <span className={`rs-cell__value ${toneClass(attr.industryContribPct)}`}>
                    {fmtPct(attr.industryContribPct, 2, true)}
                  </span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Macro/Rates ⊥</span>
                  <span className={`rs-cell__value ${toneClass(attr.macroContribPct)}`}>
                    {fmtPct(attr.macroContribPct, 2, true)}
                  </span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Idio Alpha</span>
                  <span className={`rs-cell__value ${toneClass(attr.alphaPct)}`}>
                    {fmtPct(attr.alphaPct, 2, true)}
                  </span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Total bps</span>
                  <span className={`rs-cell__value ${toneClass(attr.totalReturnBps)}`}>
                    {fmtBps(attr.totalReturnBps, true)}
                  </span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Est. R²</span>
                  <span className="rs-cell__value">{attr.r2 !== null ? fmtPct(attr.r2 * 100, 1) : "—"}</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Reconcile Δ</span>
                  <span className="rs-cell__value">{residualCheck.toExponential(1)}</span>
                </div>
              </div>

              <div className="rs-grid2">
                <div className="rs-card">
                  <h3 className="rs-card__title">Cumulative Attribution Over Period (%)</h3>
                  <XyChart
                    series={cumulativeSeries}
                    xTicks={xTicks}
                    yFormat={(y) => `${y.toFixed(1)}%`}
                    zeroLine
                    height={240}
                    ariaLabel="Cumulative portfolio factor performance attribution"
                  />
                </div>

                <div className="rs-card">
                  <h3 className="rs-card__title">Factor Contribution Waterfall (bps)</h3>
                  <div className="fa-bars" role="img" aria-label="Factor attribution contribution bars in basis points">
                    {attr.factorRows.map((row) => {
                      const pctHalf = Math.min(50, (Math.abs(row.contribBps) / maxAbsBps) * 48);
                      const isPos = row.contribBps >= 0;
                      const barColor =
                        row.kind === "alpha"
                          ? isPos
                            ? colours.up
                            : colours.down
                          : row.kind === "market"
                            ? colours.chart1
                            : row.kind === "industry"
                              ? colours.chart2
                              : colours.chart3;
                      return (
                        <div key={row.key} className="fa-bar-row">
                          <span className="fa-bar-row__label" title={row.label}>
                            {row.shortLabel}
                          </span>
                          <div className="fa-bar-track">
                            <div className="fa-bar-zero" />
                            <div
                              className="fa-bar-fill"
                              style={{
                                left: isPos ? "50%" : `${50 - pctHalf}%`,
                                width: `${pctHalf}%`,
                                backgroundColor: barColor,
                              }}
                            />
                          </div>
                          <span className={`fa-bar-row__val ${toneClass(row.contribBps)}`}>
                            {fmtBps(row.contribBps, true)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="fa-summary-row">
                    <span>Market: <strong>{fmtBps(attr.marketContribBps, true)}</strong></span>
                    <span>Industry ⊥: <strong>{fmtBps(attr.industryContribBps, true)}</strong></span>
                    <span>Macro ⊥: <strong>{fmtBps(attr.macroContribBps, true)}</strong></span>
                    <span>Alpha: <strong>{fmtBps(attr.alphaBps, true)}</strong></span>
                    <span>Total: <strong>{fmtBps(attr.totalReturnBps, true)}</strong></span>
                  </div>
                </div>
              </div>

              <div className="rs-card">
                <h3 className="rs-card__title">Portfolio Factor Performance Attribution</h3>
                <DataTable
                  label="Portfolio factor performance attribution breakdown"
                  columns={factorCols}
                  rows={attr.factorRows}
                  rowKey={(r) => r.key}
                  totals={factorTotals}
                  exportCsv="attr-factor-portfolio"
                />
                <p className="rs-note">
                  Orthogonalised sequentially via Gram-Schmidt (max |r| = {attr.maxOffDiagCorr.toExponential(1)}). Multi-period
                  returns linked via {attr.linked === "carino" ? "Carino logarithmic smoothing" : "arithmetic sum"} so Market +
                  Industry ⊥ + Macro/Rates ⊥ + Idiosyncratic Alpha equals Total Period Return exactly.
                </p>
              </div>
            </>
          )}

          <div className="rs-card">
            <h3 className="rs-card__title">Individual Stock Attribution ({attr.period})</h3>
            <DataTable
              label="Individual stock factor attribution table"
              columns={stockCols}
              rows={attr.stocks}
              rowKey={(r) => r.symbol}
              totals={stockTotals}
              initialSort={{ key: "totalBps", dir: "desc" }}
              exportCsv="attr-factor-stocks"
            />
            <p className="rs-note">
              Each stock is attributed against Market ({marketProxy}), its own sector ETF ⊥ Market, and active Macro/Rates
              factors over the selected window. Impact bps = Weight × Return × 10,000 (Factor bps + Alpha bps = Total Impact bps).
            </p>
          </div>
        </>
      )}
    </div>
  );
}
