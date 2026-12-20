import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { sliceRange, type RangeKey } from "@shared/market/bars";
import { formatDay, todayUk } from "@shared/format";
import { useThemeColours } from "@shared/theme";
import {
  Button,
  EmptyState,
  LoadingRows,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type XySeries,
  type XyTone,
} from "@shared/ui";
import {
  alignedReturnCorrelations,
  computePairStats,
  FX_SPOT_UNIVERSE,
  pairDecimals,
  rollingVolSeries,
} from "../fxMath";
import { useFxHistories } from "../useFxHistories";
import "../fx.css";

const RANGES: readonly RangeKey[] = ["1M", "3M", "6M", "YTD", "1Y"];
const COMPARE_CANDIDATES = ["GBPUSD", "EURUSD", "USDJPY", "EURGBP", "USDCHF", "AUDUSD", "USDCAD", "DX-Y.NYB"] as const;
const MACRO_BENCHMARKS = [
  { key: "DX-Y.NYB", label: "DXY" },
  { key: "GC=F", label: "Gold" },
  { key: "CL=F", label: "Crude" },
  { key: "^TNX", label: "US10Y" },
] as const;

const SERIES_TONES: readonly XyTone[] = ["primary", "secondary", "muted", "up"];

export default function History({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const colours = useThemeColours();

  const rawPair = (options["pair"] ?? "GBPUSD").trim().toUpperCase();
  const pair = /^[A-Z]{6}$/.test(rawPair) || rawPair === "DX-Y.NYB" ? rawPair : "GBPUSD";
  const rangeOpt = (options["range"] ?? "1Y").trim().toUpperCase() as RangeKey;
  const range: RangeKey = RANGES.includes(rangeOpt) ? rangeOpt : "1Y";

  const [overlays, setOverlays] = useState<string[]>([]);
  const [chartMode, setChartMode] = useState<"actual" | "rebased">("actual");
  const displayPair = pair === "DX-Y.NYB" ? "DXY" : pair;
  const effectiveMode: "actual" | "rebased" = overlays.length === 0 ? "actual" : chartMode;

  const toggleOverlay = (sym: string) => {
    if (sym === pair) return;
    setOverlays((prev) => (prev.includes(sym) ? prev.filter((x) => x !== sym) : prev.length < 3 ? [...prev, sym] : prev));
  };

  const neededSymbols = useMemo(
    () => [...new Set([pair, ...overlays, ...MACRO_BENCHMARKS.map((m) => m.key)])],
    [pair, overlays],
  );

  const hist = useFxHistories(neededSymbols);
  const primaryBars = hist.barsByKey[pair] ?? [];
  const primarySeries = hist.series[pair];
  const stats = useMemo(() => computePairStats(primaryBars), [primaryBars]);
  const dec = pairDecimals(pair);
  const today = todayUk();

  const priceChart = useMemo(() => {
    const primarySlice = sliceRange(hist.barsByKey[pair] ?? [], range, today);
    if (primarySlice.length < 2) return null;

    const dateIndex = new Map<string, number>();
    primarySlice.forEach((b, i) => dateIndex.set(b.date, i));

    const series: XySeries[] = [];
    if (effectiveMode === "actual") {
      series.push({
        label: displayPair,
        tone: "primary",
        points: primarySlice.map((b, i) => ({
          x: i,
          y: b.close,
          label: `${displayPair} ${formatDay(b.date)}`,
        })),
      });
    } else {
      const active = [pair, ...overlays].filter((s) => (hist.barsByKey[s]?.length ?? 0) > 1);
      let idx = 0;
      for (const sym of active) {
        const bars = sym === pair ? primarySlice : sliceRange(hist.barsByKey[sym] ?? [], range, today);
        if (bars.length < 2) continue;
        const baseClose = bars[0]!.close;
        if (!(baseClose > 0)) continue;
        const symLabel = sym === "DX-Y.NYB" ? "DXY" : sym;
        const points = bars
          .filter((b) => dateIndex.has(b.date))
          .map((b) => ({
            x: dateIndex.get(b.date)!,
            y: (b.close / baseClose) * 100,
            label: `${symLabel} ${formatDay(b.date)}`,
          }));
        if (points.length >= 2) {
          series.push({
            label: symLabel,
            tone: SERIES_TONES[idx % SERIES_TONES.length]!,
            points,
            dashed: idx > 0,
          });
          idx++;
        }
      }
    }

    if (series.length === 0) return null;

    const n = primarySlice.length;
    const step = Math.max(1, Math.floor((n - 1) / 5));
    const xTicks: { x: number; label: string }[] = [];
    for (let i = 0; i < n; i += step) {
      xTicks.push({ x: i, label: formatDay(primarySlice[i]!.date).replace(/\s\d{4}$/, "") });
    }
    if (xTicks.at(-1)?.x !== n - 1) {
      xTicks.push({ x: n - 1, label: formatDay(primarySlice[n - 1]!.date).replace(/\s\d{4}$/, "") });
    }

    return { series, xTicks, lastDate: primarySlice[n - 1]!.date, count: n };
  }, [pair, displayPair, overlays, effectiveMode, hist.barsByKey, range, today]);

  const volChart = useMemo(() => {
    if (primaryBars.length < 25) return null;
    const v20 = rollingVolSeries(primaryBars, 20);
    const v60 = rollingVolSeries(primaryBars, 60);
    const cutoff = sliceRange(primaryBars, range, today)[0]?.date ?? "";
    const v20f = v20.filter((p) => p.date >= cutoff);
    const v60f = v60.filter((p) => p.date >= cutoff);
    if (v20f.length < 2) return null;

    const dateIdx = new Map<string, number>();
    v20f.forEach((p, i) => dateIdx.set(p.date, i));

    const series: XySeries[] = [
      {
        label: "20D Realised Vol %",
        tone: "primary",
        points: v20f.map((p, i) => ({ x: i, y: p.volPct, label: formatDay(p.date) })),
      },
    ];
    const v60pts = v60f
      .filter((p) => dateIdx.has(p.date))
      .map((p) => ({ x: dateIdx.get(p.date)!, y: p.volPct, label: formatDay(p.date) }));
    if (v60pts.length >= 2) {
      series.push({ label: "60D Realised Vol %", tone: "secondary", dashed: true, points: v60pts });
    }

    const n = v20f.length;
    const step = Math.max(1, Math.floor((n - 1) / 5));
    const xTicks: { x: number; label: string }[] = [];
    for (let i = 0; i < n; i += step) {
      xTicks.push({ x: i, label: formatDay(v20f[i]!.date).replace(/\s\d{4}$/, "") });
    }
    return { series, xTicks };
  }, [primaryBars, range, today]);

  const corr = useMemo(() => {
    const keys = [pair, ...MACRO_BENCHMARKS.map((m) => m.key)];
    const uniqueKeys = [...new Set(keys)];
    const res = alignedReturnCorrelations(hist.barsByKey, uniqueKeys, 126);
    const labels = uniqueKeys.map((k) => MACRO_BENCHMARKS.find((m) => m.key === k)?.label ?? (k === "DX-Y.NYB" ? "DXY" : k));
    return { keys: uniqueKeys, labels, ...res };
  }, [pair, hist.barsByKey]);

  useWindowStatus({
    source: `FX History (${pair}, ${range})`,
    rows: primaryBars.length,
    updatedAt: primarySeries?.fetchedAt ?? hist.oldestFetchedAt,
    stale: primarySeries?.stale ?? false,
  });

  const fmtPct = (v: number | null) =>
    v === null ? "—" : <span className={v >= 0 ? "rs-up" : "rs-down"}>{`${v >= 0 ? "+" : ""}${v.toFixed(2)}%`}</span>;

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">FX History &amp; Analytics — {displayPair}</h2>
          <span className="rs-head__sub">Actual spot price history, optional rebased multi-pair overlay, rolling realised volatility &amp; macro correlations</span>
        </div>
        <div className="rs-actions">
          <Button onClick={hist.reload} disabled={hist.loading}>Refresh</Button>
          <Button onClick={() => setSubpage("")}>Spot</Button>
          <Button onClick={() => setSubpage("RATES")}>Rates &amp; Carry</Button>
          <Button onClick={() => setSubpage("EXP")}>Exposure</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Primary pair">
          <span className="rs-group__label">Pair</span>
          {FX_SPOT_UNIVERSE.slice(0, 8).map((p) => (
            <Button key={p.pair} className={pair === p.pair ? "rs-on" : ""} onClick={() => setOptions({ pair: p.pair })}>
              {p.pair}
            </Button>
          ))}
          <Button className={pair === "DX-Y.NYB" ? "rs-on" : ""} onClick={() => setOptions({ pair: "DX-Y.NYB" })}>
            DXY
          </Button>
        </div>
        <div className="rs-group" role="group" aria-label="Time range">
          <span className="rs-group__label">Range</span>
          {RANGES.map((r) => (
            <Button key={r} className={range === r ? "rs-on" : ""} onClick={() => setOptions({ range: r })}>
              {r}
            </Button>
          ))}
        </div>
      </div>

      <div className="rs-controls">
        <div className="fx-pair-pills" role="group" aria-label="Overlay comparison pairs">
          <span className="rs-group__label">Overlay (max 3)</span>
          {COMPARE_CANDIDATES.filter((c) => c !== pair).map((c) => (
            <Button key={c} className={overlays.includes(c) ? "rs-on" : ""} onClick={() => toggleOverlay(c)}>
              {c === "DX-Y.NYB" ? "DXY" : c}
            </Button>
          ))}
        </div>
      </div>

      {hist.loading && primaryBars.length === 0 ? (
        <LoadingRows rows={8} />
      ) : !stats ? (
        <EmptyState>No historical data returned for {pair}. Try another pair or check Settings.</EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Last</span>
              <span className="rs-cell__value">{stats.last.toFixed(dec)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">1D / 1M</span>
              <span className="rs-cell__value">{fmtPct(stats.ret1d)} / {fmtPct(stats.ret1m)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">YTD / 1Y</span>
              <span className="rs-cell__value">{fmtPct(stats.retYtd)} / {fmtPct(stats.ret1y)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">SMA 20 / 50 / 200</span>
              <span className="rs-cell__value">
                {stats.sma20 !== null ? stats.sma20.toFixed(dec) : "—"} / {stats.sma50 !== null ? stats.sma50.toFixed(dec) : "—"} / {stats.sma200 !== null ? stats.sma200.toFixed(dec) : "—"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">RSI (14)</span>
              <span
                className="rs-cell__value"
                style={{
                  color:
                    stats.rsi14 !== null && stats.rsi14 >= 70
                      ? colours.down
                      : stats.rsi14 !== null && stats.rsi14 <= 30
                        ? colours.up
                        : colours.text,
                }}
              >
                {stats.rsi14 !== null ? stats.rsi14.toFixed(1) : "—"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Z-Score (60D / 252D)</span>
              <span className="rs-cell__value">
                {stats.z60 !== null ? `${stats.z60 >= 0 ? "+" : ""}${stats.z60.toFixed(2)}` : "—"} /{" "}
                {stats.z252 !== null ? `${stats.z252 >= 0 ? "+" : ""}${stats.z252.toFixed(2)}` : "—"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Vol (20 / 60 / 252D)</span>
              <span className="rs-cell__value">
                {stats.vol20 !== null ? `${stats.vol20.toFixed(1)}%` : "—"} /{" "}
                {stats.vol60 !== null ? `${stats.vol60.toFixed(1)}%` : "—"} /{" "}
                {stats.vol252 !== null ? `${stats.vol252.toFixed(1)}%` : "—"}
              </span>
            </div>
          </div>

          {priceChart && (
            <div className="fx-chart-box">
              <div className="fx-chart-head">
                <h3 className="fx-chart-title">
                  {effectiveMode === "actual"
                    ? `${displayPair} Spot Price (${range})`
                    : `Rebased Price Performance (Start = 100, ${range})`}
                </h3>
                <div className="fx-pair-pills">
                  {overlays.length > 0 && (
                    <div className="rs-group" role="group" aria-label="Chart scale mode">
                      <Button
                        className={effectiveMode === "actual" ? "rs-on" : ""}
                        aria-pressed={effectiveMode === "actual"}
                        onClick={() => setChartMode("actual")}
                      >
                        Actual
                      </Button>
                      <Button
                        className={effectiveMode === "rebased" ? "rs-on" : ""}
                        aria-pressed={effectiveMode === "rebased"}
                        onClick={() => setChartMode("rebased")}
                      >
                        Rebased (100)
                      </Button>
                    </div>
                  )}
                  <span className="fx-chart-source">Source: FX daily closes via Twelve Data / Yahoo · Last {formatDay(priceChart.lastDate)}</span>
                </div>
              </div>
              <XyChart
                series={priceChart.series}
                xTicks={priceChart.xTicks}
                yFormat={(y) => (effectiveMode === "actual" ? y.toFixed(dec) : y.toFixed(1))}
                height={240}
                ariaLabel={
                  effectiveMode === "actual"
                    ? `${displayPair} spot price chart`
                    : `${displayPair} rebased overlay chart`
                }
              />
            </div>
          )}

          <div className="rs-grid2">
            <div className="fx-chart-box">
              <div className="fx-chart-head">
                <h3 className="fx-chart-title">Rolling Annualised Realised Volatility (%)</h3>
                <span className="fx-chart-source">Log returns × √252</span>
              </div>
              {volChart ? (
                <XyChart
                  series={volChart.series}
                  xTicks={volChart.xTicks}
                  yFormat={(y) => `${y.toFixed(1)}%`}
                  height={210}
                  ariaLabel={`${pair} rolling realised volatility`}
                />
              ) : (
                <EmptyState>Need at least 25 daily bars to compute rolling volatility.</EmptyState>
              )}
            </div>

            <div className="fx-chart-box">
              <div className="fx-chart-head">
                <h3 className="fx-chart-title">Cross-Asset Return Correlation (126D)</h3>
                <span className="fx-chart-source">
                  {corr.sampleCount > 0 ? `${corr.sampleCount} aligned days vs DXY / Gold / Crude / US10Y` : "Loading benchmarks…"}
                </span>
              </div>
              <div className="fx-matrix-wrap">
                <table className="rs-matrix" aria-label="Cross-asset Pearson correlation matrix">
                  <thead>
                    <tr>
                      <th>Asset</th>
                      {corr.labels.map((lbl) => (
                        <th key={lbl}>{lbl}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {corr.keys.map((rk, i) => (
                      <tr key={rk}>
                        <td>{corr.labels[i]}</td>
                        {corr.keys.map((ck, j) => {
                          const val = corr.matrix[i]?.[j] ?? Number.NaN;
                          if (i === j) return <td key={ck} className="rs-diag">1.00</td>;
                          if (!Number.isFinite(val)) return <td key={ck} className="rs-muted">—</td>;
                          const cls = val >= 0.5 ? "rs-hi" : val <= -0.5 ? "rs-lo" : undefined;
                          return (
                            <td key={ck} className={cls}>
                              {val >= 0 ? `+${val.toFixed(2)}` : val.toFixed(2)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
