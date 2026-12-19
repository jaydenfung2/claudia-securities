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
import {
  expiryMetrics,
  fetchOptionsChain,
  pairStraddleRows,
  setPendingCalcSeed,
  type OptionContract,
  type OptionsChain,
} from "../cboe";
import "./chain.css";

const fmtOpt = (n: number | null, dp = 2) => (n !== null && Number.isFinite(n) ? n.toFixed(dp) : "—");
const fmtIv = (n: number | null) => (n !== null && Number.isFinite(n) && n > 0 ? `${(n * 100).toFixed(1)}%` : "—");
const fmtInt = (n: number) => (n > 0 ? n.toLocaleString("en-GB") : "—");

function fmtShortExpiry(iso: string): string {
  const ms = Date.parse(`${iso}T12:00:00Z`);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms);
  const mon = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const day = d.getUTCDate();
  const yr = String(d.getUTCFullYear()).slice(2);
  return `${mon} ${day} '${yr}`;
}

function dteOf(iso: string): number {
  const expMs = Date.parse(`${iso}T20:00:00Z`);
  return Math.max(0, Math.round((expMs - Date.now()) / 86_400_000));
}

type BoardView = "quotes" | "greeks" | "calls" | "puts";
type StrikeWindow = "10" | "15" | "25" | "all";

const RANGE_PCT: Record<Exclude<StrikeWindow, "all">, number> = {
  "10": 0.1,
  "15": 0.15,
  "25": 0.25,
};

