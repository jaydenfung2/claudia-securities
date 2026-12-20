import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { EmptyState } from "./EmptyState";
import "./priceChart.css";

export interface ChartSeries {
  label: string;
  points: { date: string; value: number }[];
  tone: "primary" | "secondary" | "muted";
  dashed?: boolean;
}
export interface ChartMarker {
  date: string;
  value: number;
  kind: "buy" | "sell";
  label: string;
}
export interface ChartHorizontalLine {
  value: number;
  label: string;
  tone?: "accent" | "up" | "down" | "muted";
}
export interface ChartBand {
  label?: string;
  upper: { date: string; value: number }[];
  lower: { date: string; value: number }[];
}
export interface PriceChartProps {
  series: ChartSeries[];
  volume?: { date: string; value: number }[];
  markers?: ChartMarker[];
  horizontalLines?: ChartHorizontalLine[];
  bands?: ChartBand[];
  logScale?: boolean;
  height?: number;
  valueFormat?: (n: number) => string;
  ariaLabel: string;
}

const M = { top: 8, right: 56, bottom: 22, left: 8 };
const DAY = 86_400_000;
const t = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** About `count` round tick values covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / Math.max(1, count - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

/** Date axis ticks: days, months or years depending on the span. */
export function dateTicks(min: number, max: number): { time: number; label: string }[] {
  const span = (max - min) / DAY;
  const out: { time: number; label: string }[] = [];
  if (span <= 45) {
    const step = span <= 10 ? 1 : span <= 21 ? 3 : 7;
    for (let x = min; x <= max; x += step * DAY) {
      const d = new Date(x);
      out.push({ time: x, label: `${d.getUTCDate()} ${MON[d.getUTCMonth()]}` });
    }
    return out;
  }
  const years = span / 365;
  if (years <= 3) {
    const step = span <= 100 ? 1 : span <= 200 ? 2 : span <= 400 ? 3 : 6;
    const d0 = new Date(min);
    let y = d0.getUTCFullYear();
    let m = d0.getUTCMonth() + 1;
    if (m > 11) { m = 0; y++; }
    for (; ; m += step) {
      if (m > 11) { y += Math.floor(m / 12); m %= 12; }
      const x = Date.UTC(y, m, 1);
      if (x > max) break;
      out.push({ time: x, label: m === 0 ? String(y) : `${MON[m]}${years > 1 ? ` ${String(y).slice(2)}` : ""}` });
    }
    return out;
  }
  const step = [1, 2, 5, 10, 20].find((s) => years / s <= 7) ?? 20;
  const y0 = new Date(min).getUTCFullYear();
  for (let y = Math.ceil((y0 + 1) / step) * step; Date.UTC(y, 0, 1) <= max; y += step) {
    out.push({ time: Date.UTC(y, 0, 1), label: String(y) });
  }
  return out;
}

/** Index of the last point with date <= `date`, or -1. */
function lastAtOrBefore(points: { date: string }[], date: string): number {
  let lo = 0;
  let hi = points.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((points[mid]?.date ?? "") <= date) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

const defaultFormat = (n: number): string => n.toLocaleString("en-AU", { maximumFractionDigits: 2 });

/** Dependency-free responsive SVG price chart. Colours come from theme CSS variables. */
export function PriceChart({
  series,
  volume,
  markers,
  horizontalLines,
  bands,
  logScale = false,
  height = 320,
  valueFormat = defaultFormat,
  ariaLabel,
}: PriceChartProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number | null>(null); // index into the primary date list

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

  const lead = series.find((s) => s.points.length > 0);
  const geo = useMemo(() => {
    if (!lead) return null;
    let tMin = Infinity, tMax = -Infinity, lo = Infinity, hi = -Infinity;
    const visit = (v: number) => {
      if (!Number.isFinite(v)) return;
      if (logScale && v <= 0) return;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    };
    for (const s of series) {
      for (const p of s.points) {
        const x = t(p.date);
        if (x < tMin) tMin = x;
        if (x > tMax) tMax = x;
        visit(p.value);
      }
    }
    for (const b of bands ?? []) {
      for (const p of b.upper) visit(p.value);
      for (const p of b.lower) visit(p.value);
    }
    for (const hl of horizontalLines ?? []) visit(hl.value);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
    if (logScale) {
      if (lo === hi) { lo *= 0.9; hi *= 1.1; }
      const ticks = niceTicks(lo, hi, 5).filter((v) => v > 0);
      const yMin = Math.min(lo * 0.97, ticks[0] ?? lo);
      const yMax = Math.max(hi * 1.03, ticks[ticks.length - 1] ?? hi);
      return { tMin, tMax: tMax === tMin ? tMin + DAY : tMax, yMin, yMax, ticks, useLog: true };
    }
    if (lo === hi) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.05;
    const ticks = niceTicks(lo - pad, hi + pad);
    const yMin = Math.min(lo - pad, ticks[0] ?? lo);
    const yMax = Math.max(hi + pad, ticks[ticks.length - 1] ?? hi);
    return { tMin, tMax: tMax === tMin ? tMin + DAY : tMax, yMin, yMax, ticks, useLog: false };
  }, [series, bands, horizontalLines, logScale, lead]);

  if (!lead || !geo) return <EmptyState>No price data to chart.</EmptyState>;

  const plotW = Math.max(10, width - M.left - M.right);
  const plotH = height - M.top - M.bottom;
  const x = (date: string) => M.left + ((t(date) - geo.tMin) / (geo.tMax - geo.tMin)) * plotW;
  const y = (v: number) => {
    if (geo.useLog) {
      const lMin = Math.log(Math.max(1e-9, geo.yMin));
      const lMax = Math.log(Math.max(1e-9, geo.yMax));
      const lv = Math.log(Math.max(1e-9, v));
      return M.top + (1 - (lv - lMin) / Math.max(1e-9, lMax - lMin)) * plotH;
    }
    return M.top + (1 - (v - geo.yMin) / (geo.yMax - geo.yMin)) * plotH;
  };
  const path = (pts: { date: string; value: number }[]) =>
    pts
      .filter((p) => Number.isFinite(p.value) && (!geo.useLog || p.value > 0))
      .map((p, i) => `${i === 0 ? "M" : "L"}${x(p.date).toFixed(1)} ${y(p.value).toFixed(1)}`)
      .join("");
  const bandPath = (b: ChartBand) => {
    const up = b.upper.filter((p) => Number.isFinite(p.value) && (!geo.useLog || p.value > 0));
    const low = b.lower.filter((p) => Number.isFinite(p.value) && (!geo.useLog || p.value > 0));
    if (up.length === 0 || low.length === 0) return "";
    const topSeg = up.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.date).toFixed(1)} ${y(p.value).toFixed(1)}`).join("");
    const botSeg = [...low].reverse().map((p) => `L${x(p.date).toFixed(1)} ${y(p.value).toFixed(1)}`).join("");
    return `${topSeg}${botSeg}Z`;
  };

  const maxVol = volume ? Math.max(0, ...volume.map((v) => v.value)) : 0;
  const volBand = plotH / 5;
  const barW = volume && volume.length > 0 ? Math.max(1, Math.min(12, (plotW / volume.length) * 0.7)) : 1;

  const move = (to: number) => setHover(Math.max(0, Math.min(lead.points.length - 1, to)));
  const onPointer = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / (rect.width || width)) * width;
    const target = geo.tMin + ((px - M.left) / plotW) * (geo.tMax - geo.tMin);
    let best = 0, bestD = Infinity;
    let lo = 0, hi = lead.points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (t(lead.points[mid]?.date ?? "") < target) lo = mid + 1; else hi = mid;
    }
    for (const i of [lo - 1, lo]) {
      const p = lead.points[i];
      if (p && Math.abs(t(p.date) - target) < bestD) { bestD = Math.abs(t(p.date) - target); best = i; }
    }
    setHover(best);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const last = lead.points.length - 1;
    if (e.key === "ArrowLeft") { e.preventDefault(); move(hover === null ? last : hover - 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); move(hover === null ? last : hover + 1); }
    else if (e.key === "Escape") setHover(null);
  };

  const hp = hover !== null ? lead.points[hover] : undefined;
  const hx = hp ? x(hp.date) : 0;
  const readout = hp
    ? {
        date: hp.date,
        rows: series
          .map((s) => {
            const i = lastAtOrBefore(s.points, hp.date);
            const p = s.points[i];
            return p ? { label: s.label, tone: s.tone, value: p.value, date: p.date } : null;
          })
          .filter((r): r is NonNullable<typeof r> => r !== null),
        vol: volume?.find((v) => v.date === hp.date)?.value,
      }
    : null;

  return (
    <div ref={wrap} className="pc" tabIndex={0} onKeyDown={onKey} onBlur={() => setHover(null)}>
      <svg
        className="pc__svg"
        role="img"
        aria-label={ariaLabel}
        viewBox={`0 0 ${width} ${height}`}
        height={height}
        onPointerMove={onPointer}
        onPointerLeave={() => setHover(null)}
      >
        {geo.ticks.map((v) => (
          <g key={v}>
            <line className="pc__grid" x1={M.left} x2={M.left + plotW} y1={y(v)} y2={y(v)} />
            <text className="pc__axis-text" x={M.left + plotW + 6} y={y(v)} dominantBaseline="middle">
              {valueFormat(v)}
            </text>
          </g>
        ))}
        {dateTicks(geo.tMin, geo.tMax).map((d) => (
          <text
            key={d.time}
            className="pc__axis-text"
            x={M.left + ((d.time - geo.tMin) / (geo.tMax - geo.tMin)) * plotW}
            y={height - 6}
            textAnchor="middle"
          >
            {d.label}
          </text>
        ))}
        {volume && maxVol > 0 && (
          <g data-testid="pc-volume">
            {volume.map((v) => {
              const h = (v.value / maxVol) * volBand;
              return <rect key={v.date} className="pc__vol" x={x(v.date) - barW / 2} y={M.top + plotH - h} width={barW} height={h} />;
            })}
          </g>
        )}
        {bands?.map((b, i) => {
          const d = bandPath(b);
          return d ? <path key={b.label ?? i} data-testid="pc-band" className="pc__band" d={d} /> : null;
        })}
        {horizontalLines?.map((hl, i) => {
          if (geo.useLog && hl.value <= 0) return null;
          const hy = y(hl.value);
          const tone = hl.tone ?? "accent";
          return (
            <g key={`${hl.label}-${i}`} data-testid="pc-hline">
              <line className={`pc__hline pc__hline--${tone}`} x1={M.left} x2={M.left + plotW} y1={hy} y2={hy} />
              <text className={`pc__hline-text pc__hline-text--${tone}`} x={M.left + 4} y={hy - 3}>
                {hl.label} ({valueFormat(hl.value)})
              </text>
            </g>
          );
        })}
        {series.map((s) => (
          <path
            key={s.label}
            data-testid="pc-line"
            className={`pc__line pc__line--${s.tone}${s.dashed ? " pc__line--dashed" : ""}`}
            d={path(s.points)}
          />
        ))}
        {markers?.map((m, i) => {
          const cx = x(m.date);
          const cy = y(m.value);
          const d = m.kind === "buy"
            ? `M${cx} ${cy - 7}L${cx + 5.5} ${cy + 3.5}L${cx - 5.5} ${cy + 3.5}Z`
            : `M${cx} ${cy + 7}L${cx + 5.5} ${cy - 3.5}L${cx - 5.5} ${cy - 3.5}Z`;
          return (
            <path key={i} data-testid="pc-marker" className={`pc__marker pc__marker--${m.kind}`} d={d}>
              <title>{m.label}</title>
            </path>
          );
        })}
        {readout && (
          <g>
            <line className="pc__cross" x1={hx} x2={hx} y1={M.top} y2={M.top + plotH} />
            {readout.rows.map((r) => (
              <circle key={r.label} className={`pc__dot--${r.tone}`} cx={x(r.date)} cy={y(r.value)} r={3} />
            ))}
          </g>
        )}
      </svg>
      {readout && (
        <div className="pc__readout" role="status" style={hx < width / 2 ? { right: M.right + 8, left: "auto" } : undefined}>
          <div className="pc__readout-date">{readout.date}</div>
          {readout.rows.map((r) => (
            <div key={r.label} className="pc__readout-row">
              <span><span className={`pc__swatch pc__swatch--${r.tone}`} />{r.label}</span>
              <span>{valueFormat(r.value)}</span>
            </div>
          ))}
          {readout.vol !== undefined && (
            <div className="pc__readout-row"><span>Volume</span><span>{readout.vol.toLocaleString("en-AU")}</span></div>
          )}
        </div>
      )}
    </div>
  );
}
