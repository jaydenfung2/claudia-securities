import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import { correlationMatrix } from "@shared/math/linalg";
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
} from "@shared/ui";
import { useCorrUniverse } from "../corrData";
import {
  alignReturnSeries,
  averagePairwiseCorrelation,
  correlationDistance,
  correlationExtremes,
  reorderMatrix,
  singleLinkageClusterOrder,
} from "../corrMath";
import "../corr.css";

const WINDOWS = [30, 60, 126, 252] as const;

function parseWindow(raw: string | undefined): number {
  const n = Number(raw);
  return WINDOWS.includes(n as (typeof WINDOWS)[number]) ? n : 252;
}

function cellBg(r: number, isDiag: boolean): string | undefined {
  if (isDiag) return undefined;
  const intensity = Math.min(82, Math.round(Math.abs(r) * 70));
  if (intensity < 4) return "var(--color-bg)";
  return r > 0
    ? `color-mix(in srgb, var(--color-up) ${intensity}%, var(--color-bg))`
    : `color-mix(in srgb, var(--color-down) ${intensity}%, var(--color-bg))`;
}

function fmtCorr(r: number): string {
  const rounded = Math.abs(r) < 0.005 ? 0 : r;
  if (rounded < 0) return `−${Math.abs(rounded).toFixed(2)}`;
  return rounded.toFixed(2);
}

export default function Matrix({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const [includeAnchors, setIncludeAnchors] = useState(true);
  const windowDays = parseWindow(options["window"]);

  const data = useCorrUniverse(includeAnchors);

  const computed = useMemo(() => {
    const aligned = alignReturnSeries(data.seriesBySymbol, windowDays, 10);
    if (aligned.symbols.length < 2 || aligned.dates.length < 5) {
      return null;
    }
    const rawCorr = correlationMatrix(aligned.returns);
    const order = singleLinkageClusterOrder(rawCorr);
    const symbols = order.map((idx) => aligned.symbols[idx]!);
    const matrix = reorderMatrix(rawCorr, order);
    const avg = averagePairwiseCorrelation(matrix);
    const extremes = correlationExtremes(matrix);
    const startDate = aligned.dates[0] ?? null;
    const endDate = aligned.dates.at(-1) ?? null;
    return {
      symbols,
      matrix,
      obs: aligned.dates.length,
      avg,
      extremes,
      startDate,
      endDate,
    };
  }, [data.seriesBySymbol, windowDays]);

  useWindowStatus({
    source: computed
      ? `Yahoo Finance · Clustered (${windowDays}D · ${computed.obs} aligned obs)`
      : "Yahoo Finance",
    rows: computed?.symbols.length ?? 0,
    updatedAt: data.fetchedAt,
    stale: false,
  });

  if (data.loading && data.loadedSymbols.length === 0) return <LoadingRows rows={8} />;
  if (data.error && data.loadedSymbols.length === 0) {
    return <ErrorState message={data.error} onRetry={data.reload} />;
  }
  if (!computed) {
    return (
      <EmptyState>
        Need at least 2 assets with overlapping daily return history to render the correlation heatmap.
        {!includeAnchors && " Enable macro anchors (SPY, TLT, GBPUSD, GC=F) or add positions with TRADE."}
      </EmptyState>
    );
  }

  const maxLabel =
    computed.extremes.maxPair && computed.extremes.max !== null
      ? `${computed.symbols[computed.extremes.maxPair[0]]} / ${computed.symbols[computed.extremes.maxPair[1]]}`
      : "";
  const minLabel =
    computed.extremes.minPair && computed.extremes.min !== null
      ? `${computed.symbols[computed.extremes.minPair[0]]} / ${computed.symbols[computed.extremes.minPair[1]]}`
      : "";

  return (
    <div>
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Clustered Correlation Matrix</h2>
          <span className="rs-head__sub">
            Single-linkage hierarchical clustering over d = √(2(1 − r)).{" "}
            {computed.startDate && computed.endDate
              ? `${formatDay(computed.startDate)} → ${formatDay(computed.endDate)}`
              : ""}
          </span>
        </div>
        <div className="rs-actions">
          <div className="rs-group">
            {WINDOWS.map((w) => (
              <Button
                key={w}
                className={windowDays === w ? "rs-on" : undefined}
                onClick={() => setOptions({ window: String(w) })}
              >
                {w}D
              </Button>
            ))}
          </div>
          <Button
            className={includeAnchors ? "rs-on" : undefined}
            onClick={() => setIncludeAnchors((v) => !v)}
          >
            Macro Anchors
          </Button>
          <Button onClick={() => setSubpage("BREAK")}>Breakdown</Button>
          <Button onClick={() => setSubpage("PCA")}>PCA</Button>
          <Button onClick={data.reload}>Refresh</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Assets</span>
          <span className="rs-cell__value">{computed.symbols.length}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Aligned Obs</span>
          <span className="rs-cell__value">{computed.obs}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Avg Pairwise r</span>
          <span className="rs-cell__value">{fmtCorr(computed.avg)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Max Off-Diag</span>
          <span className="rs-cell__value">
            {computed.extremes.max !== null ? fmtCorr(computed.extremes.max) : "—"}
            {maxLabel ? <span className="rs-muted"> ({maxLabel})</span> : null}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Min Off-Diag</span>
          <span className="rs-cell__value">
            {computed.extremes.min !== null ? fmtCorr(computed.extremes.min) : "—"}
            {minLabel ? <span className="rs-muted"> ({minLabel})</span> : null}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Window</span>
          <span className="rs-cell__value">{windowDays}D</span>
        </div>
      </div>

      <div className="rs-card">
        <div className="corr-wrap">
          <table className="corr-heatmap" aria-label="Clustered correlation matrix">
            <thead>
              <tr>
                <th scope="col">Asset</th>
                {computed.symbols.map((sym) => (
                  <th key={sym} scope="col">
                    {sym}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {computed.symbols.map((rowSym, i) => (
                <tr key={rowSym}>
                  <th scope="row">{rowSym}</th>
                  {computed.symbols.map((colSym, j) => {
                    const r = computed.matrix[i]![j]!;
                    const isDiag = i === j;
                    const dist = correlationDistance(r);
                    return (
                      <td
                        key={colSym}
                        className={isDiag ? "corr-cell--diag" : undefined}
                        style={isDiag ? undefined : { background: cellBg(r, false) }}
                        title={`${rowSym} vs ${colSym}: r = ${r.toFixed(3)}, d = ${dist.toFixed(3)}`}
                      >
                        {fmtCorr(r)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="corr-legend">
          <span>
            <span
              className="corr-legend__swatch"
              style={{ background: "color-mix(in srgb, var(--color-down) 65%, var(--color-bg))" }}
            />
            Negative (−1.00)
          </span>
          <span>
            <span className="corr-legend__swatch" style={{ background: "var(--color-bg)" }} />
            Uncorrelated (0.00)
          </span>
          <span>
            <span
              className="corr-legend__swatch"
              style={{ background: "color-mix(in srgb, var(--color-up) 65%, var(--color-bg))" }}
            />
            Positive (+1.00)
          </span>
          <span>
            <span className="corr-legend__swatch" style={{ background: "var(--color-accent-soft)" }} />
            Diagonal (1.00)
          </span>
        </div>
      </div>

      <p className="rs-note">
        Cluster leaf order: {computed.symbols.join(" → ")}. Macro anchors included: SPY, TLT, GBPUSD, GC=F
        {includeAnchors ? " (on)" : " (off)"}.
      </p>
    </div>
  );
}
