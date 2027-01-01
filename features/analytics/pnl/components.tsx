import { formatMoney } from "@shared/format";
import { useThemeColours } from "@shared/theme";
import { Button, DateRangeInputs } from "@shared/ui";
import { PNL_WINDOW_LABELS, PNL_WINDOWS, type PnlWindow } from "./pnlMath";
import "./pnl.css";

export type HoldingFilterMode = "all" | "active" | "closed";

export function WindowSelector({
  value,
  fromDate,
  toDate,
  customFrom,
  customTo,
  onChange,
  onCustomChange,
}: {
  value: PnlWindow;
  fromDate?: string | null;
  toDate?: string | null;
  customFrom?: string;
  customTo?: string;
  onChange: (w: PnlWindow) => void;
  onCustomChange?: (from: string, to: string) => void;
}) {
  return (
    <>
      <div className="rs-group" role="group" aria-label="P&L Window">
        <span className="rs-group__label">Window</span>
        {PNL_WINDOWS.map((w) => (
          <Button
            key={w}
            className={value === w ? "rs-on" : "rs-off"}
            aria-pressed={value === w}
            title={w === "SI" ? "Since inception (first trade)" : w}
            onClick={() => onChange(w)}
          >
            {PNL_WINDOW_LABELS[w]}
          </Button>
        ))}
      </div>
      {onCustomChange && (
        <DateRangeInputs
          label="Dates"
          ariaLabelPrefix="P&L"
          from={customFrom || fromDate || ""}
          to={customTo || toDate || ""}
          active={value === "CUSTOM"}
          onChange={onCustomChange}
          onClear={() => onChange("1M")}
        />
      )}
    </>
  );
}