export default function Chain({ ticker, options }: FeaturePageProps) {
  const sym = (ticker ?? "SPY").toUpperCase();
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  // Honour legacy side=call / side=put command options while defaulting to the split straddle board.
  const rawSide = (options["side"] ?? "").toLowerCase();
  const rawView = (options["view"] ?? "").toLowerCase();
  const view: BoardView =
    rawView === "greeks" || rawView === "calls" || rawView === "puts" || rawView === "quotes"
      ? rawView
      : rawSide === "call"
        ? "calls"
        : rawSide === "put"
          ? "puts"
          : "quotes";

  const rawRange = (options["range"] ?? "15").toLowerCase();
  const strikeWindow: StrikeWindow =
    rawRange === "10" || rawRange === "15" || rawRange === "25" || rawRange === "all"
      ? rawRange
      : rawRange === "near"
        ? "15"
        : "15";

  const [chain, setChain] = useState<OptionsChain | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<OptionContract | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelected(null);
    void fetchOptionsChain(sym).then(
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

  const expiry = useMemo(() => {
    if (!chain || chain.expiries.length === 0) return "";
    if (options["exp"] && chain.expiries.includes(options["exp"])) return options["exp"];
    return chain.expiries[0]!;
  }, [chain, options]);

  const metrics = useMemo(() => (chain && expiry ? expiryMetrics(chain, expiry) : null), [chain, expiry]);

  const filteredContracts = useMemo(() => {
    if (!chain || !expiry) return [];
    let list = chain.contracts.filter((c) => c.expiry === expiry);
    if (strikeWindow !== "all" && chain.spot > 0) {
      const pct = RANGE_PCT[strikeWindow];
      list = list.filter((c) => c.strike >= chain.spot * (1 - pct) && c.strike <= chain.spot * (1 + pct));
    }
    return list;
  }, [chain, expiry, strikeWindow]);

  const straddleRows = useMemo(() => pairStraddleRows(filteredContracts), [filteredContracts]);

  const singleSideRows = useMemo(() => {
    if (view === "calls") return filteredContracts.filter((c) => c.kind === "call");
    if (view === "puts") return filteredContracts.filter((c) => c.kind === "put");
    return [];
  }, [filteredContracts, view]);

  const atmStrike = metrics?.atmStrike ?? null;

  useWindowStatus({
    source: chain?.source ?? "Cboe delayed options",
    rows: view === "calls" || view === "puts" ? singleSideRows.length : straddleRows.length,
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

  const setView = (next: BoardView) => {
    setOptions({ view: next, side: null });
  };

  const openSelectedInCalc = (contract: OptionContract, side: "buy" | "sell") => {
    setPendingCalcSeed({
      ticker: sym,
      spot: chain.spot || contract.strike,
      dte: Math.max(1, metrics?.dte ?? dteOf(contract.expiry)),
      label: `${sym} ${side.toUpperCase()} ${contract.strike}${contract.kind === "call" ? "C" : "P"} (${contract.expiry})`,
      leg: {
        side,
        kind: contract.kind,
        strike: contract.strike,
        qty: 1,
        premium: Number((contract.mid || contract.ask || contract.last || 1).toFixed(2)),
        iv: Number((contract.iv ?? 0.35).toFixed(3)),
      },
    });
    setSubpage("CALC");
  };

  const singleCols: Column<OptionContract>[] = [
    {
      key: "k",
      header: "Strike",
      numeric: true,
      render: (c) => (
        <>
          <strong>{c.strike.toFixed(2)}</strong>
          {atmStrike === c.strike && <span className="opts-board__atm-badge">ATM</span>}
        </>
      ),
    },
    { key: "bid", header: "Bid", numeric: true, render: (c) => fmtOpt(c.bid) },
    { key: "ask", header: "Ask", numeric: true, render: (c) => fmtOpt(c.ask) },
    { key: "mid", header: "Mid", numeric: true, render: (c) => fmtOpt(c.mid) },
    { key: "last", header: "Last", numeric: true, render: (c) => fmtOpt(c.last) },
    { key: "iv", header: "IV", numeric: true, render: (c) => fmtIv(c.iv) },
    { key: "d", header: "Δ", numeric: true, render: (c) => fmtOpt(c.delta, 3) },
    { key: "g", header: "Γ", numeric: true, render: (c) => fmtOpt(c.gamma, 4) },
    { key: "t", header: "Θ", numeric: true, render: (c) => fmtOpt(c.theta, 3) },
    { key: "v", header: "ν", numeric: true, render: (c) => fmtOpt(c.vega, 3) },
    { key: "vol", header: "Vol", numeric: true, render: (c) => fmtInt(c.volume) },
    { key: "oi", header: "OI", numeric: true, render: (c) => fmtInt(c.openInterest) },
  ];

  const quickExpiries = chain.expiries.slice(0, 8);
  const extraExpiries = chain.expiries.slice(8);

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Options Chain — {sym}</h2>
          {chain.timestamp && <span className="rs-head__sub">As of {chain.timestamp} · {chain.expiries.length} expiries</span>}
        </div>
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
          <span className="rs-cell__value">{fmtShortExpiry(expiry)} ({metrics?.dte ?? 0}d)</span>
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

      <div className="opts-expiry-bar" role="group" aria-label="Expiry">
        <span className="rs-group__label">Expiry</span>
        {quickExpiries.map((e) => (
          <Button
            key={e}
            className={expiry === e ? "rs-on" : ""}
            onClick={() => {
              setSelected(null);
              setOptions({ exp: e });
            }}
          >
            {fmtShortExpiry(e)} · {dteOf(e)}d
          </Button>
        ))}
        {extraExpiries.length > 0 && (
          <select
            className="opts-exp-select"
            aria-label="More expiries"
            value={extraExpiries.includes(expiry) ? expiry : ""}
            onChange={(ev) => {
              if (ev.target.value) {
                setSelected(null);
                setOptions({ exp: ev.target.value });
              }
            }}
          >
            <option value="">More ({extraExpiries.length})…</option>
            {extraExpiries.map((e) => (
              <option key={e} value={e}>
                {e} ({dteOf(e)}d)
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="opts-toolbar">
        <div className="rs-group" role="group" aria-label="Board view">
          <span className="rs-group__label">Layout</span>
          {(
            [
              { id: "quotes", label: "Straddle · Quotes" },
              { id: "greeks", label: "Straddle · Greeks" },
              { id: "calls", label: "Calls Only" },
              { id: "puts", label: "Puts Only" },
            ] as const
          ).map((v) => (
            <Button key={v.id} className={view === v.id ? "rs-on" : ""} onClick={() => setView(v.id)}>
              {v.label}
            </Button>
          ))}
        </div>

        <div className="rs-group" role="group" aria-label="Strike range">
          <span className="rs-group__label">Strikes</span>
          {(
            [
              { id: "10", label: "±10%" },
              { id: "15", label: "±15%" },
              { id: "25", label: "±25%" },
              { id: "all", label: "All" },
            ] as const
          ).map((r) => (
            <Button key={r.id} className={strikeWindow === r.id ? "rs-on" : ""} onClick={() => setOptions({ range: r.id })}>
              {r.label}
            </Button>
          ))}
        </div>
      </div>

      {selected && (
        <div className="opts-inspector" role="region" aria-label="Selected option contract">
          <div>
            <div className="opts-inspector__head">
              <span className={selected.kind === "call" ? "rs-tag rs-tag--up" : "rs-tag rs-tag--down"}>
                {selected.kind.toUpperCase()}
              </span>
              <span>
                {sym} ${selected.strike.toFixed(2)} · {selected.expiry}
              </span>
              <span className="rs-muted">{selected.contract}</span>
            </div>
            <div className="opts-inspector__grid">
              <span className="rs-cell__label">
                Bid/Ask <strong>{fmtOpt(selected.bid)} / {fmtOpt(selected.ask)}</strong> (Mid {fmtOpt(selected.mid)})
              </span>
              <span className="rs-cell__label">
                Last <strong>{fmtOpt(selected.last)}</strong>
              </span>
              <span className="rs-cell__label">
                IV <strong>{fmtIv(selected.iv)}</strong>
              </span>
              <span className="rs-cell__label">
                Δ <strong>{fmtOpt(selected.delta, 3)}</strong> · Γ <strong>{fmtOpt(selected.gamma, 4)}</strong> · Θ{" "}
                <strong>{fmtOpt(selected.theta, 3)}</strong> · ν <strong>{fmtOpt(selected.vega, 3)}</strong>
              </span>
              <span className="rs-cell__label">
                Vol <strong>{fmtInt(selected.volume)}</strong> · OI <strong>{fmtInt(selected.openInterest)}</strong>
              </span>
            </div>
          </div>
          <div className="rs-actions">
            <Button primary onClick={() => openSelectedInCalc(selected, "buy")}>
              Buy in Calc
            </Button>
            <Button onClick={() => openSelectedInCalc(selected, "sell")}>Sell in Calc</Button>
            <Button onClick={() => setSelected(null)}>Close</Button>
          </div>
        </div>
      )}

      {view === "calls" || view === "puts" ? (
        singleSideRows.length === 0 ? (
          <EmptyState>No strikes in this filter. Widen the strike range.</EmptyState>
        ) : (
          <DataTable
            label={`Options chain for ${sym}`}
            columns={singleCols}
            rows={singleSideRows}
            rowKey={(c) => c.contract}
            onRowClick={(c) => setSelected(c)}
          />
        )
      ) : straddleRows.length === 0 ? (
        <EmptyState>No strikes in this filter. Widen the strike range.</EmptyState>
      ) : (
        <>
          <div className="opts-board-wrap">
            <table className="opts-board" aria-label={`Options chain for ${sym}`}>
              <thead>
                <tr>
                  <th colSpan={6} className="opts-board__head-calls">
                    Calls (ITM &lt; ${chain.spot.toFixed(2)})
                  </th>
                  <th className="opts-board__head-strike">Strike</th>
                  <th colSpan={6} className="opts-board__head-puts">
                    Puts (ITM &gt; ${chain.spot.toFixed(2)})
                  </th>
                </tr>
                {view === "quotes" ? (
                  <tr>
                    <th>OI</th>
                    <th>Vol</th>
                    <th>IV</th>
                    <th>Δ</th>
                    <th>Bid</th>
                    <th>Ask</th>
                    <th className="opts-board__head-strike">K</th>
                    <th>Bid</th>
                    <th>Ask</th>
                    <th>Δ</th>
                    <th>IV</th>
                    <th>Vol</th>
                    <th>OI</th>
                  </tr>
                ) : (
                  <tr>
                    <th>Θ</th>
                    <th>Γ</th>
                    <th>ν</th>
                    <th>Δ</th>
                    <th>IV</th>
                    <th>Mid</th>
                    <th className="opts-board__head-strike">K</th>
                    <th>Mid</th>
                    <th>IV</th>
                    <th>Δ</th>
                    <th>ν</th>
                    <th>Γ</th>
                    <th>Θ</th>
                  </tr>
                )}
              </thead>
              <tbody>
                {straddleRows.map((row) => {
                  const isAtm = atmStrike === row.strike;
                  const callItm = chain.spot > 0 && row.strike < chain.spot;
                  const putItm = chain.spot > 0 && row.strike > chain.spot;
                  const c = row.call;
                  const p = row.put;
                  const callSel = selected !== null && c !== null && selected.contract === c.contract;
                  const putSel = selected !== null && p !== null && selected.contract === p.contract;
                  const callCls = `opts-board__side${callItm ? " opts-board__itm" : ""}${callSel ? " opts-board__selected" : ""}`;
                  const putCls = `opts-board__side${putItm ? " opts-board__itm" : ""}${putSel ? " opts-board__selected" : ""}`;

                  const pickCall = () => {
                    if (c) setSelected(c);
                  };
                  const pickPut = () => {
                    if (p) setSelected(p);
                  };

                  return (
                    <tr key={row.strike} className={isAtm ? "opts-board__atm" : undefined}>
                      {view === "quotes" ? (
                        <>
                          <td className={`${callCls} opts-board__muted`} onClick={pickCall}>{c ? fmtInt(c.openInterest) : "—"}</td>
                          <td className={`${callCls} opts-board__muted`} onClick={pickCall}>{c ? fmtInt(c.volume) : "—"}</td>
                          <td className={`${callCls} opts-board__iv`} onClick={pickCall}>{c ? fmtIv(c.iv) : "—"}</td>
                          <td className={callCls} onClick={pickCall}>{c ? fmtOpt(c.delta, 2) : "—"}</td>
                          <td className={`${callCls} opts-board__bid`} onClick={pickCall}>{c ? fmtOpt(c.bid) : "—"}</td>
                          <td className={callCls} onClick={pickCall}>{c ? fmtOpt(c.ask) : "—"}</td>
                        </>
                      ) : (
                        <>
                          <td className={`${callCls} opts-board__muted`} onClick={pickCall}>{c ? fmtOpt(c.theta, 3) : "—"}</td>
                          <td className={`${callCls} opts-board__muted`} onClick={pickCall}>{c ? fmtOpt(c.gamma, 4) : "—"}</td>
                          <td className={`${callCls} opts-board__muted`} onClick={pickCall}>{c ? fmtOpt(c.vega, 3) : "—"}</td>
                          <td className={callCls} onClick={pickCall}>{c ? fmtOpt(c.delta, 3) : "—"}</td>
                          <td className={`${callCls} opts-board__iv`} onClick={pickCall}>{c ? fmtIv(c.iv) : "—"}</td>
                          <td className={`${callCls} opts-board__bid`} onClick={pickCall}>{c ? fmtOpt(c.mid) : "—"}</td>
                        </>
                      )}

                      <td className="opts-board__strike">
                        {row.strike.toFixed(2)}
                        {isAtm && <span className="opts-board__atm-badge">ATM</span>}
                      </td>

                      {view === "quotes" ? (
                        <>
                          <td className={`${putCls} opts-board__bid`} onClick={pickPut}>{p ? fmtOpt(p.bid) : "—"}</td>
                          <td className={putCls} onClick={pickPut}>{p ? fmtOpt(p.ask) : "—"}</td>
                          <td className={putCls} onClick={pickPut}>{p ? fmtOpt(p.delta, 2) : "—"}</td>
                          <td className={`${putCls} opts-board__iv`} onClick={pickPut}>{p ? fmtIv(p.iv) : "—"}</td>
                          <td className={`${putCls} opts-board__muted`} onClick={pickPut}>{p ? fmtInt(p.volume) : "—"}</td>
                          <td className={`${putCls} opts-board__muted`} onClick={pickPut}>{p ? fmtInt(p.openInterest) : "—"}</td>
                        </>
                      ) : (
                        <>
                          <td className={`${putCls} opts-board__bid`} onClick={pickPut}>{p ? fmtOpt(p.mid) : "—"}</td>
                          <td className={`${putCls} opts-board__iv`} onClick={pickPut}>{p ? fmtIv(p.iv) : "—"}</td>
                          <td className={putCls} onClick={pickPut}>{p ? fmtOpt(p.delta, 3) : "—"}</td>
                          <td className={`${putCls} opts-board__muted`} onClick={pickPut}>{p ? fmtOpt(p.vega, 3) : "—"}</td>
                          <td className={`${putCls} opts-board__muted`} onClick={pickPut}>{p ? fmtOpt(p.gamma, 4) : "—"}</td>
                          <td className={`${putCls} opts-board__muted`} onClick={pickPut}>{p ? fmtOpt(p.theta, 3) : "—"}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="opts-legend">
            <span>Shaded cells = In-the-money (ITM)</span>
            <span>Highlighted row = ATM strike nearest spot (${chain.spot.toFixed(2)})</span>
            <span>Click any call or put cell to inspect all Greeks and send straight to Strategy Calc</span>
          </div>
        </>
      )}
    </div>
  );
}
