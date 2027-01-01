import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useThemeColours } from "@shared/theme";
import {
  Button,
  DataTable,
  DateRangeInputs,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
  type XySeries,
  type XyTone,
} from "@shared/ui";
import {
  computeFactorModel,
  DETAILED_RATE_SYMBOLS,
  MACRO_FACTOR_META,
  MARKET_PROXIES,
  resolveSectorEtf,
  type FactorGranularity,
  type HoldingFactorRow,
  type IndustryFactorRow,
  type MacroFactorKey,
  type MarketProxy,
  type RateFactorRow,
} from "../factorMath";
import { fmtPct, useFactorSeries, useRiskData } from "../useRiskData";
import "./factor.css";

const LOOKBACK_OPTIONS = [60, 126, 252, 504] as const;
const MACRO_ORDER: readonly MacroFactorKey[] = ["rates", "usd", "credit"];
const SERIES_TONES: readonly XyTone[] = ["primary", "secondary", "muted", "up", "down"];

function fmtNum(val: number | null | undefined, digits = 2, signed = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const rounded = Math.abs(val) < Math.pow(10, -(digits + 2)) ? 0 : val;
  const text = Math.abs(rounded).toFixed(digits);
  if (rounded < 0) return `−${text}`;
  return signed && rounded > 0 ? `+${text}` : text;
}

