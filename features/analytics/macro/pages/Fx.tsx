import { useMemo } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useHistory } from "@shared/market";
import { Button, EmptyState, LoadingRows, PriceChart, useOpenCommand, useSetOptions, useSetSubpage, useWindowStatus } from "@shared/ui";

const PAIRS = ["GBPUSD", "EURUSD", "USDJPY", "EURGBP", "USDCHF", "AUDUSD", "USDCAD"] as const;

export default function Fx({ options }: FeaturePageProps) {
  const pair = PAIRS.find((p) => p === (options["pair"] ?? "").toUpperCase()) ?? "GBPUSD";
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const openCommand = useOpenCommand();

  const hist = useHistory(`FX:${pair}`);
  const bars = hist.data?.bars ?? [];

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
            series={[{ label: pair, tone: "primary", points: bars.slice(-252).map((b) => ({ date: b.date, value: b.close })) }]}
            height={280}
            valueFormat={(v) => v.toFixed(4)}
            ariaLabel={`${pair} daily FX history`}
          />
        </>
      )}
    </div>
  );
}
