import { useEffect, useMemo, useRef, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { correlationMatrix } from "@shared/math/linalg";
import { useThemeColours } from "@shared/theme";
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
import { useCorrUniverse } from "../corrData";
import {
  alignReturnSeries,
  computePca,
  type PcaComponentRow,
  type PcaLoadingRow,
} from "../corrMath";
import "../corr.css";

const WINDOWS = [60, 126, 252] as const;

function parseWindow(raw: string | undefined): number {
  const n = Number(raw);
  return WINDOWS.includes(n as (typeof WINDOWS)[number]) ? n : 252;
}

function fmtNum(v: number | null | undefined, digits = 3, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const rounded = Math.abs(v) < Math.pow(10, -(digits + 2)) ? 0 : v;
  const text = Math.abs(rounded).toFixed(digits);
  if (rounded < 0) return `−${text}`;
  return signed && rounded > 0 ? `+${text}` : text;
}

function ScreeChart({ components }: { components: readonly PcaComponentRow[] }) {
  const colours = useThemeColours();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) setWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (components.length === 0) return <EmptyState>No eigenvalues to plot.</EmptyState>;

  const height = 240;
  const m = { top: 16, right: 44, bottom: 28, left: 40 };
  const plotW = Math.max(40, width - m.left - m.right);
  const plotH = Math.max(40, height - m.top - m.bottom);
  const n = components.length;
  const slotW = plotW / n;
  const barW = Math.max(6, Math.min(36, slotW * 0.65));

  const yPct = (pct: number) => m.top + (1 - Math.max(0, Math.min(100, pct)) / 100) * plotH;
  const xCenter = (i: number) => m.left + slotW * i + slotW / 2;

  const yTicks = [0, 25, 50, 75, 100];
  const cumPath = components
    .map((c, i) => `${i === 0 ? "M" : "L"}${xCenter(i).toFixed(1)} ${yPct(c.cumulativePct).toFixed(1)}`)
    .join(" ");

  return (
    <div ref={wrapRef} className="corr-scree-wrap">
      <svg
        className="corr-scree-svg"
        role="img"
        aria-label="PCA eigenvalue scree plot and cumulative variance curve"
        viewBox={`0 0 ${width} ${height}`}
        height={height}
      >
        {yTicks.map((t) => (
          <g key={t}>
            <line
              x1={m.left}
              x2={m.left + plotW}
              y1={yPct(t)}
              y2={yPct(t)}
              stroke={colours.border}
              strokeWidth={1}
            />
            <text
              x={m.left - 6}
              y={yPct(t)}
              textAnchor="end"
              dominantBaseline="middle"
              fontSize={10}
              fill={colours.textMuted}
            >
              {t}%
            </text>
          </g>
        ))}

        {components.map((c, i) => {
          const cx = xCenter(i);
          const yTop = yPct(c.variancePct);
          const barH = Math.max(1, m.top + plotH - yTop);
          return (
            <g key={c.label}>
              <rect
                x={cx - barW / 2}
                y={yTop}
                width={barW}
                height={barH}
                fill={colours.chart1}
              >
                <title>{`${c.label}: λ=${c.eigenvalue.toFixed(3)}, Var=${c.variancePct.toFixed(1)}%, Cum=${c.cumulativePct.toFixed(1)}%`}</title>
              </rect>
              {n <= 18 || i % 2 === 0 ? (
                <text
                  x={cx}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize={10}
                  fill={colours.textMuted}
                >
                  {c.label}
                </text>
              ) : null}
            </g>
          );
        })}

        <path d={cumPath} fill="none" stroke={colours.chart2} strokeWidth={1.75} />
        {components.map((c, i) => (
          <circle
            key={`dot-${c.label}`}
            cx={xCenter(i)}
            cy={yPct(c.cumulativePct)}
            r={2.5}
            fill={colours.chart2}
          >
            <title>{`${c.label} Cumulative: ${c.cumulativePct.toFixed(1)}%`}</title>
          </circle>
        ))}
      </svg>
      <div className="corr-legend">
        <span>
          <span className="corr-legend__swatch" style={{ background: colours.chart1 }} />
          Component Variance %
        </span>
        <span>
          <span className="corr-legend__swatch" style={{ background: colours.chart2 }} />
          Cumulative Variance %
        </span>
      </div>
    </div>
  );
}

function LoadingCell({ value }: { value: number }) {
  const pct = Math.min(100, Math.round(Math.abs(value) * 100));
  const fillStyle =
    value >= 0
      ? { left: "50%", width: `${pct / 2}%`, background: "var(--color-up)" }
      : { right: "50%", width: `${pct / 2}%`, background: "var(--color-down)" };
  return (
    <span className={value > 0 ? "rs-up" : value < 0 ? "rs-down" : "rs-muted"}>
      {fmtNum(value, 3, true)}
      <span className="corr-loading-bar" aria-hidden="true">
        <span className="corr-loading-fill" style={fillStyle} />
      </span>
    </span>
  );
}

