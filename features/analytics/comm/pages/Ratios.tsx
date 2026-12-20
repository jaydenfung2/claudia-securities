import { useEffect, useMemo, useState } from "react";
import type { Bar } from "@shared/api";
import { formatDay } from "@shared/format";
import {
  Button,
  EmptyState,
  LoadingRows,
  XyChart,
  useSetSubpage,
  useWindowStatus,
} from "@shared/ui";
import {
  COMM_RATIOS,
  alignRatioSeries,
  computeSeriesStats,
  fetchCommoditySeries,
  fetchFredBreakeven,
  rangeToDays,
  type BreakevenSnapshot,
  type CommRatioDef,
} from "../commData";
import "../comm.css";

const NEEDED_SYMBOLS = ["HG=F", "GC=F", "SI=F", "CL=F"] as const;
const RATIO_RANGES = ["3M", "6M", "1Y", "2Y"] as const;
type RatioRange = (typeof RATIO_RANGES)[number];

function RatioCard({
  def,
  barsBySymbol,
  maxDays,
}: {
  def: CommRatioDef;
  barsBySymbol: Record<string, Bar[]>;
  maxDays: number;
}) {
  const points = useMemo(
    () =>
      alignRatioSeries(
        barsBySymbol[def.numerator] ?? [],
        barsBySymbol[def.denominator] ?? [],
        def.scale ?? 1,
      ).slice(-maxDays),
    [barsBySymbol, def, maxDays],
  );
  const stats = useMemo(() => computeSeriesStats(points), [points]);
  const chartPts = useMemo(() => points.map((p, i) => ({ x: i, y: p.value, label: formatDay(p.date) })), [points]);
  const xTicks = useMemo(() => {
    if (points.length < 2) return [];
    const step = Math.max(1, Math.floor((points.length - 1) / 5));
    const ticks: { x: number; label: string }[] = [];
    for (let i = 0; i < points.length; i += step) {
      ticks.push({ x: i, label: points[i]!.date.slice(2, 7) });
    }
    return ticks;
  }, [points]);

  return (
    <div className="rs-card">
      <div className="rs-head" style={{ marginBottom: 4 }}>
        <div>
          <h3 className="rs-card__title" style={{ margin: 0 }}>{def.title}</h3>
          <span className="rs-head__sub">{def.subtitle} ({def.numerator} / {def.denominator})</span>
        </div>
      </div>
      <div className="cm-chart-meta">
        <span>
          Last: <strong>{stats.last !== null ? stats.last.toFixed(def.decimals) : "—"}</strong>
        </span>
        <span>
          1M Δ:{" "}
          {stats.change1mPct !== null ? (
            <strong className={stats.change1mPct >= 0 ? "rs-up" : "rs-down"}>
              {`${stats.change1mPct >= 0 ? "+" : ""}${stats.change1mPct.toFixed(2)}%`}
            </strong>
          ) : (
            "—"
          )}
        </span>
        <span>
          Mean: <strong>{stats.mean !== null ? stats.mean.toFixed(def.decimals) : "—"}</strong>
        </span>
        <span>
          Std: <strong>{stats.std !== null ? stats.std.toFixed(def.decimals) : "—"}</strong>
        </span>
        <span>
          Z-Score: <strong>{stats.zScore !== null ? `${stats.zScore >= 0 ? "+" : ""}${stats.zScore.toFixed(2)}` : "—"}</strong>
        </span>
        <span>
          Percentile: <strong>{stats.percentile !== null ? `${stats.percentile.toFixed(0)}th` : "—"}</strong>
        </span>
        <span>
          Range:{" "}
          <strong>
            {stats.min !== null && stats.max !== null
              ? `${stats.min.toFixed(def.decimals)} – ${stats.max.toFixed(def.decimals)}`
              : "—"}
          </strong>
        </span>
      </div>
      {chartPts.length < 2 ? (
        <EmptyState>Waiting for overlapping commodity bars.</EmptyState>
      ) : (
        <XyChart
          series={[{ label: def.id, points: chartPts, tone: def.tone }]}
          xTicks={xTicks}
          yFormat={(v) => v.toFixed(def.decimals)}
          xFormat={(i) => chartPts[Math.round(i)]?.label ?? ""}
          height={210}
          ariaLabel={`${def.title} ratio history`}
        />
      )}
    </div>
  );
}

export default function Ratios() {
  const setSubpage = useSetSubpage();
  const [barsBySymbol, setBarsBySymbol] = useState<Record<string, Bar[]>>({});
  const [breakeven, setBreakeven] = useState<BreakevenSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [range, setRange] = useState<RatioRange>("2Y");
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const maxDays = rangeToDays(range);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([
      Promise.allSettled(
        NEEDED_SYMBOLS.map(async (sym) => ({ sym, parsed: await fetchCommoditySeries(sym, "2y") })),
      ),
      fetchFredBreakeven(),
    ]).then(([res, t10]) => {
      if (!alive) return;
      const map: Record<string, Bar[]> = {};
      for (const r of res) {
        if (r.status === "fulfilled" && r.value.parsed) map[r.value.sym] = r.value.parsed.bars;
      }
      setBarsBySymbol(map);
      setBreakeven(t10);
      setUpdatedAt(new Date().toISOString());
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  const loadedCount = Object.keys(barsBySymbol).length;

  useWindowStatus({
    source: `Commodity Macro Ratios (${loadedCount}/${NEEDED_SYMBOLS.length})`,
    rows: COMM_RATIOS.length,
    updatedAt,
  });

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Commodity Macro Ratios</h2>
          <span className="rs-head__sub">Copper/Gold, Gold/Silver, and Oil/Gold cross-ratios with z-score &amp; percentile stats ({range} trailing)</span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setReloadTick((n) => n + 1)}>Refresh</Button>
          <Button onClick={() => setSubpage("")}>Board</Button>
          <Button onClick={() => setSubpage("BETA")}>Beta</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Range">
          <span className="rs-group__label">Range</span>
          {RATIO_RANGES.map((r) => (
            <Button key={r} className={range === r ? "rs-on" : ""} onClick={() => setRange(r)}>
              {r}
            </Button>
          ))}
        </div>
      </div>

      {breakeven && (
        <div className="rs-strip">
          <div className="rs-cell">
            <span className="rs-cell__label">
              US 10Y Breakeven Inflation (FRED T10YIE) {breakeven.date ? `— ${formatDay(breakeven.date)}` : ""}
            </span>
            <span className="rs-cell__value">
              {breakeven.valuePct.toFixed(2)}%
              {breakeven.prevPct !== null ? (
                <span
                  className={breakeven.valuePct >= breakeven.prevPct ? "rs-down" : "rs-up"}
                  style={{ marginLeft: 6, fontSize: 11 }}
                >
                  {`${(breakeven.valuePct - breakeven.prevPct) * 100 >= 0 ? "+" : ""}${((breakeven.valuePct - breakeven.prevPct) * 100).toFixed(0)} bps`}
                </span>
              ) : null}
            </span>
          </div>
        </div>
      )}

      {loading && loadedCount === 0 ? (
        <LoadingRows rows={6} />
      ) : (
        COMM_RATIOS.map((def) => (
          <RatioCard key={def.id} def={def} barsBySymbol={barsBySymbol} maxDays={maxDays} />
        ))
      )}
    </div>
  );
}
