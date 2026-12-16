import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "./EmptyState";
import { niceTicks } from "./PriceChart";
import "./xyChart.css";

export type XyTone = "primary" | "secondary" | "muted" | "up" | "down";

export interface XyPoint {
  x: number;
  y: number;
  label?: string;
}

export interface XySeries {
  label: string;
  points: XyPoint[];
  tone: XyTone;
  dashed?: boolean;
  dots?: boolean;
}

export interface XyChartProps {
  series: XySeries[];
  height?: number;
  xFormat?: (x: number) => string;
  yFormat?: (y: number) => string;
  xTicks?: { x: number; label: string }[];
  zeroLine?: boolean;
  refX?: { x: number; label?: string };
  ariaLabel: string;
}

const M = { top: 10, right: 64, bottom: 26, left: 10 };
const defFmt = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 2 });

/** Dependency-free responsive SVG chart for numeric X axes (yield curves, IV skew, option payoffs). */
export function XyChart({
  series,
  height = 260,
  xFormat = defFmt,
  yFormat = defFmt,
  xTicks,
  zeroLine = false,
  refX,
  ariaLabel,
}: XyChartProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);

  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) setWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    for (const s of series) {
      for (const p of s.points) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        if (p.x < xMin) xMin = p.x;
        if (p.x > xMax) xMax = p.x;
        if (p.y < yMin) yMin = p.y;
        if (p.y > yMax) yMax = p.y;
      }
    }
    if (!Number.isFinite(xMin) || !Number.isFinite(yMin)) return null;
    if (zeroLine) {
      if (0 < yMin) yMin = 0;
      if (0 > yMax) yMax = 0;
    }
    if (xMin === xMax) { xMin -= 1; xMax += 1; }
    if (yMin === yMax) { yMin -= 1; yMax += 1; }
    const pad = (yMax - yMin) * 0.08;
    const yTicks = niceTicks(yMin - pad, yMax + pad, 5);
    const lo = Math.min(yMin - pad, yTicks[0] ?? yMin);
    const hi = Math.max(yMax + pad, yTicks[yTicks.length - 1] ?? yMax);
    const autoXTicks = xTicks ?? niceTicks(xMin, xMax, 6).map((x) => ({ x, label: xFormat(x) }));
    return { xMin, xMax, yMin: lo, yMax: hi, yTicks, xTicks: autoXTicks };
  }, [series, zeroLine, xTicks, xFormat]);

  if (!geo) return <EmptyState>No data to chart.</EmptyState>;

  const plotW = Math.max(20, width - M.left - M.right);
  const plotH = Math.max(20, height - M.top - M.bottom);
  const sx = (v: number) => M.left + ((v - geo.xMin) / (geo.xMax - geo.xMin)) * plotW;
  const sy = (v: number) => M.top + (1 - (v - geo.yMin) / (geo.yMax - geo.yMin)) * plotH;
  const path = (pts: XyPoint[]) =>
    pts
      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
      .map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.x).toFixed(1)} ${sy(p.y).toFixed(1)}`)
      .join("");

  return (
    <div ref={wrap} className="xyc">
      <svg className="xyc__svg" role="img" aria-label={ariaLabel} viewBox={`0 0 ${width} ${height}`} height={height}>
        {geo.yTicks.map((v) => (
          <g key={v}>
            <line className="xyc__grid" x1={M.left} x2={M.left + plotW} y1={sy(v)} y2={sy(v)} />
            <text className="xyc__axis-text" x={M.left + plotW + 6} y={sy(v)} dominantBaseline="middle">
              {yFormat(v)}
            </text>
          </g>
        ))}
        {zeroLine && geo.yMin <= 0 && geo.yMax >= 0 && (
          <line className="xyc__zero" x1={M.left} x2={M.left + plotW} y1={sy(0)} y2={sy(0)} />
        )}
        {refX && refX.x >= geo.xMin && refX.x <= geo.xMax && (
          <g>
            <line className="xyc__spot" x1={sx(refX.x)} x2={sx(refX.x)} y1={M.top} y2={M.top + plotH} />
            {refX.label && (
              <text className="xyc__axis-text" x={sx(refX.x) + 4} y={M.top + 10}>
                {refX.label}
              </text>
            )}
          </g>
        )}
        {geo.xTicks.map((t, idx) => (
          <text key={`${t.x}-${idx}`} className="xyc__axis-text" x={sx(t.x)} y={height - 6} textAnchor="middle">
            {t.label}
          </text>
        ))}
        {series.map((s) => (
          <g key={s.label}>
            <path
              data-testid="xyc-line"
              className={`xyc__line xyc__line--${s.tone}${s.dashed ? " xyc__line--dashed" : ""}`}
              d={path(s.points)}
            />
            {s.dots &&
              s.points.map((p, i) => (
                <circle key={i} className={`xyc__dot xyc__dot--${s.tone}`} cx={sx(p.x)} cy={sy(p.y)} r={3}>
                  <title>{`${s.label}: ${p.label ?? xFormat(p.x)} = ${yFormat(p.y)}`}</title>
                </circle>
              ))}
          </g>
        ))}
      </svg>
      <div className="xyc__legend">
        {series.map((s) => (
          <span key={s.label}>
            <span className={`xyc__swatch xyc__swatch--${s.tone}`} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}