export default function Pca({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const [includeAnchors, setIncludeAnchors] = useState(true);
  const windowDays = parseWindow(options["window"]);

  const data = useCorrUniverse(includeAnchors);

  const computed = useMemo(() => {
    const aligned = alignReturnSeries(data.seriesBySymbol, windowDays, 15);
    if (aligned.symbols.length < 2 || aligned.dates.length < 10) return null;
    const corr = correlationMatrix(aligned.returns);
    const pca = computePca(aligned.symbols, corr);
    return { pca, obs: aligned.dates.length };
  }, [data.seriesBySymbol, windowDays]);

  const componentCols: Column<PcaComponentRow>[] = useMemo(
    () => [
      { key: "label", header: "Component", render: (r) => <strong>{r.label}</strong>, sortValue: (r) => r.index },
      { key: "eigenvalue", header: "Eigenvalue (λ)", numeric: true, render: (r) => fmtNum(r.eigenvalue, 3), sortValue: (r) => r.eigenvalue },
      { key: "variancePct", header: "Variance %", numeric: true, render: (r) => `${r.variancePct.toFixed(1)}%`, sortValue: (r) => r.variancePct },
      { key: "cumulativePct", header: "Cumulative %", numeric: true, render: (r) => `${r.cumulativePct.toFixed(1)}%`, sortValue: (r) => r.cumulativePct },
      { key: "weight", header: "Weight (pᵢ)", numeric: true, render: (r) => fmtNum(r.weight, 4), sortValue: (r) => r.weight },
      { key: "entropy", header: "−pᵢ ln(pᵢ)", numeric: true, render: (r) => fmtNum(r.entropy, 4), sortValue: (r) => r.entropy },
    ],
    [],
  );

  const loadingCols: Column<PcaLoadingRow>[] = useMemo(
    () => [
      { key: "symbol", header: "Asset", render: (r) => <strong>{r.symbol}</strong>, sortValue: (r) => r.symbol },
      { key: "pc1", header: "PC1 Loading", numeric: true, render: (r) => <LoadingCell value={r.pc1} />, sortValue: (r) => r.pc1 },
      { key: "pc2", header: "PC2 Loading", numeric: true, render: (r) => <LoadingCell value={r.pc2} />, sortValue: (r) => r.pc2 },
      { key: "pc3", header: "PC3 Loading", numeric: true, render: (r) => <LoadingCell value={r.pc3} />, sortValue: (r) => r.pc3 },
      { key: "dominantPc", header: "Dominant", render: (r) => <span className="rs-tag rs-tag--accent">{r.dominantPc}</span>, sortValue: (r) => r.dominantPc },
    ],
    [],
  );

  useWindowStatus({
    source: computed
      ? `PCA (${windowDays}D · ${computed.obs} obs · N_eff=${computed.pca.nEff.toFixed(2)})`
      : "Yahoo Finance",
    rows: computed?.pca.symbols.length ?? 0,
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
        Need at least 2 assets with overlapping daily return history to compute PCA decomposition.
      </EmptyState>
    );
  }

  const { pca, obs } = computed;
  const n = pca.symbols.length;
  const pc1Pct = pca.varianceExplainedPct[0] ?? 0;
  const top3Pct = pca.cumulativePct[Math.min(2, pca.cumulativePct.length - 1)] ?? 0;
  const divRatio = n > 0 ? (pca.nEff / n) * 100 : 0;

  return (
    <div>
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">PCA &amp; Effective Independent Bets</h2>
          <span className="rs-head__sub">
            Jacobi eigendecomposition of the {windowDays}D correlation matrix. N_eff = exp(−Σ pᵢ ln pᵢ).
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
          <Button onClick={() => setSubpage("")}>Matrix</Button>
          <Button onClick={() => setSubpage("BREAK")}>Breakdown</Button>
          <Button onClick={data.reload}>Refresh</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">N_eff (Independent Bets)</span>
          <span className="rs-cell__value" style={{ color: "var(--color-accent)" }}>
            {pca.nEff.toFixed(2)} <span className="rs-muted">/ {n}</span>
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Diversification Ratio</span>
          <span className="rs-cell__value">{divRatio.toFixed(1)}%</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">PC1 Variance</span>
          <span className="rs-cell__value">{pc1Pct.toFixed(1)}%</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">PC1–PC3 Cumulative</span>
          <span className="rs-cell__value">{top3Pct.toFixed(1)}%</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Trace (Σλ)</span>
          <span className="rs-cell__value">{pca.trace.toFixed(3)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Aligned Obs</span>
          <span className="rs-cell__value">{obs}</span>
        </div>
      </div>

      <div className="rs-card">
        <div className="corr-chart-meta">
          <strong>Scree Plot &amp; Cumulative Variance Explained</strong>
          <span>Eigenvalue variance % · Source: Yahoo Finance ({windowDays}D)</span>
        </div>
        <ScreeChart components={pca.components} />
      </div>

      <div className="rs-grid2">
        <div className="rs-card">
          <h3 className="rs-card__title">Top 3 Principal Component Loadings</h3>
          <DataTable
            label="Top 3 PC loadings"
            columns={loadingCols}
            rows={pca.loadings}
            rowKey={(r) => r.symbol}
            exportCsv="corr-pca-loadings"
          />
        </div>
        <div className="rs-card">
          <h3 className="rs-card__title">Eigenvalue Spectrum &amp; Entropy</h3>
          <DataTable
            label="PCA eigenvalue spectrum"
            columns={componentCols}
            rows={pca.components}
            rowKey={(r) => r.label}
            exportCsv="corr-pca-spectrum"
          />
        </div>
      </div>
    </div>
  );
}