export default function Factor({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();
  const colours = useThemeColours();

  const optFrom = /^\d{4}-\d{2}-\d{2}$/.test(options["from"] ?? "") ? options["from"]! : "";
  const optTo = /^\d{4}-\d{2}-\d{2}$/.test(options["to"] ?? "") ? options["to"]! : "";
  const hasCustomDates = Boolean(optFrom || optTo);
  const parsedDays = Number(options["days"] ?? "252");
  const lookbackDays = hasCustomDates
    ? 504
    : (LOOKBACK_OPTIONS.includes(parsedDays as (typeof LOOKBACK_OPTIONS)[number])
        ? (parsedDays as (typeof LOOKBACK_OPTIONS)[number])
        : 252);

  const [granularity, setGranularity] = useState<FactorGranularity>("detailed");
  const [marketProxy, setMarketProxy] = useState<MarketProxy>("SPY");
  const [macroToggles, setMacroToggles] = useState<Record<MacroFactorKey, boolean>>({
    rates: true,
    usd: false,
    credit: false,
  });

  const enabledMacros = useMemo(
    () => MACRO_ORDER.filter((k) => macroToggles[k]),
    [macroToggles],
  );

  const data = useRiskData(lookbackDays);

  const requiredFactorSymbols = useMemo(() => {
    const syms = new Set<string>([marketProxy]);
    for (const p of data.positions) {
      syms.add(resolveSectorEtf(p.sector, p.industry));
    }
    if (granularity === "detailed" || macroToggles.rates) {
      for (const s of DETAILED_RATE_SYMBOLS) syms.add(s);
    }
    for (const key of enabledMacros) {
      for (const s of MACRO_FACTOR_META[key].symbols) syms.add(s);
    }
    return [...syms];
  }, [marketProxy, data.positions, enabledMacros, granularity, macroToggles.rates]);

  const factorSeriesState = useFactorSeries(requiredFactorSymbols, lookbackDays);

  const filteredPosSeries = useMemo(() => {
    if (!hasCustomDates) return data.returnSeries;
    const lo = optFrom && optTo ? (optFrom <= optTo ? optFrom : optTo) : optFrom;
    const hi = optFrom && optTo ? (optFrom <= optTo ? optTo : optFrom) : optTo;
    const out: typeof data.returnSeries = {};
    for (const [k, pts] of Object.entries(data.returnSeries)) {
      const f = pts.filter((p) => (!lo || p.date >= lo) && (!hi || p.date <= hi));
      if (f.length > 0) out[k] = f;
    }
    return out;
  }, [data.returnSeries, hasCustomDates, optFrom, optTo]);

  const filteredFactorSeries = useMemo(() => {
    if (!hasCustomDates) return factorSeriesState.series;
    const lo = optFrom && optTo ? (optFrom <= optTo ? optFrom : optTo) : optFrom;
    const hi = optFrom && optTo ? (optFrom <= optTo ? optTo : optFrom) : optTo;
    const out: typeof factorSeriesState.series = {};
    for (const [k, pts] of Object.entries(factorSeriesState.series)) {
      const f = pts.filter((p) => (!lo || p.date >= lo) && (!hi || p.date <= hi));
      if (f.length > 0) out[k] = f;
    }
    return out;
  }, [factorSeriesState.series, hasCustomDates, optFrom, optTo]);

  const model = useMemo(
    () =>
      computeFactorModel({
        positions: data.positions,
        positionSeries: filteredPosSeries,
        factorSeries: filteredFactorSeries,
        navGbp: data.navGbp,
        marketProxy,
        enabledMacros,
        lookbackDays,
        granularity,
      }),
    [
      data.positions,
      filteredPosSeries,
      filteredFactorSeries,
      data.navGbp,
      marketProxy,
      enabledMacros,
      lookbackDays,
      granularity,
    ],
  );

  useWindowStatus({
    source: `Factor model (${granularity} · ${marketProxy} · ${lookbackDays}D · ${model.observations} aligned obs)`,
    rows: model.holdings.length,
    updatedAt: null,
    stale: false,
  });

  const toggleMacro = (key: MacroFactorKey) => {
    setMacroToggles((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const holdingCols: Column<HoldingFactorRow>[] = useMemo(() => {
    const cols: Column<HoldingFactorRow>[] = [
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
        key: "weight",
        header: "Weight %",
        numeric: true,
        render: (r) => fmtPct(r.weightPct, 1),
        sortValue: (r) => r.weightPct,
      },
      {
        key: "sector",
        header: "Sector / ETF",
        render: (r) => (
          <span>
            {r.sector ?? <span className="rs-muted">Fallback</span>}{" "}
            <span className="rs-tag">{r.sectorEtf}</span>
          </span>
        ),
        sortValue: (r) => `${r.sector ?? ""}:${r.sectorEtf}`,
      },
      {
        key: "mktBeta",
        header: `${marketProxy} β`,
        numeric: true,
        render: (r) => fmtNum(r.betaByKey["market"], 2),
        sortValue: (r) => r.betaByKey["market"] ?? null,
      },
      {
        key: "mktT",
        header: "t-stat",
        numeric: true,
        render: (r) => fmtNum(r.tStatByKey["market"], 2),
        sortValue: (r) => r.tStatByKey["market"] ?? null,
      },
      {
        key: "indBeta",
        header: "Ind ⊥ β",
        numeric: true,
        render: (r) => fmtNum(r.betaByKey["industry"], 2),
        sortValue: (r) => r.betaByKey["industry"] ?? null,
      },
    ];

    for (const f of model.factors.filter((x) => x.kind === "macro")) {
      cols.push({
        key: `macro_${f.key}`,
        header: `${f.shortLabel} β`,
        numeric: true,
        render: (r) => fmtNum(r.betaByKey[f.key], 2),
        sortValue: (r) => r.betaByKey[f.key] ?? null,
      });
    }

    cols.push(
      {
        key: "r2",
        header: "R²",
        numeric: true,
        render: (r) => (r.regression ? fmtPct(r.regression.r2 * 100, 1) : "—"),
        sortValue: (r) => r.regression?.r2 ?? null,
      },
      {
        key: "idioVol",
        header: "Idio Vol %",
        numeric: true,
        render: (r) => (r.regression ? fmtPct(r.regression.decomp.idioVolPct, 1) : "—"),
        sortValue: (r) => r.regression?.decomp.idioVolPct ?? null,
      },
      {
        key: "factorVar",
        header: "Factor Var %",
        numeric: true,
        render: (r) => (r.regression ? fmtPct(r.regression.decomp.factorTotalVarPct, 1) : "—"),
        sortValue: (r) => r.regression?.decomp.factorTotalVarPct ?? null,
      },
    );

    return cols;
  }, [marketProxy, model.factors, setActiveTicker]);

  const industryCols: Column<IndustryFactorRow>[] = useMemo(
    () => [
      {
        key: "sector",
        header: "Sector / Industry",
        render: (r) => <strong>{r.sector}</strong>,
        sortValue: (r) => r.sector,
      },
      {
        key: "etf",
        header: "ETF",
        render: (r) => <span className="rs-tag">{r.etf}</span>,
        sortValue: (r) => r.etf,
      },
      {
        key: "holdings",
        header: "Names",
        numeric: true,
        render: (r) => String(r.holdingCount),
        sortValue: (r) => r.holdingCount,
      },
      {
        key: "weight",
        header: "Weight %",
        numeric: true,
        render: (r) => fmtPct(r.weightPct, 1),
        sortValue: (r) => Math.abs(r.weightPct),
      },
      {
        key: "beta",
        header: granularity === "detailed" ? "⊥ β" : "Standalone ⊥ β",
        numeric: true,
        render: (r) => fmtNum(r.beta, 2, true),
        sortValue: (r) => r.beta,
      },
      {
        key: "tStat",
        header: "t-stat",
        numeric: true,
        render: (r) => fmtNum(r.tStat, 2),
        sortValue: (r) => r.tStat,
      },
      {
        key: "volContrib",
        header: "Vol Contrib %",
        numeric: true,
        render: (r) => (r.volContribPct !== null ? fmtPct(r.volContribPct, 2) : "—"),
        sortValue: (r) => r.volContribPct,
      },
      {
        key: "varShare",
        header: "Var Share %",
        numeric: true,
        render: (r) => (r.varSharePct !== null ? fmtPct(r.varSharePct, 2) : "—"),
        sortValue: (r) => r.varSharePct,
      },
    ],
    [granularity],
  );

  const ratesCols: Column<RateFactorRow>[] = useMemo(
    () => [
      {
        key: "etf",
        header: "ETF",
        render: (r) => <span className="rs-tag">{r.etf}</span>,
        sortValue: (r) => r.etf,
      },
      {
        key: "label",
        header: "Curve Tenor",
        render: (r) => <strong>{r.label}</strong>,
        sortValue: (r) => r.etf,
      },
      {
        key: "beta",
        header: granularity === "detailed" ? "⊥ β" : "Tenor ⊥ β",
        numeric: true,
        render: (r) => fmtNum(r.beta, 2, true),
        sortValue: (r) => r.beta,
      },
      {
        key: "tStat",
        header: "t-stat",
        numeric: true,
        render: (r) => fmtNum(r.tStat, 2),
        sortValue: (r) => r.tStat,
      },
      {
        key: "volContrib",
        header: "Vol Contrib %",
        numeric: true,
        render: (r) => (r.volContribPct !== null ? fmtPct(r.volContribPct, 2) : "—"),
        sortValue: (r) => r.volContribPct,
      },
      {
        key: "varShare",
        header: "Var Share %",
        numeric: true,
        render: (r) => (r.varSharePct !== null ? fmtPct(r.varSharePct, 2) : "—"),
        sortValue: (r) => r.varSharePct,
      },
    ],
    [granularity],
  );

  const rollingSeries: XySeries[] = useMemo(() => {
    if (model.rolling.length === 0) return [];
    // Plot up to 6 key factors so detailed models with many sector ETFs stay readable.
    const indexed = model.factors.map((f, fIdx) => ({ f, fIdx }));
    const picked = indexed.length <= 6
      ? indexed
      : [
          ...indexed.filter((x) => x.f.kind === "market"),
          ...indexed.filter((x) => x.f.kind === "industry").slice(0, 2),
          ...indexed.filter((x) => x.f.kind === "macro").slice(0, 3),
        ];
    return picked.map(({ f, fIdx }, toneIdx) => ({
      label: f.shortLabel,
      tone: SERIES_TONES[toneIdx % SERIES_TONES.length] ?? "primary",
      dashed: f.kind === "macro",
      points: model.rolling.map((pt, idx) => ({
        x: idx,
        y: pt.betas[fIdx] ?? 0,
        label: pt.date,
      })),
    }));
  }, [model.factors, model.rolling]);

  const rollingTicks = useMemo(() => {
    const n = model.rolling.length;
    if (n === 0) return [];
    const step = Math.max(1, Math.floor((n - 1) / 4));
    const ticks: { x: number; label: string }[] = [];
    for (let i = 0; i < n; i += step) {
      ticks.push({ x: i, label: model.rolling[i]!.date.slice(2) });
    }
    if (ticks[ticks.length - 1]?.x !== n - 1) {
      ticks.push({ x: n - 1, label: model.rolling[n - 1]!.date.slice(2) });
    }
    return ticks;
  }, [model.rolling]);

  const port = model.portfolio;
  const loading = data.loading || ((data.historyLoading || factorSeriesState.loading) && !port && model.holdings.length === 0);

  const stackSegments = port
    ? [
        { key: "market", label: `Market (${marketProxy})`, pct: port.decomp.marketVarPct, colour: colours.chart1 },
        { key: "industry", label: "Industry ⊥ Market", pct: port.decomp.industryVarPct, colour: colours.chart2 },
        { key: "macro", label: "Macro ⊥ (M,I)", pct: port.decomp.macroVarPct, colour: colours.chart3 },
        { key: "idio", label: "Idiosyncratic", pct: port.decomp.idioVarPct, colour: colours.chart4 },
      ]
    : [];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Orthogonalised Multi-Factor Risk Model</h2>
          <div className="rs-head__sub">
            Market ({marketProxy}) ·{" "}
            {granularity === "detailed"
              ? "Per-Industry ETFs ⊥ Prior · Multi-Tenor Rates (SHY/IEF/TLT) ⊥ Prior"
              : "Industry ⊥ Market · Macro ⊥ (Market, Industry)"}{" "}
            · {lookbackDays}D lookback · {model.observations} aligned obs
          </div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Overview</Button>
          <Button onClick={() => setSubpage("STRESS")}>Stress Tests</Button>
          <Button onClick={() => setSubpage("LIQ")}>Liquidity</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Model granularity">
          <span className="rs-group__label">Mode</span>
          {(["summary", "detailed"] as const).map((g) => (
            <Button
              key={g}
              className={granularity === g ? "rs-on" : "rs-off"}
              aria-pressed={granularity === g}
              onClick={() => setGranularity(g)}
            >
              {g === "summary" ? "Summary" : "Detailed"}
            </Button>
          ))}
        </div>

        <div className="rs-group" role="group" aria-label="Lookback window">
          <span className="rs-group__label">Lookback</span>
          {LOOKBACK_OPTIONS.map((d) => (
            <Button
              key={d}
              className={!hasCustomDates && lookbackDays === d ? "rs-on" : "rs-off"}
              aria-pressed={!hasCustomDates && lookbackDays === d}
              onClick={() => setOptions({ days: String(d), from: null, to: null })}
            >
              {d}D
            </Button>
          ))}
        </div>

        <DateRangeInputs
          label="Dates"
          ariaLabelPrefix="Factor model"
          from={optFrom}
          to={optTo}
          active={hasCustomDates}
          onChange={(from, to) => setOptions({ from: from || null, to: to || null })}
          onClear={() => setOptions({ from: null, to: null })}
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
          {MACRO_ORDER.map((key) => (
            <Button
              key={key}
              className={macroToggles[key] ? "rs-on" : "rs-off"}
              aria-pressed={macroToggles[key]}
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
          No priced open positions found. Book trades or ensure market quotes are available to run the factor model.
        </EmptyState>
      ) : (
        <>
          {(data.historyLoading || factorSeriesState.loading) && (
            <p className="rs-note">Loading daily return series for holdings, sector ETFs, and macro factors...</p>
          )}
          {model.unavailableMacros.length > 0 && !factorSeriesState.loading && (
            <p className="rs-note">
              Unavailable macro series (skipped from regression):{" "}
              {model.unavailableMacros.map((k) => MACRO_FACTOR_META[k].description).join("; ")}.
            </p>
          )}
          {model.ratesSource && (
            <p className="rs-note">
              Rates factor source:{" "}
              <strong>
                {model.ratesSource === "^TNX"
                  ? "^TNX"
                  : model.ratesBreakdown.length > 0 && granularity === "detailed"
                    ? model.ratesBreakdown.map((r) => r.etf).join(" / ")
                    : model.ratesSource}
              </strong>
              {model.ratesSource === "^TNX"
                ? " (inverted daily yield change fallback)"
                : granularity === "detailed"
                  ? " (orthogonalised curve tenor returns)"
                  : " (daily total return proxy)"}
              .
            </p>
          )}

          {port ? (
            <>
              <div className="rs-strip">
                <div className="rs-cell">
                  <span className="rs-cell__label">Total Ann Vol</span>
                  <span className="rs-cell__value">{fmtPct(port.decomp.totalVolPct, 1)}</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">R² / Adj R²</span>
                  <span className="rs-cell__value">
                    {fmtPct(port.r2 * 100, 1)} / {fmtPct(port.adjR2 * 100, 1)}
                  </span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Market Var %</span>
                  <span className="rs-cell__value">{fmtPct(port.decomp.marketVarPct, 1)}</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Industry ⊥ %</span>
                  <span className="rs-cell__value">{fmtPct(port.decomp.industryVarPct, 1)}</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Macro ⊥ %</span>
                  <span className="rs-cell__value">{fmtPct(port.decomp.macroVarPct, 1)}</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Idiosyncratic %</span>
                  <span className="rs-cell__value">{fmtPct(port.decomp.idioVarPct, 1)}</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Idio Ann Vol</span>
                  <span className="rs-cell__value">{fmtPct(port.decomp.idioVolPct, 1)}</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Alpha (Ann)</span>
                  <span className={`rs-cell__value ${port.alphaAnnPct >= 0 ? "rs-up" : "rs-down"}`}>
                    {fmtPct(port.alphaAnnPct, 2, true)}
                  </span>
                </div>
              </div>

              <div className="rs-card">
                <h3 className="rs-card__title">Portfolio Variance Decomposition (Exact Euler Additive = 100%)</h3>
                <div className="rf-stack" role="img" aria-label="Portfolio variance decomposition stacked bar">
                  {stackSegments.map((seg) => (
                    <div
                      key={seg.key}
                      className="rf-stack__seg"
                      style={{
                        width: `${Math.max(0, seg.pct).toFixed(2)}%`,
                        backgroundColor: seg.colour,
                      }}
                      title={`${seg.label}: ${seg.pct.toFixed(2)}%`}
                    />
                  ))}
                </div>
                <div className="rf-legend">
                  {stackSegments.map((seg) => (
                    <span key={seg.key} className="rf-legend__item">
                      <span className="rf-legend__swatch" style={{ backgroundColor: seg.colour }} />
                      <span>
                        {seg.label}: <strong>{fmtPct(seg.pct, 1)}</strong>
                      </span>
                    </span>
                  ))}
                  <span className="rf-legend__item rs-muted">
                    Sum: {fmtPct(port.decomp.factorTotalVarPct + port.decomp.idioVarPct, 2)}
                  </span>
                </div>
              </div>
            </>
          ) : (
            <EmptyState>
              Insufficient overlapping daily return history across portfolio holdings and factors ({model.observations} aligned days).
              Ensure market history is available for your positions and {marketProxy}.
            </EmptyState>
          )}

          <div className="rs-grid2">
            <div className="rs-card">
              <h3 className="rs-card__title">
                Per-Industry Betas &amp; Risk Contribution ({granularity === "detailed" ? "Joint ⊥ Basis" : "Standalone ⊥ Market"})
              </h3>
              {model.industryBreakdown.length > 0 ? (
                <DataTable
                  label="Per-industry orthogonalised betas and risk contributions"
                  columns={industryCols}
                  rows={model.industryBreakdown}
                  rowKey={(r) => r.etf}
                  initialSort={{ key: "weight", dir: "desc" }}
                  exportCsv="risk-factor-industries"
                />
              ) : (
                <EmptyState>No sector ETF mappings found for current holdings.</EmptyState>
              )}
            </div>

            <div className="rs-card">
              <h3 className="rs-card__title">
                Rates Curve Tenor Breakdown ({granularity === "detailed" ? "Joint ⊥ Basis" : "Standalone Tenors"})
              </h3>
              {model.ratesBreakdown.length > 0 ? (
                <DataTable
                  label="US Treasury curve tenor beta breakdown"
                  columns={ratesCols}
                  rows={model.ratesBreakdown}
                  rowKey={(r) => r.key}
                  initialSort={{ key: "etf", dir: "asc" }}
                  exportCsv="risk-factor-rates-tenors"
                />
              ) : (
                <EmptyState>Rates curve ETFs (SHY, IEF, TLT) or ^TNX history unavailable.</EmptyState>
              )}
            </div>
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Per-Holding Factor Loadings</h3>
            <DataTable
              label="Per-holding orthogonalised factor loadings"
              columns={holdingCols}
              rows={model.holdings}
              rowKey={(r) => r.symbol}
              initialSort={{ key: "weight", dir: "desc" }}
              exportCsv="risk-factor-loadings"
            />
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">{model.rollingWindow}D Rolling Portfolio Factor Betas</h3>
            {rollingSeries.length > 0 ? (
              <XyChart
                series={rollingSeries}
                xTicks={rollingTicks}
                yFormat={(y) => y.toFixed(2)}
                zeroLine
                height={240}
                ariaLabel="60-day rolling portfolio factor betas"
              />
            ) : (
              <EmptyState>
                Need at least {model.rollingWindow} aligned trading days to compute rolling factor betas (currently {model.observations}). Select 126D+ lookback.
              </EmptyState>
            )}
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">
              Orthogonality Check Matrix (max |r| = {model.maxOffDiagCorr.toExponential(1)})
            </h3>
            {model.correlations.length > 0 && port ? (
              <>
                <div className="rf-matrix-wrap">
                  <table className="rf-matrix" aria-label="Orthogonalised factor correlation matrix">
                    <thead>
                      <tr>
                        <th>Factor</th>
                        {model.factors.map((f) => (
                          <th key={f.key}>{f.shortLabel}</th>
                        ))}
                        <th>Port β</th>
                        <th>t-stat</th>
                        <th>Var %</th>
                      </tr>
                    </thead>
                    <tbody>
                      {model.factors.map((rowF, i) => (
                        <tr key={rowF.key}>
                          <td>{rowF.label}</td>
                          {model.factors.map((colF, j) => {
                            const val = model.correlations[i]?.[j] ?? 0;
                            const display = Math.abs(val) < 1e-10 ? 0 : val;
                            return (
                              <td key={colF.key} className={i === j ? "rf-matrix__diag" : "rf-matrix__zero"}>
                                {display.toFixed(2)}
                              </td>
                            );
                          })}
                          <td>{fmtNum(port.betas[i], 2)}</td>
                          <td>{fmtNum(port.tStats[i], 2)}</td>
                          <td>{fmtPct(port.decomp.factorVarPcts[i] ?? 0, 1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="rs-note">
                  Sequential Gram-Schmidt orthogonalisation guarantees zero pairwise correlation across factors so
                  variance shares add exactly to 100.00%.
                </p>
              </>
            ) : (
              <EmptyState>Orthogonality matrix requires an active portfolio regression.</EmptyState>
            )}
          </div>
        </>
      )}
    </div>
  );
}
