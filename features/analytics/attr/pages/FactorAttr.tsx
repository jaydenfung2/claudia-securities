import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay, formatPrice, todayUk } from "@shared/format";
import { effectiveBookedTrades } from "@shared/portfolio/valuation";
import { useThemeColours } from "@shared/theme";
import {
  Button,
  DataTable,
  DateRangeInputs,
  EmptyState,
  ErrorState,
  LoadingRows,
  useOpenCommand,
  useSetActiveTicker,
  useSetOptions,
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
import { useFactorSeries } from "@features/analytics/risk/useRiskData";
import { usePnlData } from "@features/analytics/pnl/usePnlData";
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

type CurveGroupKey = "total" | "market" | "industry" | "macro" | "fx" | "alpha";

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

function parseInitialPeriod(raw?: string, hasCustomDates?: boolean): FactorAttrPeriod {
  if (hasCustomDates) return "CUSTOM";
  const up = (raw ?? "3M").toUpperCase();
  if ((FACTOR_ATTR_PERIODS as readonly string[]).includes(up)) return up as FactorAttrPeriod;
  return "3M";
}

function isIsoDay(s: string | undefined): s is string {
  return Boolean(s && /^\d{4}-\d{2}-\d{2}$/.test(s));
}

export default function FactorAttr({ options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const setOptions = useSetOptions();
  const setActiveTicker = useSetActiveTicker();
  const openCommand = useOpenCommand();
  const colours = useThemeColours();

  const optFrom = isIsoDay(options["from"]) ? options["from"] : "";
  const optTo = isIsoDay(options["to"]) ? options["to"] : "";
  const period = parseInitialPeriod(options["range"], Boolean(optFrom || optTo));

  const [marketProxy, setMarketProxy] = useState<MarketProxy>("SPY");
  const [macroToggles, setMacroToggles] = useState<Record<MacroFactorKey, boolean>>({
    rates: true,
    usd: true,
    credit: true,
  });
  const [selectedFactorKey, setSelectedFactorKey] = useState<string | null>(null);
  const [drillMode, setDrillMode] = useState<"contrib" | "factorRet">("contrib");
  const [compareTotal, setCompareTotal] = useState(false);
  const [visibleGroups, setVisibleGroups] = useState<Record<CurveGroupKey, boolean>>({
    total: true,
    market: true,
    industry: false,
    macro: false,
    fx: false,
    alpha: true,
  });

  const enabledMacros = useMemo(
    () => MACRO_ORDER.filter((k) => macroToggles[k]),
    [macroToggles],
  );

  // Use cached P&L snapshot to get ALL traded securities (open & closed), FX bars, sectors, and industries.
  const pnlData = usePnlData("SI", null);

  const requiredFactorSymbols = useMemo(() => {
    const syms = new Set<string>([marketProxy, ...DETAILED_RATE_SYMBOLS]);
    const booked = effectiveBookedTrades(pnlData.trades);
    for (const t of booked) {
      if (t.exchange.trim().toUpperCase() === "CASH") continue;
      const sym = t.symbol.trim().toUpperCase();
      syms.add(resolveSectorEtf(pnlData.sectorsBySymbol[sym] ?? null, pnlData.industriesBySymbol[sym] ?? null));
    }
    for (const key of enabledMacros) {
      for (const s of MACRO_FACTOR_META[key].symbols) syms.add(s);
    }
    return [...syms];
  }, [marketProxy, pnlData.trades, pnlData.sectorsBySymbol, pnlData.industriesBySymbol, enabledMacros]);

  const factorSeriesState = useFactorSeries(requiredFactorSymbols, HISTORY_LOOKBACK_DAYS);

  const attr = useMemo(
    () =>
      computeFactorAttribution({
        positions: [],
        positionSeries: {},
        factorSeries: factorSeriesState.series,
        navGbp: pnlData.valuation?.totalNavGbp ?? 0,
        marketProxy,
        enabledMacros,
        period,
        customFrom: period === "CUSTOM" ? optFrom || undefined : undefined,
        customTo: period === "CUSTOM" ? optTo || undefined : undefined,
        estimationLookbackDays: 252,
        tradeReplay: {
          trades: pnlData.trades,
          posBarsBySecId: pnlData.posBarsBySecId,
          fxBarsByCcy: pnlData.fxHistByCcy,
          quotes: pnlData.quotes,
          liveFx: pnlData.fxLive,
          sectorBySymbol: pnlData.sectorsBySymbol,
          industryBySymbol: pnlData.industriesBySymbol,
          startingCapital: pnlData.startingCapital,
          baseCurrency: pnlData.baseCurrency,
          inceptionDateIso: pnlData.inceptionDate,
          refDateIso: todayUk(),
        },
      }),
    [
      factorSeriesState.series,
      pnlData.valuation?.totalNavGbp,
      pnlData.trades,
      pnlData.posBarsBySecId,
      pnlData.fxHistByCcy,
      pnlData.quotes,
      pnlData.fxLive,
      pnlData.sectorsBySymbol,
      pnlData.industriesBySymbol,
      pnlData.startingCapital,
      pnlData.baseCurrency,
      pnlData.inceptionDate,
      marketProxy,
      enabledMacros,
      period,
      optFrom,
      optTo,
    ],
  );

  const activeFactorRow = useMemo(
    () => (selectedFactorKey ? attr.factorRows.find((r) => r.key === selectedFactorKey) ?? null : null),
    [selectedFactorKey, attr.factorRows],
  );

  useWindowStatus({
    source: `Factor attribution (${marketProxy} · ${attr.period} · ${attr.periodObs} days · β est ${attr.estimationObs}D)`,
    rows: attr.stocks.length,
    updatedAt: pnlData.updatedAt,
    stale: pnlData.anyStale,
  });

  const toggleMacro = (key: MacroFactorKey) => {
    setMacroToggles((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const selectPeriod = (next: FactorAttrPeriod) => {
    setOptions({ range: next, from: null, to: null });
  };

  const handleCustomDates = (nextFrom: string, nextTo: string) => {
    setOptions({
      range: "CUSTOM",
      from: nextFrom || null,
      to: nextTo || null,
    });
  };

  const selectFactor = (key: string) => {
    setSelectedFactorKey((prev) => (prev === key ? null : key));
  };

  const toggleGroupLine = (key: CurveGroupKey) => {
    setVisibleGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const hasFxRow = Math.abs(attr.fxContribPct) > 1e-6;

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
        header: "Factor Ret % (⊥)",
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
          <span className="rs-actions">
            <button type="button" className="rs-link" onClick={() => setActiveTicker(r.symbol)}>
              <strong>{r.symbol}</strong>
            </button>
            {r.closed && <span className="rs-tag">CLOSED</span>}
            {r.entryDate && (
              <span
                className="rs-tag"
                title={`Entered ${formatDay(r.entryDate)}${r.entryPrice !== null ? ` at ${formatPrice(r.entryPrice, 2)}` : ""}`}
              >
                since {formatDay(r.entryDate)}
              </span>
            )}
          </span>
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
        key: "held",
        header: "Held",
        numeric: true,
        render: (r) => `${r.heldDays}d`,
        sortValue: (r) => r.heldDays,
      },
      {
        key: "weight",
        header: "End Wt %",
        numeric: true,
        render: (r) => fmtPct(r.weightPct, 1),
        sortValue: (r) => Math.abs(r.weightPct),
      },
      {
        key: "periodRet",
        header: "Held Ret %",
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

  const effectiveDrillMode =
    activeFactorRow && activeFactorRow.factorReturnPct === null ? "contrib" : drillMode;

  const chartSeries: XySeries[] = useMemo(() => {
    if (attr.cumulativeSeries.length === 0) return [];

    if (activeFactorRow) {
      const pts = attr.factorCumulativeByKey[activeFactorRow.key] ?? [];
      if (pts.length === 0) return [];
      const out: XySeries[] = [
        {
          label:
            effectiveDrillMode === "factorRet"
              ? `${activeFactorRow.shortLabel} ⊥ Return %`
              : `${activeFactorRow.shortLabel} Contrib %`,
          tone:
            activeFactorRow.kind === "market"
              ? "primary"
              : activeFactorRow.kind === "alpha"
                ? "up"
                : "secondary",
          points: pts.map((pt, idx) => ({
            x: idx,
            y: effectiveDrillMode === "factorRet" ? (pt.factorRetPct ?? 0) : pt.contribPct,
            label: pt.date,
          })),
        },
      ];
      if (compareTotal && pts.length === attr.cumulativeSeries.length) {
        out.push({
          label: "Total Return %",
          tone: "muted",
          dashed: true,
          points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.totalPct, label: pt.date })),
        });
      }
      return out;
    }

    const out: XySeries[] = [];
    if (visibleGroups.total) {
      out.push({
        label: "Total Return %",
        tone: "primary",
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.totalPct, label: pt.date })),
      });
    }
    if (visibleGroups.market) {
      out.push({
        label: `Market (${marketProxy})`,
        tone: "secondary",
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.marketPct, label: pt.date })),
      });
    }
    if (visibleGroups.industry) {
      out.push({
        label: "Industry ⊥",
        tone: "up",
        dashed: true,
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.industryPct, label: pt.date })),
      });
    }
    if (visibleGroups.macro) {
      out.push({
        label: "Macro/Rates ⊥",
        tone: "muted",
        dashed: true,
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.macroPct, label: pt.date })),
      });
    }
    if (hasFxRow && visibleGroups.fx) {
      out.push({
        label: "FX",
        tone: "muted",
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.fxPct ?? 0, label: pt.date })),
      });
    }
    if (visibleGroups.alpha) {
      out.push({
        label: "Alpha",
        tone: "down",
        dashed: true,
        points: attr.cumulativeSeries.map((pt, idx) => ({ x: idx, y: pt.alphaPct, label: pt.date })),
      });
    }
    return out;
  }, [attr.cumulativeSeries, attr.factorCumulativeByKey, activeFactorRow, effectiveDrillMode, compareTotal, visibleGroups, marketProxy, hasFxRow]);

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

  const loading = pnlData.loading || (factorSeriesState.loading && attr.periodObs === 0);
  const residualCheck = Math.abs(attr.factorContribPct + attr.fxContribPct + attr.alphaPct - attr.totalReturnPct);
  const hasTrades = pnlData.trades.some((t) => t.status === "booked" && t.exchange.trim().toUpperCase() !== "CASH");

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Factor Performance Attribution</h2>
          <div className="rs-head__sub">
            {attr.fromDate && attr.toDate
              ? `${attr.fromDate} to ${attr.toDate} (${attr.periodObs} trading days) · Day-by-day trade replay · β est ${attr.estimationObs}D ending ${attr.estimationEndDate ?? attr.toDate}`
              : "Exact Carino-linked orthogonalised factor & stock selection attribution"}
          </div>
        </div>
        <div className="rs-actions">
          <Button onClick={pnlData.reload} disabled={pnlData.loading}>Refresh</Button>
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
              className={period === p ? "rs-on" : "rs-off"}
              aria-pressed={period === p}
              onClick={() => selectPeriod(p)}
            >
              {p}
            </Button>
          ))}
        </div>

        <DateRangeInputs
          label="Dates"
          ariaLabelPrefix="Attribution"
          from={optFrom || attr.fromDate || ""}
          to={optTo || attr.toDate || ""}
          active={period === "CUSTOM"}
          onChange={handleCustomDates}
          onClear={() => selectPeriod("3M")}
        />

        <div className="rs-group" role="group" aria-label="Market proxy">
          <span className="rs-group__label">Market</span>
          {MARKET_PROXIES.map((p) => (
            <Button
              key={p}
              className={marketProxy === p ? "rs-on" : "rs-off"}
              aria-pressed={marketProxy === p}
              onClick={() => setMarketProxy(p)}
            >
              {p}
            </Button>
          ))}
        </div>

        <div className="rs-group" role="group" aria-label="Macro factor toggles">
          <span className="rs-group__label">Macro</span>
          {MACRO_ORDER.map((key) => {
            const on = macroToggles[key];
            return (
              <Button
                key={key}
                className={on ? "rs-on" : "rs-off"}
                aria-pressed={on}
                onClick={() => toggleMacro(key)}
              >
                {MACRO_FACTOR_META[key].shortLabel}
              </Button>
            );
          })}
        </div>
      </div>

      {loading ? (
        <LoadingRows rows={6} />
      ) : pnlData.error ? (
        <ErrorState message="Could not load portfolio trade history." details={pnlData.error} onRetry={pnlData.reload} />
      ) : !hasTrades ? (
        <EmptyState>
          No booked non-cash trades found. Book trades in TRADE to run day-by-day factor attribution.
        </EmptyState>
      ) : (
        <>
          {factorSeriesState.loading && (
            <p className="rs-note">Loading daily return series for sector ETFs and Treasury curve tenors...</p>
          )}
          {attr.unavailableMacros.length > 0 && !factorSeriesState.loading && (
            <p className="rs-note">
              Unavailable macro series (skipped):{" "}
              {attr.unavailableMacros.map((k) => MACRO_FACTOR_META[k].shortLabel).join(", ")}.
            </p>
          )}

          {attr.periodObs === 0 ? (
            <EmptyState>
              No held days or overlapping market history for the selected period ({attr.fromDate ?? "—"} to{" "}
              {attr.toDate ?? "—"}). Try a broader period or adjust the dates.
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
                {hasFxRow && (
                  <div className="rs-cell">
                    <span className="rs-cell__label">FX &amp; Cross</span>
                    <span className={`rs-cell__value ${toneClass(attr.fxContribPct)}`}>
                      {fmtPct(attr.fxContribPct, 2, true)}
                    </span>
                  </div>
                )}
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
                  <div className="fa-chart-head">
                    <h3 className="rs-card__title">
                      {activeFactorRow
                        ? `${activeFactorRow.label} — ${effectiveDrillMode === "factorRet" ? "Orthogonalised Return (%)" : "Cumulative Contrib (%)"}`
                        : "Cumulative Attribution Over Period (%)"}
                    </h3>
                    {activeFactorRow ? (
                      <div className="rs-group">
                        {activeFactorRow.factorReturnPct !== null && (
                          <>
                            <Button
                              className={effectiveDrillMode === "contrib" ? "rs-on" : "rs-off"}
                              aria-pressed={effectiveDrillMode === "contrib"}
                              onClick={() => setDrillMode("contrib")}
                            >
                              Contrib %
                            </Button>
                            <Button
                              className={effectiveDrillMode === "factorRet" ? "rs-on" : "rs-off"}
                              aria-pressed={effectiveDrillMode === "factorRet"}
                              onClick={() => setDrillMode("factorRet")}
                            >
                              Factor Ret % (⊥)
                            </Button>
                          </>
                        )}
                        <Button
                          className={compareTotal ? "rs-on" : "rs-off"}
                          aria-pressed={compareTotal}
                          onClick={() => setCompareTotal((v) => !v)}
                        >
                          + Total
                        </Button>
                        <Button onClick={() => setSelectedFactorKey(null)}>All Factors</Button>
                      </div>
                    ) : (
                      <div className="rs-group" role="group" aria-label="Chart lines">
                        {(
                          [
                            ["total", "Total"],
                            ["market", "Market"],
                            ["industry", "Industry ⊥"],
                            ["macro", "Macro ⊥"],
                            ...(hasFxRow ? [["fx", "FX"] as const] : []),
                            ["alpha", "Alpha"],
                          ] as readonly (readonly [CurveGroupKey, string])[]
                        ).map(([k, lbl]) => (
                          <button
                            key={k}
                            type="button"
                            className={`fa-chip${visibleGroups[k] ? " fa-chip--on" : ""}`}
                            aria-pressed={visibleGroups[k]}
                            onClick={() => toggleGroupLine(k)}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {activeFactorRow && (
                    <div className="fa-drill-meta">
                      <span>Beta: <strong>{fmtNum(activeFactorRow.beta, 2)}</strong></span>
                      <span>
                        Factor Ret (⊥):{" "}
                        <strong className={toneClass(activeFactorRow.factorReturnPct)}>
                          {activeFactorRow.factorReturnPct !== null ? fmtPct(activeFactorRow.factorReturnPct, 2, true) : "—"}
                        </strong>
                      </span>
                      <span>
                        Contrib:{" "}
                        <strong className={toneClass(activeFactorRow.contribPct)}>
                          {fmtPct(activeFactorRow.contribPct, 2, true)} ({fmtBps(activeFactorRow.contribBps, true)})
                        </strong>
                      </span>
                      <span>
                        Share: <strong>{activeFactorRow.shareOfTotalPct !== null ? fmtPct(activeFactorRow.shareOfTotalPct, 1) : "—"}</strong>
                      </span>
                    </div>
                  )}

                  <XyChart
                    series={chartSeries}
                    xTicks={xTicks}
                    yFormat={(y) => `${y.toFixed(1)}%`}
                    zeroLine
                    height={240}
                    ariaLabel={
                      activeFactorRow
                        ? `${activeFactorRow.label} cumulative return chart`
                        : "Cumulative portfolio factor performance attribution"
                    }
                  />
                </div>

                <div className="rs-card">
                  <div className="fa-chart-head">
                    <h3 className="rs-card__title">Factor Contribution Waterfall (bps)</h3>
                    <span className="rs-muted" style={{ fontSize: 11 }}>Click any row to plot</span>
                  </div>
                  <div className="fa-bars" role="group" aria-label="Factor attribution contribution bars in basis points">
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
                              : row.kind === "fx"
                                ? colours.chart4
                                : colours.chart3;
                      const isSelected = selectedFactorKey === row.key;
                      return (
                        <button
                          key={row.key}
                          type="button"
                          className={`fa-bar-row fa-bar-row--btn${isSelected ? " fa-bar-row--selected" : ""}`}
                          aria-pressed={isSelected}
                          onClick={() => selectFactor(row.key)}
                        >
                          <span className="fa-bar-row__label" title={row.label}>
                            {row.shortLabel}
                          </span>
                          <span className="fa-bar-track">
                            <span className="fa-bar-zero" />
                            <span
                              className="fa-bar-fill"
                              style={{
                                left: isPos ? "50%" : `${50 - pctHalf}%`,
                                width: `${pctHalf}%`,
                                backgroundColor: barColor,
                              }}
                            />
                          </span>
                          <span className={`fa-bar-row__val ${toneClass(row.contribBps)}`}>
                            {fmtBps(row.contribBps, true)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="fa-summary-row">
                    <span>Market: <strong>{fmtBps(attr.marketContribBps, true)}</strong></span>
                    <span>Industry ⊥: <strong>{fmtBps(attr.industryContribBps, true)}</strong></span>
                    <span>Macro ⊥: <strong>{fmtBps(attr.macroContribBps, true)}</strong></span>
                    {hasFxRow && <span>FX: <strong>{fmtBps(attr.fxContribBps, true)}</strong></span>}
                    <span>Alpha: <strong>{fmtBps(attr.alphaBps, true)}</strong></span>
                    <span>Total: <strong>{fmtBps(attr.totalReturnBps, true)}</strong></span>
                  </div>
                </div>
              </div>

              <div className="rs-card">
                <div className="fa-chart-head">
                  <h3 className="rs-card__title">Portfolio Factor Performance Attribution</h3>
                  <span className="rs-muted" style={{ fontSize: 11 }}>Click any row to inspect its return curve</span>
                </div>
                <DataTable
                  label="Portfolio factor performance attribution breakdown"
                  columns={factorCols}
                  rows={attr.factorRows}
                  rowKey={(r) => r.key}
                  totals={factorTotals}
                  selectedKey={selectedFactorKey}
                  onRowClick={(r) => selectFactor(r.key)}
                  exportCsv="attr-factor-portfolio"
                />
                <p className="rs-note">
                  Orthogonalised sequentially via Gram-Schmidt (max |r| = {attr.maxOffDiagCorr.toExponential(1)}). Factor
                  returns shown are the orthogonalised residuals (⊥ prior factors). Multi-period returns link via{" "}
                  {attr.linked === "carino" ? "Carino logarithmic smoothing" : "arithmetic sum"} so all components sum to
                  Total Period Return exactly.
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
              Day-by-day trade replay includes open and closed holdings strictly for the days held, measuring entries from
              actual trade date and trade price. Impact bps uses daily portfolio Carino weights (Factor bps + Alpha bps
              equals local impact; plus FX equals Total Impact bps).
            </p>
          </div>
        </>
      )}
    </div>
  );
}
