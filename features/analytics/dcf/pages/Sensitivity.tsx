import { useMemo, useState } from "react";
import { useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  LoadingRows,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
} from "@shared/ui";
import { fmtPct1, fmtPrice, projectDcf, sensitivityMatrix } from "../dcfMath";
import type { SavedDcfModel, SensitivityColAxis, SensitivityGrid } from "../types";
import { resolveActiveAssumptions, useDcfData } from "../useDcfData";
import "../dcf.css";

function axisRange(center: number, step: number, count = 5, min?: number): number[] {
  const half = Math.floor(count / 2);
  const vals: number[] = [];
  for (let i = -half; i <= half; i++) {
    let v = Number((center + i * step).toFixed(2));
    if (min !== undefined) v = Math.max(min, v);
    vals.push(v);
  }
  return vals;
}

function cellToneClass(
  price: number | null,
  currentPrice: number | null | undefined,
  isCenter: boolean,
): string {
  if (isCenter) return "rs-diag";
  if (price === null || !currentPrice || currentPrice <= 0) return "";
  const pct = ((price - currentPrice) / currentPrice) * 100;
  if (pct >= 15) return "rs-hi";
  if (pct <= -15) return "rs-lo";
  return "";
}

function MatrixTable({
  title,
  grid,
  rowLabel,
  colFormat,
  rowFormat,
  currentPrice,
}: {
  title: string;
  grid: SensitivityGrid;
  rowLabel: string;
  rowFormat: (v: number) => string;
  colFormat: (v: number) => string;
  currentPrice: number | null | undefined;
}) {
  const midR = Math.floor(grid.rowValues.length / 2);
  const midC = Math.floor(grid.colValues.length / 2);

  return (
    <div className="rs-card">
      <h3 className="rs-card__title">{title}</h3>
      <table className="rs-matrix" aria-label={title}>
        <thead>
          <tr>
            <th>{rowLabel}</th>
            {grid.colValues.map((cv, ci) => (
              <th key={ci}>{colFormat(cv)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.rowValues.map((rv, ri) => (
            <tr key={ri}>
              <td>{rowFormat(rv)}</td>
              {grid.colValues.map((_cv, ci) => {
                const val = grid.cells[ri]?.[ci] ?? null;
                const cls = cellToneClass(val, currentPrice, ri === midR && ci === midC);
                return (
                  <td key={ci} className={cls}>
                    {fmtPrice(val)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface FlatGridRow {
  rowVal: string;
  [col: string]: string;
}

export default function Sensitivity({ ticker, options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const data = useDcfData(ticker);
  const modelsRes = useApi<{ models: SavedDcfModel[] }>(
    `/api/dcf/models?symbol=${encodeURIComponent(data.symbol)}`,
  );
  const selectedSaved = useMemo(
    () => (options["model"] ? modelsRes.data?.models.find((m) => m.modelId === options["model"]) : undefined),
    [options, modelsRes.data],
  );

  const [stepSize, setStepSize] = useState<number>(1.0);
  const [altColAxis, setAltColAxis] = useState<SensitivityColAxis>("exitMultiple");

  const active = useMemo(
    () => resolveActiveAssumptions(data.seeded, selectedSaved, options, data.livePrice),
    [data.seeded, selectedSaved, options, data.livePrice],
  );

  const waccVals = useMemo(() => axisRange(active.waccPct, stepSize, 5, 1.5), [active.waccPct, stepSize]);
  const tgVals = useMemo(() => axisRange(active.terminalGrowthPct, 0.5, 5, 0), [active.terminalGrowthPct]);
  const revGrowthVals = useMemo(() => axisRange(active.revenueGrowthPct, stepSize * 2, 5, -20), [active.revenueGrowthPct, stepSize]);
  const altColVals = useMemo(
    () =>
      altColAxis === "exitMultiple"
        ? axisRange(active.exitEvEbitdaMultiple, 2.0, 5, 2)
        : axisRange(active.ebitMarginPct, 2.5, 5, 1),
    [altColAxis, active.exitEvEbitdaMultiple, active.ebitMarginPct],
  );

  const gordonGrid = useMemo(
    () => sensitivityMatrix(active, "wacc", waccVals, "tg", tgVals),
    [active, waccVals, tgVals],
  );

  const altGrid = useMemo(
    () => sensitivityMatrix(active, "revGrowth", revGrowthVals, altColAxis, altColVals),
    [active, revGrowthVals, altColAxis, altColVals],
  );

  const curveSeries = useMemo(() => {
    const xs = axisRange(active.waccPct, 0.75, 9, 2.0);
    return [
      {
        label: "Gordon Growth ($)",
        tone: "primary" as const,
        dots: true,
        points: xs
          .map((w) => ({ x: w, y: projectDcf({ ...active, waccPct: w }).pricePerShareGordon }))
          .filter((p): p is { x: number; y: number } => p.y !== null && Number.isFinite(p.y)),
      },
      {
        label: "Exit EV/EBITDA ($)",
        tone: "secondary" as const,
        dots: true,
        points: xs
          .map((w) => ({ x: w, y: projectDcf({ ...active, waccPct: w }).pricePerShareExit }))
          .filter((p): p is { x: number; y: number } => p.y !== null && Number.isFinite(p.y)),
      },
    ];
  }, [active]);

  const exportRows = useMemo<FlatGridRow[]>(() => {
    return gordonGrid.rowValues.map((rv, ri) => {
      const rec: FlatGridRow = { rowVal: `${rv.toFixed(2)}%` };
      gordonGrid.colValues.forEach((cv, ci) => {
        const val = gordonGrid.cells[ri]?.[ci] ?? null;
        rec[`c${ci}`] = val !== null ? val.toFixed(2) : "";
        void cv;
      });
      return rec;
    });
  }, [gordonGrid]);

  const exportCols = useMemo<Column<FlatGridRow>[]>(() => {
    return [
      { key: "rowVal", header: "WACC \\ TG", render: (r) => r.rowVal, csvValue: (r) => r.rowVal },
      ...gordonGrid.colValues.map((cv, ci): Column<FlatGridRow> => ({
        key: `c${ci}`,
        header: `${cv.toFixed(2)}%`,
        numeric: true,
        render: (r) => (r[`c${ci}`] ? `$${r[`c${ci}`]}` : "n/a"),
        csvValue: (r) => r[`c${ci}`] ?? "",
      })),
    ];
  }, [gordonGrid.colValues]);

  useWindowStatus({
    source: `DCF sensitivity (${active.years}Y)`,
    rows: gordonGrid.rowValues.length * gordonGrid.colValues.length,
    updatedAt: data.fa?.builtAt ?? null,
    stale: false,
  });

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">DCF Sensitivity — {data.symbol}</h2>
          <span className="rs-head__sub">
            Base Price: {fmtPrice(active.currentPrice)} · WACC: {fmtPct1(active.waccPct)} · Rev CAGR: {fmtPct1(active.revenueGrowthPct)} · TG: {fmtPct1(active.terminalGrowthPct)}
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Back to Model</Button>
          <Button onClick={() => setSubpage("FIELD")}>Football Field</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="WACC step size">
          <span className="rs-group__label">WACC Step</span>
          {[0.5, 1.0, 1.5].map((s) => (
            <Button key={s} className={stepSize === s ? "rs-on" : ""} onClick={() => setStepSize(s)}>
              {s.toFixed(1)}%
            </Button>
          ))}
        </div>
        <div className="rs-group" role="group" aria-label="Second matrix column axis">
          <span className="rs-group__label">2nd Matrix Columns</span>
          <Button className={altColAxis === "exitMultiple" ? "rs-on" : ""} onClick={() => setAltColAxis("exitMultiple")}>
            Exit EV/EBITDA
          </Button>
          <Button className={altColAxis === "ebitMargin" ? "rs-on" : ""} onClick={() => setAltColAxis("ebitMargin")}>
            EBIT Margin
          </Button>
        </div>
      </div>

      {data.loading ? (
        <LoadingRows rows={6} />
      ) : (
        <>
          <div className="rs-grid2">
            <MatrixTable
              title="WACC vs Terminal Growth (Gordon Growth $)"
              grid={gordonGrid}
              rowLabel="WACC \ TG"
              rowFormat={(v) => `${v.toFixed(2)}%`}
              colFormat={(v) => `${v.toFixed(2)}%`}
              currentPrice={active.currentPrice}
            />
            <MatrixTable
              title={
                altColAxis === "exitMultiple"
                  ? "Rev Growth vs Exit EV/EBITDA ($)"
                  : "Rev Growth vs EBIT Margin (Blended $)"
              }
              grid={altGrid}
              rowLabel={altColAxis === "exitMultiple" ? "Rev CAGR \\ Exit" : "Rev CAGR \\ EBIT"}
              rowFormat={(v) => `${v.toFixed(1)}%`}
              colFormat={(v) => (altColAxis === "exitMultiple" ? `${v.toFixed(1)}x` : `${v.toFixed(1)}%`)}
              currentPrice={active.currentPrice}
            />
          </div>

          <p className="rs-note">
            Highlighted cells: accent indicates ≥15% upside vs live price, down tone indicates ≥15% downside, muted indicates base case.
          </p>

          <div className="rs-card">
            <h3 className="rs-card__title">Implied Share Price vs WACC</h3>
            <XyChart
              series={curveSeries}
              height={240}
              xFormat={(x) => `${x.toFixed(1)}%`}
              yFormat={(y) => `$${y.toFixed(0)}`}
              refX={{ x: active.waccPct, label: `WACC ${active.waccPct.toFixed(1)}%` }}
              ariaLabel={`Implied share price sensitivity to WACC for ${data.symbol}`}
            />
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Exportable WACC vs Terminal Growth Grid</h3>
            <DataTable
              label="WACC vs Terminal Growth table"
              columns={exportCols}
              rows={exportRows}
              rowKey={(r) => r.rowVal}
              exportCsv={`dcf-sensitivity-${data.symbol}`}
            />
          </div>
        </>
      )}
    </div>
  );
}
