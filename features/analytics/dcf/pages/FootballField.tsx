import { useMemo, useState } from "react";
import { useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  NumberField,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { buildFootballField, fmtPct1, fmtPrice, scenarioSummary } from "../dcfMath";
import type { FootballFieldBar, SavedDcfModel } from "../types";
import { resolveActiveAssumptions, useDcfData } from "../useDcfData";
import "../dcf.css";

export default function FootballField({ ticker, options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const data = useDcfData(ticker);
  const modelsRes = useApi<{ models: SavedDcfModel[] }>(
    `/api/dcf/models?symbol=${encodeURIComponent(data.symbol)}`,
  );
  const selectedSaved = useMemo(
    () => (options["model"] ? modelsRes.data?.models.find((m) => m.modelId === options["model"]) : undefined),
    [options, modelsRes.data],
  );

  const [peerMultLo, setPeerMultLo] = useState("");
  const [peerMultHi, setPeerMultHi] = useState("");

  const active = useMemo(
    () => resolveActiveAssumptions(data.seeded, selectedSaved, options, data.livePrice),
    [data.seeded, selectedSaved, options, data.livePrice],
  );

  const scenarios = useMemo(() => scenarioSummary(active), [active]);

  const peerImplied = useMemo(() => {
    const loM = Number(peerMultLo);
    const hiM = Number(peerMultHi);
    if (
      peerMultLo.trim() === "" ||
      peerMultHi.trim() === "" ||
      !Number.isFinite(loM) ||
      !Number.isFinite(hiM) ||
      loM <= 0 ||
      hiM < loM ||
      active.dilutedShares <= 0
    ) {
      return { low: null, high: null };
    }
    const baseEbitda = active.baseEbitda;
    const toPx = (mult: number) => (baseEbitda * mult + active.cash - active.totalDebt) / active.dilutedShares;
    return { low: toPx(loM), high: toPx(hiM) };
  }, [peerMultLo, peerMultHi, active.baseEbitda, active.cash, active.totalDebt, active.dilutedShares]);

  const bars = useMemo<FootballFieldBar[]>(
    () =>
      buildFootballField({
        currentPrice: active.currentPrice ?? null,
        week52Low: data.week52Low,
        week52High: data.week52High,
        bear: scenarios.bear,
        base: scenarios.base,
        bull: scenarios.bull,
        peerImpliedLow: peerImplied.low,
        peerImpliedHigh: peerImplied.high,
        peerLabel: `Peer EV/EBITDA (${peerMultLo}x–${peerMultHi}x)`,
      }),
    [active.currentPrice, data.week52Low, data.week52High, scenarios, peerImplied, peerMultLo, peerMultHi],
  );

  const domain = useMemo(() => {
    const vals: number[] = [];
    for (const b of bars) {
      vals.push(b.low, b.high);
    }
    if (active.currentPrice && active.currentPrice > 0) vals.push(active.currentPrice);
    if (vals.length === 0) return { min: 0, max: 100 };
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const pad = Math.max(1, (hi - lo) * 0.12);
    return { min: Math.max(0, lo - pad), max: hi + pad };
  }, [bars, active.currentPrice]);

  const toPctPos = (price: number): number => {
    const span = domain.max - domain.min;
    if (span <= 0) return 50;
    return Math.min(100, Math.max(0, ((price - domain.min) / span) * 100));
  };

  const cols: Column<FootballFieldBar>[] = [
    { key: "label", header: "Method", render: (b) => <strong>{b.label}</strong>, csvValue: (b) => b.label },
    { key: "low", header: "Low", numeric: true, render: (b) => fmtPrice(b.low), csvValue: (b) => b.low.toFixed(2) },
    { key: "mid", header: "Mid / Base", numeric: true, render: (b) => <strong>{fmtPrice(b.mid)}</strong>, csvValue: (b) => b.mid.toFixed(2) },
    { key: "high", header: "High", numeric: true, render: (b) => fmtPrice(b.high), csvValue: (b) => b.high.toFixed(2) },
    {
      key: "upside",
      header: "Mid vs Spot",
      numeric: true,
      render: (b) => {
        if (!active.currentPrice || active.currentPrice <= 0) return "n/a";
        const up = ((b.mid - active.currentPrice) / active.currentPrice) * 100;
        return <span className={up >= 0 ? "rs-up" : "rs-down"}>{fmtPct1(up, true)}</span>;
      },
      csvValue: (b) =>
        active.currentPrice && active.currentPrice > 0
          ? (((b.mid - active.currentPrice) / active.currentPrice) * 100).toFixed(1)
          : "",
    },
    { key: "note", header: "Basis", render: (b) => <span className="rs-muted">{b.note ?? ""}</span>, csvValue: (b) => b.note ?? "" },
  ];

  useWindowStatus({
    source: "DCF football field",
    rows: bars.length,
    updatedAt: data.fa?.builtAt ?? null,
    stale: false,
  });

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => domain.min + (domain.max - domain.min) * t);

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Valuation Football Field — {data.symbol}</h2>
          <span className="rs-head__sub">
            Live Price: {fmtPrice(active.currentPrice)} · Weighted DCF Target: {fmtPrice(scenarios.weightedPrice)}
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Back to Model</Button>
          <Button onClick={() => setSubpage("SENS")}>Sensitivity</Button>
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Optional Peer Multiple Overlay</h3>
        <div className="rs-controls">
          <NumberField label="Peer Low EV/EBITDA (x)" value={peerMultLo} onChange={setPeerMultLo} placeholder="e.g. 12" />
          <NumberField label="Peer High EV/EBITDA (x)" value={peerMultHi} onChange={setPeerMultHi} placeholder="e.g. 20" />
          {(peerMultLo || peerMultHi) && (
            <Button onClick={() => { setPeerMultLo(""); setPeerMultHi(""); }}>Clear</Button>
          )}
        </div>
      </div>

      {data.loading ? (
        <LoadingRows rows={5} />
      ) : bars.length === 0 ? (
        <EmptyState>No valid valuation ranges could be computed for {data.symbol}.</EmptyState>
      ) : (
        <>
          <div className="rs-card">
            <h3 className="rs-card__title">Implied Share Price Range ($ / share)</h3>
            <div className="dcf-field-chart" role="img" aria-label={`Football field valuation range for ${data.symbol}`}>
              {bars.map((b) => {
                const left = toPctPos(b.low);
                const right = toPctPos(b.high);
                const width = Math.max(1.5, right - left);
                const mid = toPctPos(b.mid);
                const barCls =
                  b.tone === "up"
                    ? "dcf-field-bar dcf-field-bar--up"
                    : b.tone === "down"
                      ? "dcf-field-bar dcf-field-bar--down"
                      : b.tone === "muted"
                        ? "dcf-field-bar dcf-field-bar--muted"
                        : "dcf-field-bar";
                return (
                  <div key={b.id} className="dcf-field-row">
                    <div className="dcf-field-label">
                      {b.label}
                      {b.note ? <span className="dcf-field-sub">{b.note}</span> : null}
                    </div>
                    <div className="dcf-field-track">
                      <div className={barCls} style={{ left: `${left}%`, width: `${width}%` }} />
                      <div className="dcf-field-mid" style={{ left: `${mid}%` }} title={`Base/Mid: ${fmtPrice(b.mid)}`} />
                      {active.currentPrice && active.currentPrice > 0 && (
                        <div
                          className="dcf-field-spot"
                          style={{ left: `${toPctPos(active.currentPrice)}%` }}
                          title={`Spot: ${fmtPrice(active.currentPrice)}`}
                        />
                      )}
                    </div>
                    <div className="dcf-field-vals">
                      {fmtPrice(b.low)} – {fmtPrice(b.high)}
                    </div>
                  </div>
                );
              })}
              <div className="dcf-field-scale">
                <div />
                <div className="dcf-field-ticks">
                  {ticks.map((t, i) => (
                    <span key={i}>{fmtPrice(t)}</span>
                  ))}
                </div>
                <div className="rs-muted" style={{ textAlign: "right" }}>
                  Vertical marker: Spot
                </div>
              </div>
            </div>
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Valuation Summary</h3>
            <DataTable
              label="Football field valuation table"
              columns={cols}
              rows={bars}
              rowKey={(b) => b.id}
              exportCsv={`dcf-football-field-${data.symbol}`}
            />
          </div>
        </>
      )}
    </div>
  );
}
