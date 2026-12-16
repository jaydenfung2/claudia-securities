import { useEffect, useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { expiryMetrics, fetchOptionsChain, type OptionContract, type OptionsChain } from "../cboe";

const fmtOpt = (n: number | null, dp = 2) => (n !== null && Number.isFinite(n) ? n.toFixed(dp) : "—");
const fmtIv = (n: number | null) => (n !== null && Number.isFinite(n) && n > 0 ? `${(n * 100).toFixed(1)}%` : "—");

export default function Chain({ ticker, options }: FeaturePageProps) {
  const sym = (ticker ?? "SPY").toUpperCase();
  const side = (options["side"] ?? "both").toLowerCase();
  const nearOnly = (options["range"] ?? "near").toLowerCase() !== "all";
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const [chain, setChain] = useState<OptionsChain | null>(null);
  const [monthRange, setMonthRange] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMonthRange("");
  }, [sym]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchOptionsChain(sym, monthRange || undefined).then(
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
  }, [sym, monthRange]);

  const expiry = useMemo(() => {
    if (!chain || chain.expiries.length === 0) return "";
    if (options["exp"] && chain.expiries.includes(options["exp"])) return options["exp"];
    return chain.expiries[0]!;
  }, [chain, options]);

  const metrics = useMemo(() => (chain && expiry ? expiryMetrics(chain, expiry) : null), [chain, expiry]);

  const rows = useMemo(() => {
    if (!chain || !expiry) return [];
    let list = chain.contracts.filter((c) => c.expiry === expiry);
    if (side === "call" || side === "put") list = list.filter((c) => c.kind === side);
    if (nearOnly && chain.spot > 0) {
      list = list.filter((c) => c.strike >= chain.spot * 0.85 && c.strike <= chain.spot * 1.15);
    }
    return list;
  }, [chain, expiry, side, nearOnly]);

  useWindowStatus({
    source: chain?.source ?? "Nasdaq delayed options + Black-Scholes IV/Greeks",
    rows: rows.length,
    updatedAt: null,
    stale: false,
  });

  if (loading && !chain) return <LoadingRows rows={8} />;
  if (error && !chain) {
    return (
      <div className="page">
        <ErrorState message={`Could not load options chain for ${sym}.`} details={error} />
        <Button onClick={() => setSubpage("CALC")}>Open Synthetic Strategy Calculator</Button>
      </div>
    );
  }
  if (!chain || chain.expiries.length === 0) return <EmptyState>No option contracts found for {sym}.</EmptyState>;

  const cols: Column<OptionContract>[] = [
    {
      key: "kind",
      header: "Type",
      render: (c) => (
        <span className={c.kind === "call" ? "rs-tag rs-tag--up" : "rs-tag rs-tag--down"}>
          {c.kind === "call" ? "CALL" : "PUT"}
        </span>
      ),
    },
    { key: "k", header: "Strike", numeric: true, render: (c) => <strong>{c.strike.toFixed(2)}</strong> },
    { key: "bid", header: "Bid", numeric: true, render: (c) => fmtOpt(c.bid) },
    { key: "ask", header: "Ask", numeric: true, render: (c) => fmtOpt(c.ask) },
    { key: "mid", header: "Mid", numeric: true, render: (c) => fmtOpt(c.mid) },
    { key: "iv", header: "IV", numeric: true, render: (c) => fmtIv(c.iv) },
    { key: "d", header: "Delta", numeric: true, render: (c) => fmtOpt(c.delta, 3) },
    { key: "g", header: "Gamma", numeric: true, render: (c) => fmtOpt(c.gamma, 4) },
    { key: "t", header: "Theta", numeric: true, render: (c) => fmtOpt(c.theta, 3) },
    { key: "v", header: "Vega", numeric: true, render: (c) => fmtOpt(c.vega, 3) },
    { key: "vol", header: "Vol", numeric: true, render: (c) => c.volume.toLocaleString("en-GB") },
    { key: "oi", header: "OI", numeric: true, render: (c) => c.openInterest.toLocaleString("en-GB") },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Options Chain — {sym}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("SKEW")}>IV &amp; Skew</Button>
          <Button onClick={() => setSubpage("CALC")}>Strategy Calc</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Spot</span>
          <span className="rs-cell__value">${chain.spot.toFixed(2)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Expiry (DTE)</span>
          <span className="rs-cell__value">{expiry} ({metrics?.dte ?? 0}d)</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">ATM IV</span>
          <span className="rs-cell__value">{fmtIv(metrics?.atmIv ?? null)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Expected Move</span>
          <span className="rs-cell__value">
            {metrics?.expectedMoveAbs !== null && metrics?.expectedMovePct !== null
              ? `±$${metrics!.expectedMoveAbs!.toFixed(2)} (±${(metrics!.expectedMovePct! * 100).toFixed(1)}%)`
              : "n/a"}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Put/Call OI</span>
          <span className="rs-cell__value">{fmtOpt(metrics?.putCallOi ?? null)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Put/Call Vol</span>
          <span className="rs-cell__value">{fmtOpt(metrics?.putCallVol ?? null)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Max Pain</span>
          <span className="rs-cell__value">{metrics?.maxPain ? `$${metrics.maxPain.toFixed(2)}` : "n/a"}</span>
        </div>
      </div>

      {chain.monthFilters.length > 1 && (
        <div className="rs-controls">
          <div className="rs-group" role="group" aria-label="Expiry month">
            <span className="rs-group__label">Month</span>
            {chain.monthFilters.slice(0, 8).map((m, idx) => (
              <Button
                key={m.value}
                className={(monthRange === m.value || (!monthRange && idx === 0)) ? "rs-on" : ""}
                onClick={() => {
                  setMonthRange(m.value);
                  setOptions({ exp: null });
                }}
              >
                {m.label}
              </Button>
            ))}
          </div>
        </div>
      )}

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

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Side">
          <span className="rs-group__label">Side</span>
          {[
            { id: "both", label: "All" },
            { id: "call", label: "Calls" },
            { id: "put", label: "Puts" },
          ].map((s) => (
            <Button key={s.id} className={side === s.id ? "rs-on" : ""} onClick={() => setOptions({ side: s.id })}>
              {s.label}
            </Button>
          ))}
        </div>
        <div className="rs-group" role="group" aria-label="Strike range">
          <span className="rs-group__label">Strikes</span>
          <Button className={nearOnly ? "rs-on" : ""} onClick={() => setOptions({ range: "near" })}>±15% ATM</Button>
          <Button className={!nearOnly ? "rs-on" : ""} onClick={() => setOptions({ range: "all" })}>All strikes</Button>
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState>No strikes in this filter. Switch to "All strikes".</EmptyState>
      ) : (
        <DataTable label={`Options chain for ${sym}`} columns={cols} rows={rows} rowKey={(c) => c.contract} />
      )}
    </div>
  );
}
