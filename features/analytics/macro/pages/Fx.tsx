import { useMemo } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { sliceRange, useHistory } from "@shared/market";
import { todayUk } from "@shared/format";
import { Button, EmptyState, LoadingRows, PriceChart, useOpenCommand, useSetOptions, useSetSubpage, useWindowStatus } from "@shared/ui";

const PAIRS = ["GBPUSD", "EURUSD", "USDJPY", "EURGBP", "USDCHF", "AUDUSD", "USDCAD"] as const;
const FX_RANGES = ["1W", "1M", "3M", "6M", "YTD", "1Y", "2Y", "ALL"] as const;
type FxRange = (typeof FX_RANGES)[number];

export default function Fx({ options }: FeaturePageProps) {
  const pair = PAIRS.find((p) => p === (options["pair"] ?? "").toUpperCase()) ?? "GBPUSD";
  const range: FxRange = FX_RANGES.find((r) => r === (options["range"] ?? "").toUpperCase()) ?? "1Y";
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const openCommand = useOpenCommand();

  const hist = useHistory(`FX:${pair}`);
  const bars = hist.data?.bars ?? [];
  const today = todayUk();

  const shownBars = useMemo(() => {
    if (bars.length === 0) return [];
    if (range === "ALL") return bars;
    if (range === "2Y") {
      const anchor = bars[bars.length - 1]!.date;
      const ms = Date.parse(`${anchor}T00:00:00Z`);
      if (!Number.isFinite(ms)) return bars;
      const cutoff = new Date(ms - 730 * 86_400_000).toISOString().slice(0, 10);
      return bars.filter((b) => b.date >= cutoff);
    }
    return sliceRange(bars, range, today);
  }, [bars, range, today]);

  const stats = useMemo(() => {
    if (bars.length === 0) return null;
    const last = bars.at(-1)!.close;
    const ret = (back: number) => {
      const ref = bars[Math.max(0, bars.length - 1 - back)]?.close;
      return ref && ref > 0 ? ((last - ref) / ref) * 100 : null;
    };
    return { last, w1: ret(5), m1: ret(21), m3: ret(63), y1: ret(252) };
  }, [bars]);

  useWindowStatus({
    source: `FX daily history (${pair})`,
    rows: bars.length,
    updatedAt: hist.data?.fetchedAt ?? null,
    stale: hist.data?.stale ?? false,
  });

  const fmtPct = (v: number | null) =>
    v === null ? "n/a" : <span className={v >= 0 ? "rs-up" : "rs-down"}>{`${v >= 0 ? "+" : ""}${v.toFixed(2)}%`}</span>;

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">FX Monitor — {pair}</h2>
        <div className="rs-actions">
          <Button primary onClick={() => openCommand("FX")}>Open full FX workspace</Button>
          <Button onClick={() => setSubpage("")}>Overview</Button>
          <Button onClick={() => setSubpage("YIELDS")}>Yield Curve</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="FX Pair">
          <span className="rs-group__label">Pair</span>
          {PAIRS.map((p) => (
            <Button key={p} className={pair === p ? "rs-on" : ""} onClick={() => setOptions({ pair: p })}>
              {p}
            </Button>
          ))}
        </div>
        <div className="rs-group" role="group" aria-label="Range">
          <span className="rs-group__label">Range</span>
          {FX_RANGES.map((r) => (
            <Button key={r} className={range === r ? "rs-on" : ""} onClick={() => setOptions({ range: r })}>
              {r}
            </Button>
          ))}
        </div>
      </div>

      {hist.loading && bars.length === 0 ? (
        <LoadingRows rows={6} />
      ) : !stats ? (
        <EmptyState>
          No FX history for {pair}. Ensure your Twelve Data key is saved in Settings.
        </EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">{pair} Close</span>
              <span className="rs-cell__value">{stats.last.toFixed(4)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">1W</span>
              <span className="rs-cell__value">{fmtPct(stats.w1)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">1M</span>
              <span className="rs-cell__value">{fmtPct(stats.m1)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">3M</span>
              <span className="rs-cell__value">{fmtPct(stats.m3)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">1Y</span>
              <span className="rs-cell__value">{fmtPct(stats.y1)}</span>
            </div>
          </div>

          <PriceChart
            series={[{ label: pair, tone: "primary", points: shownBars.map((b) => ({ date: b.date, value: b.close })) }]}
            height={280}
            valueFormat={(v) => v.toFixed(4)}
            ariaLabel={`${pair} daily FX history (${range})`}
          />
        </>
      )}
    </div>
  );
}
