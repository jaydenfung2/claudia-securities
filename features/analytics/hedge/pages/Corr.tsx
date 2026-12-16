import { useEffect, useMemo, useState } from "react";
import { api, type HistoryResponse, type Listing } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { Button, EmptyState, LoadingRows, TextField, useSetSubpage, useWindowStatus } from "@shared/ui";
import { alignReturns, dailyReturns, regressReturns, type ReturnPoint } from "../math";

const DEFAULT_BASKET = "SPY,QQQ,IWM,TLT,GLD";

export default function Corr({ ticker }: FeaturePageProps) {
  const initial = ticker ? `${ticker},${DEFAULT_BASKET}` : DEFAULT_BASKET;
  const [input, setInput] = useState(initial);
  const [symbols, setSymbols] = useState<string[]>(() => initial.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean));
  const [windowDays, setWindowDays] = useState<number>(126);
  const [series, setSeries] = useState<Record<string, ReturnPoint[]>>({});
  const [loading, setLoading] = useState(false);
  const setSubpage = useSetSubpage();

  useEffect(() => {
    if (ticker) {
      const next = `${ticker},${DEFAULT_BASKET}`;
      setInput(next);
      setSymbols([...new Set(next.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, 8));
    }
  }, [ticker]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void Promise.all(
      symbols.map(async (sym) => {
        try {
          const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(sym)}`);
          const first = listings[0];
          if (!first) return [sym, [] as ReturnPoint[]] as const;
          const hist = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(first.listingId)}`);
          return [sym, dailyReturns(hist.bars)] as const;
        } catch {
          return [sym, [] as ReturnPoint[]] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      const map: Record<string, ReturnPoint[]> = {};
      for (const [sym, pts] of pairs) map[sym] = pts;
      setSeries(map);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [symbols]);

  const active = useMemo(() => symbols.filter((s) => (series[s]?.length ?? 0) >= 10), [symbols, series]);

  const matrix = useMemo(() => {
    const out: Record<string, Record<string, number | null>> = {};
    for (const a of active) {
      out[a] = {};
      for (const b of active) {
        if (a === b) {
          out[a]![b] = 1;
          continue;
        }
        const aligned = alignReturns(series[a] ?? [], series[b] ?? [], windowDays);
        const reg = regressReturns(aligned.x, aligned.y);
        out[a]![b] = reg ? reg.corr : null;
      }
    }
    return out;
  }, [active, series, windowDays]);

  useWindowStatus({
    source: `Daily return correlation (${windowDays}d)`,
    rows: active.length,
    updatedAt: null,
    stale: false,
  });

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Correlation Matrix</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Hedge Sizing</Button>
          <Button onClick={() => setSubpage("PAYOFF")}>Payoff Modeler</Button>
        </div>
      </div>

      <form
        className="rs-controls"
        onSubmit={(e) => {
          e.preventDefault();
          const next = [...new Set(input.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, 8);
          if (next.length > 0) setSymbols(next);
        }}
      >
        <TextField label="Symbols (max 8)" value={input} onChange={setInput} placeholder="NVDA,AMD,SMH,SPY,QQQ,TLT" />
        <div className="rs-group" role="group" aria-label="Window">
          <span className="rs-group__label">Window</span>
          {[60, 126, 252].map((w) => (
            <Button key={w} className={windowDays === w ? "rs-on" : ""} onClick={() => setWindowDays(w)}>
              {w}d
            </Button>
          ))}
        </div>
        <Button type="submit" primary>Compute</Button>
      </form>

      {loading && active.length === 0 ? (
        <LoadingRows rows={6} />
      ) : active.length < 2 ? (
        <EmptyState>Need daily price history for at least two symbols. Check your Twelve Data key in Settings.</EmptyState>
      ) : (
        <>
          <table className="rs-matrix" aria-label="Correlation matrix">
            <thead>
              <tr>
                <th>Symbol</th>
                {active.map((s) => (
                  <th key={s}>{s}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {active.map((row) => (
                <tr key={row}>
                  <td>{row}</td>
                  {active.map((col) => {
                    const v = matrix[row]?.[col] ?? null;
                    const cls =
                      row === col
                        ? "rs-diag"
                        : v !== null && v >= 0.7
                          ? "rs-hi"
                          : v !== null && v <= -0.2
                            ? "rs-lo"
                            : "";
                    return (
                      <td key={col} className={cls}>
                        {v === null ? "—" : v.toFixed(2)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="rs-note">
            Highlighted: high positive correlation (&ge; 0.70, strong hedge candidate) and negative correlation (&le; -0.20, natural diversifier).
          </p>
        </>
      )}
    </div>
  );
}
