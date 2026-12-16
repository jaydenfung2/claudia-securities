import { useEffect, useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { Button, EmptyState, ErrorState, LoadingRows, useSetOptions, useSetSubpage, useWindowStatus, XyChart } from "@shared/ui";
import { expiryMetrics, fetchCboeChain, type OptionsChain } from "../cboe";

export default function Skew({ ticker, options }: FeaturePageProps) {
  const sym = (ticker ?? "SPY").toUpperCase();
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const [chain, setChain] = useState<OptionsChain | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchCboeChain(sym).then(
      (data) => {
        if (!cancelled) {
          setChain(data);
          setLoading(false);
        }
      },
      (e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Could not load options chain.");
          setLoading(false);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sym]);

  const expiry = chain && options["exp"] && chain.expiries.includes(options["exp"]) ? options["exp"] : chain?.expiries[0] ?? "";

  const smile = useMemo(() => {
    if (!chain || !expiry) return { calls: [], puts: [], skew25: null as number | null };
    const lo = chain.spot * 0.75;
    const hi = chain.spot * 1.25;
    const slice = chain.contracts.filter((c) => c.expiry === expiry && c.iv !== null && c.iv > 0.01 && c.iv < 3 && c.strike >= lo && c.strike <= hi);
    const calls = slice.filter((c) => c.kind === "call").map((c) => ({ x: c.strike, y: (c.iv as number) * 100 }));
    const puts = slice.filter((c) => c.kind === "put").map((c) => ({ x: c.strike, y: (c.iv as number) * 100 }));

    // 25-delta put IV minus 25-delta call IV (positive = downside put skew).
    const c25 = slice
      .filter((c) => c.kind === "call" && c.delta !== null)
      .sort((a, b) => Math.abs((a.delta as number) - 0.25) - Math.abs((b.delta as number) - 0.25))[0];
    const p25 = slice
      .filter((c) => c.kind === "put" && c.delta !== null)
      .sort((a, b) => Math.abs((a.delta as number) + 0.25) - Math.abs((b.delta as number) + 0.25))[0];
    const skew25 = c25?.iv && p25?.iv ? (p25.iv - c25.iv) * 100 : null;
    return { calls, puts, skew25 };
  }, [chain, expiry]);

  const term = useMemo(() => {
    if (!chain) return [];
    return chain.expiries
      .slice(0, 12)
      .map((e) => {
        const m = expiryMetrics(chain, e);
        return m.atmIv !== null && m.dte > 0 ? { x: m.dte, y: m.atmIv * 100, label: e } : null;
      })
      .filter((p): p is { x: number; y: number; label: string } => p !== null);
  }, [chain]);

  useWindowStatus({
    source: "Cboe implied volatility smile & term structure",
    rows: smile.calls.length + smile.puts.length,
    updatedAt: chain?.timestamp ?? null,
    stale: false,
  });

  if (loading && !chain) return <LoadingRows rows={6} />;
  if (error && !chain) return <ErrorState message={`Could not load IV skew for ${sym}.`} details={error} />;
  if (!chain) return <EmptyState>No options data available for {sym}.</EmptyState>;

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">IV Skew &amp; Term Structure — {sym}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Options Chain</Button>
          <Button onClick={() => setSubpage("CALC")}>Strategy Calc</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Expiry">
          <span className="rs-group__label">Expiry</span>
          {chain.expiries.slice(0, 10).map((e) => (
            <Button key={e} className={expiry === e ? "rs-on" : ""} onClick={() => setOptions({ exp: e })}>
              {e}
            </Button>
          ))}
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Spot</span>
          <span className="rs-cell__value">${chain.spot.toFixed(2)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">25Δ Put - Call Skew</span>
          <span className="rs-cell__value">
            {smile.skew25 !== null ? `${smile.skew25 >= 0 ? "+" : ""}${smile.skew25.toFixed(1)} vol pts` : "n/a"}
          </span>
        </div>
      </div>

      <h3 className="rs-card__title">IV Smile ({expiry})</h3>
      <XyChart
        series={[
          { label: "Put IV (%)", tone: "down", points: smile.puts, dots: true },
          { label: "Call IV (%)", tone: "up", points: smile.calls, dots: true },
        ]}
        refX={{ x: chain.spot, label: `Spot $${chain.spot.toFixed(1)}` }}
        xFormat={(x) => `$${x.toFixed(0)}`}
        yFormat={(y) => `${y.toFixed(1)}%`}
        ariaLabel="Implied volatility smile by strike"
      />

      <h3 className="rs-card__title">ATM Volatility Term Structure (DTE)</h3>
      <XyChart
        series={[{ label: "ATM IV (%)", tone: "primary", points: term, dots: true }]}
        xFormat={(x) => `${Math.round(x)}d`}
        yFormat={(y) => `${y.toFixed(1)}%`}
        ariaLabel="ATM implied volatility term structure"
      />
    </div>
  );
}
