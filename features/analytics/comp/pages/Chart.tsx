import { useMemo } from "react";
import { useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { Button, EmptyState, LoadingRows, useSetOptions, useSetSubpage, useWindowStatus, XyChart } from "@shared/ui";
import type { CompGroup } from "../types";
import { PRESET_GROUPS } from "../compMath";
import { useCompData } from "../useCompData";

const AXES = [
  { id: "evs_growth", label: "EV/Sales vs Rev Growth %", xLabel: "Rev YoY %", yLabel: "EV/Sales" },
  { id: "pe_opm", label: "P/E vs Operating Margin %", xLabel: "Op Margin %", yLabel: "P/E" },
  { id: "eve_fcfm", label: "EV/EBIT vs FCF Margin %", xLabel: "FCF Margin %", yLabel: "EV/EBIT" },
] as const;

type AxisId = (typeof AXES)[number]["id"];

export default function Chart({ ticker, options }: FeaturePageProps) {
  const axis: AxisId = AXES.find((a) => a.id === options["axis"])?.id ?? "evs_growth";
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const groupsRes = useApi<{ groups: CompGroup[] }>("/api/comp/groups");

  const symbols = useMemo(() => {
    if (options["peers"]) {
      return [...new Set(options["peers"].split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, 12);
    }
    const g = options["group"]
      ? groupsRes.data?.groups.find((x) => x.name.toLowerCase() === options["group"]!.toLowerCase())
      : undefined;
    if (g) return g.symbols;
    const preset = options["preset"] && Object.hasOwn(PRESET_GROUPS, options["preset"]) ? options["preset"] : "AI & Semis";
    const base = [...(PRESET_GROUPS[preset] ?? PRESET_GROUPS["AI & Semis"]!)];
    if (ticker && !base.includes(ticker.toUpperCase())) return [ticker.toUpperCase(), ...base];
    return base;
  }, [options, groupsRes.data, ticker]);

  const { rows, loading } = useCompData(symbols);

  const points = useMemo(() => {
    return rows
      .map((r) => {
        if (axis === "evs_growth") {
          return r.revGrowth !== null && r.evSales !== null
            ? { x: r.revGrowth * 100, y: r.evSales, label: r.symbol }
            : null;
        }
        if (axis === "pe_opm") {
          return r.opMargin !== null && r.pe !== null ? { x: r.opMargin * 100, y: r.pe, label: r.symbol } : null;
        }
        return r.fcfMargin !== null && r.evEbit !== null ? { x: r.fcfMargin * 100, y: r.evEbit, label: r.symbol } : null;
      })
      .filter((p): p is { x: number; y: number; label: string } => p !== null)
      .sort((a, b) => a.x - b.x);
  }, [rows, axis]);

  useWindowStatus({
    source: "Comps valuation scatter",
    rows: points.length,
    updatedAt: null,
    stale: false,
  });

  const activeMeta = AXES.find((a) => a.id === axis)!;

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Comps Valuation Chart — {activeMeta.label}</h2>
        <Button onClick={() => setSubpage("")}>Back to Table</Button>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Axes">
          <span className="rs-group__label">Compare</span>
          {AXES.map((a) => (
            <Button key={a.id} className={axis === a.id ? "rs-on" : ""} onClick={() => setOptions({ axis: a.id })}>
              {a.label}
            </Button>
          ))}
        </div>
      </div>

      {loading && points.length === 0 ? (
        <LoadingRows rows={6} />
      ) : points.length < 2 ? (
        <EmptyState>Need at least two peers with both SEC financials and live prices to plot this chart.</EmptyState>
      ) : (
        <>
          <XyChart
            series={[{ label: activeMeta.label, points, tone: "primary", dots: true }]}
            xFormat={(x) => `${x.toFixed(0)}%`}
            yFormat={(y) => `${y.toFixed(1)}x`}
            ariaLabel={activeMeta.label}
          />
          <div className="rs-strip">
            {points.map((p) => (
              <div key={p.label} className="rs-cell">
                <span className="rs-cell__label">{p.label}</span>
                <span className="rs-cell__value">
                  {p.x.toFixed(1)}% / {p.y.toFixed(1)}x
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