export function HoldingFilter({
  value,
  closedCount,
  onChange,
}: {
  value: HoldingFilterMode;
  closedCount: number;
  onChange: (next: HoldingFilterMode) => void;
}) {
  if (closedCount === 0) return null;
  const opts: readonly [HoldingFilterMode, string][] = [
    ["all", `All`],
    ["active", "Open"],
    ["closed", `Closed (${closedCount})`],
  ];
  return (
    <div className="rs-group" role="group" aria-label="Holding status filter">
      <span className="rs-group__label">Holdings</span>
      {opts.map(([key, label]) => (
        <Button
          key={key}
          className={value === key ? "rs-on" : "rs-off"}
          aria-pressed={value === key}
          onClick={() => onChange(key)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}

export function fmtSignedGbp(v: number) {
  const txt = formatMoney(v, "GBP");
  if (Math.abs(v) < 0.005) return <span className="rs-muted">{txt}</span>;
  return <span className={v > 0 ? "rs-up" : "rs-down"}>{v > 0 ? `+${txt}` : txt}</span>;
}

export interface DivergingBarDatum {
  label: string;
  value: number;
}

/** Horizontal diverging bar chart rendered strictly with useThemeColours(). */
export function DivergingBarChart({
  title,
  source,
  data,
  unit = "GBP",
}: {
  title: string;
  source: string;
  data: readonly DivergingBarDatum[];
  unit?: string;
}) {
  const c = useThemeColours();
  if (data.length === 0) return null;

  const maxAbs = Math.max(...data.map((d) => Math.abs(d.value)), 1);
  const labelW = 110;
  const valW = 110;
  const barAreaW = 360;
  const rowH = 22;
  const totalW = labelW + barAreaW + valW;
  const totalH = data.length * rowH + 14;
  const midX = labelW + barAreaW / 2;

  return (
    <div className="pnl-chart-box">
      <div className="pnl-chart-head">
        <h3 className="pnl-chart-title">{title}</h3>
        <span className="pnl-chart-source">{unit} · {source}</span>
      </div>
      <svg className="pnl-svg" viewBox={`0 0 ${totalW} ${totalH}`} height={totalH} role="img" aria-label={title}>
        <line x1={midX} x2={midX} y1={2} y2={totalH - 6} stroke={c.border} strokeWidth={1} />
        {data.map((d, idx) => {
          const y = idx * rowH + 6;
          const barW = Math.max(1, (Math.abs(d.value) / maxAbs) * (barAreaW / 2 - 4));
          const x = d.value >= 0 ? midX : midX - barW;
          const fill = d.value >= 0 ? c.up : c.down;
          const sign = d.value > 0 ? "+" : "";
          return (
            <g key={`${d.label}-${idx}`}>
              <text x={labelW - 8} y={y + 11} textAnchor="end" fontSize={11} fill={c.text} fontWeight="bold">
                {d.label.length > 14 ? `${d.label.slice(0, 13)}…` : d.label}
              </text>
              <rect x={x} y={y + 2} width={barW} height={12} fill={fill} rx={1}>
                <title>{`${d.label}: ${sign}${formatMoney(d.value, unit)}`}</title>
              </rect>
              <text
                x={labelW + barAreaW + 8}
                y={y + 11}
                fontSize={11}
                fill={d.value >= 0 ? c.up : c.down}
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {`${sign}${formatMoney(d.value, unit)}`}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export interface GroupedDecompDatum {
  label: string;
  local: number;
  fx: number;
  cross: number;
  total: number;
}

/** Grouped horizontal SVG chart comparing Local vs FX vs Cross GBP P&L using useThemeColours(). */
export function DecompGroupedChart({
  title,
  source,
  data,
}: {
  title: string;
  source: string;
  data: readonly GroupedDecompDatum[];
}) {
  const c = useThemeColours();
  if (data.length === 0) return null;

  const maxAbs = Math.max(
    ...data.flatMap((d) => [Math.abs(d.local), Math.abs(d.fx), Math.abs(d.cross), Math.abs(d.total)]),
    1,
  );
  const labelW = 84;
  const valW = 104;
  const plotW = 392;
  const rowH = 38;
  const totalW = labelW + plotW + valW;
  const totalH = data.length * rowH + 14;
  const midX = labelW + plotW / 2;

  const drawBar = (val: number, y: number, color: string, name: string, label: string) => {
    const w = Math.max(Math.abs(val) > 0.001 ? 1.5 : 0, (Math.abs(val) / maxAbs) * (plotW / 2 - 4));
    const x = val >= 0 ? midX : midX - w;
    return (
      <rect x={x} y={y} width={w} height={7} fill={color} rx={1}>
        <title>{`${label} ${name}: ${val > 0 ? "+" : ""}${formatMoney(val, "GBP")}`}</title>
      </rect>
    );
  };

  return (
    <div className="pnl-chart-box">
      <div className="pnl-chart-head">
        <h3 className="pnl-chart-title">{title}</h3>
        <span className="pnl-chart-source">GBP · {source}</span>
      </div>
      <svg className="pnl-svg" viewBox={`0 0 ${totalW} ${totalH}`} height={totalH} role="img" aria-label={title}>
        <line x1={midX} x2={midX} y1={2} y2={totalH - 6} stroke={c.border} strokeWidth={1} />
        {data.map((d, idx) => {
          const y = idx * rowH + 6;
          return (
            <g key={d.label}>
              <text x={labelW - 8} y={y + 18} textAnchor="end" fontSize={11} fontWeight="bold" fill={c.text}>
                {d.label}
              </text>
              {drawBar(d.local, y + 2, c.chart1, "Local", d.label)}
              {drawBar(d.fx, y + 11, c.chart3, "FX", d.label)}
              {drawBar(d.cross, y + 20, c.chart4, "Cross", d.label)}
              <text
                x={labelW + plotW + 8}
                y={y + 18}
                fontSize={11}
                fill={d.total >= 0 ? c.up : c.down}
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {`${d.total > 0 ? "+" : ""}${formatMoney(d.total, "GBP")}`}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="pnl-legend">
        <span className="pnl-legend__item">
          <span className="pnl-legend__swatch" style={{ background: c.chart1 }} />
          Local Return P&amp;L
        </span>
        <span className="pnl-legend__item">
          <span className="pnl-legend__swatch" style={{ background: c.chart3 }} />
          FX Translation P&amp;L
        </span>
        <span className="pnl-legend__item">
          <span className="pnl-legend__swatch" style={{ background: c.chart4 }} />
          Cross-Term (ΔP × ΔFX)
        </span>
      </div>
    </div>
  );
}
