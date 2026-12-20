import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import { useThemeColours } from "@shared/theme";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  Select,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
  type XySeries,
} from "@shared/ui";
import {
  CURVE_TENORS,
  fetchAllSovereignCurves,
  G5_CURRENCIES,
  OPTIONAL_FRED_CURRENCIES,
  type RateCurrency,
  type SovereignCurveSnapshot,
} from "../cbRates";
import {
  computeCipForward,
  curveSpreadHistory,
  interpolateCurveRate,
  pairDecimals,
  realisedVolPct,
  resolvePairSpot,
  slope2s10sBps,
  type CipForwardResult,
} from "../fxMath";
import { useFxHistories } from "../useFxHistories";
import "../fx.css";

const FORWARD_TENORS = [
  { label: "1M", years: 1 / 12 },
  { label: "3M", years: 0.25 },
  { label: "6M", years: 0.5 },
  { label: "1Y", years: 1 },
] as const;

const SPOT_KEYS = ["GBPUSD", "EURUSD", "USDJPY", "EURGBP", "USDCHF", "AUDUSD", "USDCAD", "NZDUSD", "USDSEK", "USDNOK"] as const;

interface TenorSpreadRow {
  tenor: string;
  years: number;
  baseRate: number | null;
  quoteRate: number | null;
  spreadBps: number | null;
}

function DualAxisDiffSpotChart({
  data,
  pairLabel,
  base,
  quote,
  spotDecimals,
}: {
  data: { date: string; diffBps: number; spot: number }[];
  pairLabel: string;
  base: string;
  quote: string;
  spotDecimals: number;
}) {
  const colours = useThemeColours();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) setWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (data.length < 2) {
    return <EmptyState>Need overlapping rate curve and spot history dates to plot differential vs spot.</EmptyState>;
  }

  const height = 220;
  const M = { top: 10, right: 56, bottom: 26, left: 52 };
  const plotW = Math.max(40, width - M.left - M.right);
  const plotH = Math.max(40, height - M.top - M.bottom);

  let dMin = Infinity, dMax = -Infinity, sMin = Infinity, sMax = -Infinity;
  for (const pt of data) {
    if (pt.diffBps < dMin) dMin = pt.diffBps;
    if (pt.diffBps > dMax) dMax = pt.diffBps;
    if (pt.spot < sMin) sMin = pt.spot;
    if (pt.spot > sMax) sMax = pt.spot;
  }
  if (dMin === dMax) { dMin -= 10; dMax += 10; }
  if (sMin === sMax) { sMin *= 0.99; sMax *= 1.01; }
  const dPad = (dMax - dMin) * 0.1;
  const sPad = (sMax - sMin) * 0.1;
  dMin -= dPad; dMax += dPad;
  sMin -= sPad; sMax += sPad;

  const sx = (i: number) => M.left + (i / Math.max(1, data.length - 1)) * plotW;
  const syD = (v: number) => M.top + (1 - (v - dMin) / (dMax - dMin)) * plotH;
  const syS = (v: number) => M.top + (1 - (v - sMin) / (sMax - sMin)) * plotH;

  const diffPath = data.map((p, i) => `${i === 0 ? "M" : "L"}${sx(i).toFixed(1)} ${syD(p.diffBps).toFixed(1)}`).join("");
  const spotPath = data.map((p, i) => `${i === 0 ? "M" : "L"}${sx(i).toFixed(1)} ${syS(p.spot).toFixed(1)}`).join("");

  const tickCount = 4;
  const leftTicks = Array.from({ length: tickCount + 1 }, (_, i) => dMin + (i / tickCount) * (dMax - dMin));
  const rightTicks = Array.from({ length: tickCount + 1 }, (_, i) => sMin + (i / tickCount) * (sMax - sMin));
  const xStep = Math.max(1, Math.floor((data.length - 1) / 4));
  const xIdxs: number[] = [];
  for (let i = 0; i < data.length; i += xStep) xIdxs.push(i);
  if (xIdxs.at(-1) !== data.length - 1) xIdxs.push(data.length - 1);

  return (
    <div ref={wrapRef}>
      <svg
        role="img"
        aria-label={`${base}-${quote} 10Y rate differential versus ${pairLabel} spot`}
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: "100%", display: "block" }}
        height={height}
      >
        {leftTicks.map((v, i) => (
          <g key={`lt-${i}`}>
            <line x1={M.left} x2={M.left + plotW} y1={syD(v)} y2={syD(v)} stroke={colours.border} strokeWidth={1} />
            <text x={M.left - 6} y={syD(v)} textAnchor="end" dominantBaseline="middle" fontSize={11} fill={colours.chart1}>
              {`${Math.round(v)}bp`}
            </text>
          </g>
        ))}
        {rightTicks.map((v, i) => (
          <text key={`rt-${i}`} x={M.left + plotW + 6} y={syS(v)} textAnchor="start" dominantBaseline="middle" fontSize={11} fill={colours.chart2}>
            {v.toFixed(spotDecimals)}
          </text>
        ))}
        {xIdxs.map((idx) => (
          <text key={`xt-${idx}`} x={sx(idx)} y={height - 6} textAnchor="middle" fontSize={11} fill={colours.textMuted}>
            {formatDay(data[idx]!.date).replace(/\s\d{4}$/, "")}
          </text>
        ))}
        <path d={diffPath} fill="none" stroke={colours.chart1} strokeWidth={1.75} />
        <path d={spotPath} fill="none" stroke={colours.chart2} strokeWidth={1.5} strokeDasharray="4 3" />
      </svg>
      <div className="xyc__legend">
        <span>
          <span className="xyc__swatch" style={{ background: colours.chart1 }} />
          {`${base}−${quote} 10Y Spread (bps, left)`}
        </span>
        <span>
          <span className="xyc__swatch" style={{ background: colours.chart2 }} />
          {`${pairLabel} Spot (right)`}
        </span>
      </div>
    </div>
  );
}

export default function Rates({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const [curves, setCurves] = useState<Partial<Record<RateCurrency, SovereignCurveSnapshot>>>({});
  const [fredConfigured, setFredConfigured] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadCurves = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const res = await fetchAllSovereignCurves(force);
      setCurves(res.curves);
      setFredConfigured(res.fredConfigured);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCurves(false);
  }, [loadCurves]);

  const availableCurrencies = useMemo(() => {
    const out: RateCurrency[] = [...G5_CURRENCIES];
    for (const c of OPTIONAL_FRED_CURRENCIES) {
      if (curves[c]) out.push(c);
    }
    return out;
  }, [curves]);

  const baseOpt = (options["base"] ?? "GBP").toUpperCase() as RateCurrency;
  const quoteOpt = (options["quote"] ?? "USD").toUpperCase() as RateCurrency;
  const base: RateCurrency = availableCurrencies.includes(baseOpt) ? baseOpt : "GBP";
  const quote: RateCurrency = availableCurrencies.includes(quoteOpt) ? quoteOpt : base === "USD" ? "EUR" : "USD";

  const hist = useFxHistories(SPOT_KEYS);
  const spots = useMemo(() => {
    const out: Record<string, number> = {};
    for (const k of SPOT_KEYS) {
      const bars = hist.barsByKey[k];
      if (bars && bars.length > 0) out[k] = bars[bars.length - 1]!.close;
    }
    return out;
  }, [hist.barsByKey]);

  const baseCurve = curves[base];
  const quoteCurve = curves[quote];
  const pair = `${base}${quote}`;
  const spot = resolvePairSpot(base, quote, spots);
  const spotDec = pairDecimals(pair);

  const pairBars = useMemo(() => {
    const direct = hist.barsByKey[`${base}${quote}`];
    if (direct && direct.length > 0) return direct;
    const inv = hist.barsByKey[`${quote}${base}`];
    if (inv && inv.length > 0) {
      return inv.map((b) => ({
        ...b,
        open: b.open > 0 ? 1 / b.open : 0,
        high: b.low > 0 ? 1 / b.low : 0,
        low: b.high > 0 ? 1 / b.high : 0,
        close: b.close > 0 ? 1 / b.close : 0,
      }));
    }
    // Cross via USD when both legs exist.
    const bUsd = hist.barsByKey[`${base}USD`] ?? hist.barsByKey[`USD${base}`];
    const qUsd = hist.barsByKey[`${quote}USD`] ?? hist.barsByKey[`USD${quote}`];
    if (!bUsd || !qUsd) return [];
    const bDirect = Boolean(hist.barsByKey[`${base}USD`]);
    const qDirect = Boolean(hist.barsByKey[`${quote}USD`]);
    const qMap = new Map(qUsd.map((b) => [b.date, qDirect ? b.close : 1 / b.close]));
    return bUsd
      .filter((b) => qMap.has(b.date) && b.close > 0)
      .map((b) => {
        const bu = bDirect ? b.close : 1 / b.close;
        const qu = qMap.get(b.date)!;
        const c = qu > 0 ? bu / qu : 0;
        return { date: b.date, open: c, high: c, low: c, close: c, volume: null };
      })
      .filter((b) => b.close > 0);
  }, [base, quote, hist.barsByKey]);

  const vol60 = useMemo(() => realisedVolPct(pairBars.map((b) => b.close), 60), [pairBars]);

  const curveSeries: XySeries[] = useMemo(() => {
    const out: XySeries[] = [];
    if (baseCurve) {
      const pts = CURVE_TENORS.filter((t) => typeof baseCurve.rates[t.label] === "number").map((t) => ({
        x: t.years,
        y: baseCurve.rates[t.label]!,
        label: t.label,
      }));
      if (pts.length > 0) {
        out.push({
          label: `${base}${baseCurve.asOf ? ` (${formatDay(baseCurve.asOf)})` : ""}`,
          tone: "primary",
          dots: true,
          points: pts,
        });
      }
    }
    if (quoteCurve) {
      const pts = CURVE_TENORS.filter((t) => typeof quoteCurve.rates[t.label] === "number").map((t) => ({
        x: t.years,
        y: quoteCurve.rates[t.label]!,
        label: t.label,
      }));
      if (pts.length > 0) {
        out.push({
          label: `${quote}${quoteCurve.asOf ? ` (${formatDay(quoteCurve.asOf)})` : ""}`,
          tone: "secondary",
          dashed: true,
          dots: true,
          points: pts,
        });
      }
    }
    return out;
  }, [base, quote, baseCurve, quoteCurve]);

  const spreadRows: TenorSpreadRow[] = useMemo(() => {
    return CURVE_TENORS.filter(
      (t) => baseCurve?.rates[t.label] !== undefined || quoteCurve?.rates[t.label] !== undefined,
    ).map((t) => {
      const b = baseCurve?.rates[t.label] ?? null;
      const q = quoteCurve?.rates[t.label] ?? null;
      const spreadBps = b !== null && q !== null ? Math.round((b - q) * 100) : null;
      return { tenor: t.label, years: t.years, baseRate: b, quoteRate: q, spreadBps };
    });
  }, [baseCurve, quoteCurve]);

  const forwardRows: CipForwardResult[] = useMemo(() => {
    if (spot === null || base === quote) return [];
    const out: CipForwardResult[] = [];
    for (const ft of FORWARD_TENORS) {
      const rb = interpolateCurveRate(baseCurve, ft.years);
      const rq = interpolateCurveRate(quoteCurve, ft.years);
      if (rb === null || rq === null) continue;
      out.push(
        computeCipForward({
          pair,
          spot,
          rateBasePct: rb,
          rateQuotePct: rq,
          tenorYears: ft.years,
          tenorLabel: ft.label,
          realisedVolPct: vol60,
        }),
      );
    }
    return out;
  }, [spot, base, quote, baseCurve, quoteCurve, pair, vol60]);

  const diffVsSpot = useMemo(() => {
    const spreadHist = curveSpreadHistory(baseCurve, quoteCurve, "10Y");
    if (spreadHist.length < 2 || pairBars.length < 2) return [];
    const spotMap = new Map(pairBars.map((b) => [b.date, b.close]));
    const out: { date: string; diffBps: number; spot: number }[] = [];
    let lastSpot: number | null = null;
    for (const pt of spreadHist) {
      if (spotMap.has(pt.date)) lastSpot = spotMap.get(pt.date)!;
      if (lastSpot !== null) out.push({ date: pt.date, diffBps: pt.diffBps, spot: lastSpot });
    }
    return out.slice(-180);
  }, [baseCurve, quoteCurve, pairBars]);

  const base2s10s = slope2s10sBps(baseCurve);
  const quote2s10s = slope2s10sBps(quoteCurve);
  const policyDiffBps =
    baseCurve?.policyRate != null && quoteCurve?.policyRate != null
      ? Math.round((baseCurve.policyRate - quoteCurve.policyRate) * 100)
      : null;

  const okG5 = G5_CURRENCIES.filter((c) => curves[c] && !curves[c]!.error).length;
  const anyError = G5_CURRENCIES.some((c) => Boolean(curves[c]?.error));

  useWindowStatus({
    source: `G5 Sovereign Curves (${okG5}/5 live${fredConfigured ? " + FRED" : ""})`,
    rows: spreadRows.length,
    updatedAt: baseCurve?.fetchedAt ?? quoteCurve?.fetchedAt ?? null,
    stale: anyError,
  });

  const spreadCols: Column<TenorSpreadRow>[] = [
    { key: "tenor", header: "Tenor", render: (r) => <strong>{r.tenor}</strong> },
    {
      key: "base",
      header: `${base} Yield`,
      numeric: true,
      render: (r) => (r.baseRate !== null ? `${r.baseRate.toFixed(2)}%` : <span className="rs-muted">—</span>),
    },
    {
      key: "quote",
      header: `${quote} Yield`,
      numeric: true,
      render: (r) => (r.quoteRate !== null ? `${r.quoteRate.toFixed(2)}%` : <span className="rs-muted">—</span>),
    },
    {
      key: "diff",
      header: `${base}−${quote} (bps)`,
      numeric: true,
      render: (r) =>
        r.spreadBps === null ? (
          <span className="rs-muted">—</span>
        ) : (
          <span className={r.spreadBps >= 0 ? "rs-up" : "rs-down"}>
            {`${r.spreadBps >= 0 ? "+" : ""}${r.spreadBps} bps`}
          </span>
        ),
    },
  ];

  const fwdCols: Column<CipForwardResult>[] = [
    { key: "t", header: "Tenor", render: (r) => <strong>{r.tenorLabel}</strong> },
    { key: "spot", header: "Spot", numeric: true, render: (r) => r.spot.toFixed(spotDec) },
    { key: "fwd", header: "CIP Forward", numeric: true, render: (r) => r.forward.toFixed(spotDec) },
    {
      key: "pts",
      header: "Pts (pips)",
      numeric: true,
      render: (r) => (
        <span className={r.forwardPointsPips >= 0 ? "rs-up" : "rs-down"}>
          {`${r.forwardPointsPips >= 0 ? "+" : ""}${r.forwardPointsPips.toFixed(1)}`}
        </span>
      ),
    },
    { key: "rb", header: `${base} %`, numeric: true, render: (r) => `${r.rateBasePct.toFixed(2)}%` },
    { key: "rq", header: `${quote} %`, numeric: true, render: (r) => `${r.rateQuotePct.toFixed(2)}%` },
    {
      key: "carry",
      header: "Carry (ann %)",
      numeric: true,
      render: (r) => (
        <span className={r.carryAnnPct >= 0 ? "rs-up" : "rs-down"}>
          {`${r.carryAnnPct >= 0 ? "+" : ""}${r.carryAnnPct.toFixed(2)}%`}
        </span>
      ),
    },
    {
      key: "cv",
      header: "Carry / Vol",
      numeric: true,
      render: (r) => (r.carryToVol !== null ? r.carryToVol.toFixed(2) : <span className="rs-muted">—</span>),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Sovereign Rates &amp; FX Carry — {base}/{quote}</h2>
          <span className="rs-head__sub">Live keyless G5 curves (Treasury, ECB, BoE, MOF-JP, BoC) · 2h cache</span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => void loadCurves(true)} disabled={loading}>Refresh Curves</Button>
          <Button onClick={() => setSubpage("")}>Spot</Button>
          <Button onClick={() => setSubpage("HIST")}>History</Button>
          <Button onClick={() => setSubpage("EXP")}>Exposure</Button>
        </div>
      </div>

      <div className="rs-controls">
        <Select
          label="Base CCY"
          value={base}
          onChange={(v) => setOptions({ base: v })}
          options={availableCurrencies.map((c) => ({ value: c, label: c }))}
        />
        <Select
          label="Quote CCY"
          value={quote}
          onChange={(v) => setOptions({ quote: v })}
          options={availableCurrencies.map((c) => ({ value: c, label: c }))}
        />
        <Button onClick={() => setOptions({ base: quote, quote: base })}>Swap</Button>
      </div>

      {loading && Object.keys(curves).length === 0 ? (
        <LoadingRows rows={8} />
      ) : (
        <>
          <div className="rs-strip">
            {G5_CURRENCIES.map((ccy) => {
              const snap = curves[ccy];
              return (
                <div key={ccy} className="rs-cell">
                  <span className="rs-cell__label">
                    {ccy} Policy
                    {snap?.error ? <span className="fx-badge fx-badge--err">err</span> : snap?.partial ? <span className="fx-badge fx-badge--stale">partial</span> : null}
                  </span>
                  <span className="rs-cell__value">
                    {snap?.policyRate != null ? `${snap.policyRate.toFixed(2)}%` : "n/a"}
                  </span>
                  <span className="rs-head__sub">{snap?.asOf ? formatDay(snap.asOf) : snap?.error ? "unavailable" : "—"}</span>
                </div>
              );
            })}
            <div className="rs-cell">
              <span className="rs-cell__label">{base}−{quote} Policy</span>
              <span className={`rs-cell__value ${policyDiffBps !== null && policyDiffBps < 0 ? "rs-down" : "rs-up"}`}>
                {policyDiffBps !== null ? `${policyDiffBps >= 0 ? "+" : ""}${policyDiffBps} bps` : "—"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">2s10s ({base} / {quote})</span>
              <span className="rs-cell__value">
                {base2s10s !== null ? `${base2s10s >= 0 ? "+" : ""}${base2s10s}` : "—"} /{" "}
                {quote2s10s !== null ? `${quote2s10s >= 0 ? "+" : ""}${quote2s10s}` : "—"} bps
              </span>
            </div>
          </div>

          <div className="fx-chart-box">
            <div className="fx-chart-head">
              <h3 className="fx-chart-title">Sovereign Yield Curve Overlay ({base} vs {quote})</h3>
              <span className="fx-chart-source">
                {`${baseCurve?.source ?? base} · ${quoteCurve?.source ?? quote}`}
              </span>
            </div>
            <XyChart
              series={curveSeries}
              xTicks={[
                { x: 0.25, label: "3M" },
                { x: 2, label: "2Y" },
                { x: 5, label: "5Y" },
                { x: 10, label: "10Y" },
                { x: 20, label: "20Y" },
                { x: 30, label: "30Y" },
              ]}
              yFormat={(y) => `${y.toFixed(2)}%`}
              height={240}
              ariaLabel={`${base} vs ${quote} sovereign yield curve overlay`}
            />
          </div>

          <div className="rs-grid2">
            <div>
              <h3 className="rs-card__title">Tenor Spread Table ({base} vs {quote})</h3>
              {spreadRows.length === 0 ? (
                <EmptyState>No overlapping tenor data returned for {base} and {quote}.</EmptyState>
              ) : (
                <DataTable
                  label={`${base} vs ${quote} yield curve spreads`}
                  columns={spreadCols}
                  rows={spreadRows}
                  rowKey={(r) => r.tenor}
                  totals={[
                    {
                      key: "slope",
                      cells: {
                        tenor: "2s10s Slope",
                        base: base2s10s !== null ? `${base2s10s >= 0 ? "+" : ""}${base2s10s} bps` : "—",
                        quote: quote2s10s !== null ? `${quote2s10s >= 0 ? "+" : ""}${quote2s10s} bps` : "—",
                        diff:
                          base2s10s !== null && quote2s10s !== null
                            ? `${base2s10s - quote2s10s >= 0 ? "+" : ""}${base2s10s - quote2s10s} bps`
                            : "—",
                      },
                      accent: ["diff"],
                    },
                  ]}
                />
              )}
            </div>

            <div>
              <h3 className="rs-card__title">
                CIP-Implied Forwards &amp; Carry ({base}/{quote})
                {vol60 !== null ? <span className="rs-head__sub"> · 60D Vol {vol60.toFixed(2)}%</span> : null}
              </h3>
              {forwardRows.length === 0 ? (
                <EmptyState>
                  {base === quote
                    ? "Select two different currencies to compute CIP-implied forwards."
                    : "Waiting for live spot or yield curves to compute CIP-implied forwards."}
                </EmptyState>
              ) : (
                <DataTable
                  label={`${base}/${quote} CIP-implied forwards and carry`}
                  columns={fwdCols}
                  rows={forwardRows}
                  rowKey={(r) => r.tenorLabel}
                />
              )}
              <p className="rs-note">
                CIP formula: F = S × (1 + r_quote × T) / (1 + r_base × T). Pips use 100× for JPY crosses and 10,000× otherwise.
              </p>
            </div>
          </div>

          <div className="fx-chart-box">
            <div className="fx-chart-head">
              <h3 className="fx-chart-title">10Y Rate Differential vs Spot History ({base}/{quote})</h3>
              <span className="fx-chart-source">Trailing overlapping sovereign curve &amp; spot observations</span>
            </div>
            <DualAxisDiffSpotChart
              data={diffVsSpot}
              pairLabel={`${base}/${quote}`}
              base={base}
              quote={quote}
              spotDecimals={spotDec}
            />
          </div>

          {!fredConfigured && (
            <p className="rs-note">
              Optional: configure a FRED API key in Settings to unlock CHF, AUD, NZD, SEK, and NOK rate curves.
            </p>
          )}
        </>
      )}
    </div>
  );
}
