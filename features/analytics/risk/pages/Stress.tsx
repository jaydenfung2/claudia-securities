import { useMemo, useState } from "react";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  NumberField,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
} from "@shared/ui";
import { evaluateStress, STRESS_SCENARIOS } from "../riskMath";
import type { StressPositionResult, StressResult, StressScenario } from "../types";
import { fmtGbp, fmtPct, useRiskData } from "../useRiskData";

export default function Stress() {
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();
  const data = useRiskData();

  const [selectedId, setSelectedId] = useState<string>(STRESS_SCENARIOS[0]!.id);
  const [customEq, setCustomEq] = useState("-15");
  const [customTech, setCustomTech] = useState("-25");
  const [customFx, setCustomFx] = useState("-5");
  const [customRates, setCustomRates] = useState("100");

  const presetResults: StressResult[] = useMemo(
    () => STRESS_SCENARIOS.map((s) => evaluateStress(data.positions, s)),
    [data.positions],
  );

  const customScenario: StressScenario = useMemo(
    () => ({
      id: "custom",
      name: "Custom Shock",
      description: `Equities ${customEq || "0"}%, tech ${customTech || "0"}%, USD/GBP ${customFx || "0"}%, rates ${customRates || "0"}bps.`,
      equityShockPct: Number.isFinite(Number(customEq)) ? Number(customEq) : 0,
      techShockPct: Number.isFinite(Number(customTech)) ? Number(customTech) : 0,
      fxUsdGbpShockPct: Number.isFinite(Number(customFx)) ? Number(customFx) : 0,
      ratesShockBps: Number.isFinite(Number(customRates)) ? Number(customRates) : 0,
    }),
    [customEq, customTech, customFx, customRates],
  );

  const customResult = useMemo(
    () => evaluateStress(data.positions, customScenario),
    [data.positions, customScenario],
  );

  const activeResult = useMemo(() => {
    if (selectedId === "custom") return customResult;
    return presetResults.find((r) => r.scenario.id === selectedId) ?? presetResults[0] ?? customResult;
  }, [selectedId, customResult, presetResults]);

  useWindowStatus({
    source: `Stress tests · ${activeResult.scenario.name}`,
    rows: activeResult.positions.length,
    updatedAt: null,
    stale: false,
  });

  const scenarioCols: Column<StressResult>[] = [
    {
      key: "name",
      header: "Scenario",
      render: (r) => (
        <button type="button" className="rs-link" onClick={() => setSelectedId(r.scenario.id)}>
          <strong>{r.scenario.name}</strong>
        </button>
      ),
      sortValue: (r) => r.scenario.name,
    },
    {
      key: "eq",
      header: "Eq Shock %",
      numeric: true,
      render: (r) => fmtPct(r.scenario.equityShockPct, 0, true),
      sortValue: (r) => r.scenario.equityShockPct,
    },
    {
      key: "fx",
      header: "USD/GBP %",
      numeric: true,
      render: (r) => fmtPct(r.scenario.fxUsdGbpShockPct, 0, true),
      sortValue: (r) => r.scenario.fxUsdGbpShockPct,
    },
    {
      key: "rates",
      header: "Rates bps",
      numeric: true,
      render: (r) => `${r.scenario.ratesShockBps > 0 ? "+" : ""}${r.scenario.ratesShockBps}`,
      sortValue: (r) => r.scenario.ratesShockBps,
    },
    {
      key: "pnl",
      header: "Total P&L GBP",
      numeric: true,
      render: (r) => (
        <span className={r.totalImpactGbp < 0 ? "rs-down" : r.totalImpactGbp > 0 ? "rs-up" : undefined}>
          {fmtGbp(r.totalImpactGbp, true)}
        </span>
      ),
      sortValue: (r) => r.totalImpactGbp,
    },
    {
      key: "pct",
      header: "NAV Impact %",
      numeric: true,
      render: (r) => (
        <span className={r.totalImpactPct < 0 ? "rs-down" : r.totalImpactPct > 0 ? "rs-up" : undefined}>
          {fmtPct(r.totalImpactPct, 2, true)}
        </span>
      ),
      sortValue: (r) => r.totalImpactPct,
    },
  ];

  const posCols: Column<StressPositionResult>[] = [
    {
      key: "symbol",
      header: "Ticker",
      render: (p) => (
        <button type="button" className="rs-link" onClick={() => setActiveTicker(p.symbol)}>
          <strong>{p.symbol}</strong>
        </button>
      ),
      sortValue: (p) => p.symbol,
    },
    { key: "ccy", header: "Ccy", render: (p) => p.currency, sortValue: (p) => p.currency },
    { key: "mv", header: "Mkt Value GBP", numeric: true, render: (p) => fmtGbp(p.marketValueGbp), sortValue: (p) => p.marketValueGbp },
    {
      key: "eq",
      header: "Equity P&L",
      numeric: true,
      render: (p) => (
        <span className={p.equityImpactGbp < 0 ? "rs-down" : p.equityImpactGbp > 0 ? "rs-up" : "rs-muted"}>
          {fmtGbp(p.equityImpactGbp, true)}
        </span>
      ),
      sortValue: (p) => p.equityImpactGbp,
    },
    {
      key: "fx",
      header: "FX P&L",
      numeric: true,
      render: (p) => (
        <span className={p.fxImpactGbp < 0 ? "rs-down" : p.fxImpactGbp > 0 ? "rs-up" : "rs-muted"}>
          {fmtGbp(p.fxImpactGbp, true)}
        </span>
      ),
      sortValue: (p) => p.fxImpactGbp,
    },
    {
      key: "rates",
      header: "Rates P&L",
      numeric: true,
      render: (p) => (
        <span className={p.ratesImpactGbp < 0 ? "rs-down" : p.ratesImpactGbp > 0 ? "rs-up" : "rs-muted"}>
          {fmtGbp(p.ratesImpactGbp, true)}
        </span>
      ),
      sortValue: (p) => p.ratesImpactGbp,
    },
    {
      key: "total",
      header: "Total Impact GBP",
      numeric: true,
      render: (p) => (
        <span className={p.totalImpactGbp < 0 ? "rs-down" : p.totalImpactGbp > 0 ? "rs-up" : undefined}>
          {fmtGbp(p.totalImpactGbp, true)}
        </span>
      ),
      sortValue: (p) => p.totalImpactGbp,
    },
    {
      key: "navPct",
      header: "NAV %",
      numeric: true,
      render: (p) => fmtPct(p.impactPctOfNav, 2, true),
      sortValue: (p) => p.impactPctOfNav,
    },
  ];

  const chartPoints = useMemo(
    () =>
      presetResults.map((r, i) => ({
        x: i + 1,
        y: r.totalImpactPct,
        label: r.scenario.name,
      })),
    [presetResults],
  );

  const chartTicks = useMemo(
    () => presetResults.map((r, i) => ({ x: i + 1, label: r.scenario.name.split(" ")[0] ?? r.scenario.name })),
    [presetResults],
  );

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Stress Tests — {activeResult.scenario.name}</h2>
          <div className="rs-head__sub">{activeResult.scenario.description}</div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Overview</Button>
          <Button onClick={() => setSubpage("LIQ")}>Liquidity</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Preset scenarios">
          <span className="rs-group__label">Scenarios</span>
          {STRESS_SCENARIOS.map((s) => (
            <Button
              key={s.id}
              className={selectedId === s.id ? "rs-on" : ""}
              onClick={() => setSelectedId(s.id)}
            >
              {s.name}
            </Button>
          ))}
          <Button
            className={selectedId === "custom" ? "rs-on" : ""}
            onClick={() => setSelectedId("custom")}
          >
            Custom
          </Button>
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Custom Shock Parameters</h3>
        <div className="rs-controls">
          <NumberField label="Equity shock %" value={customEq} onChange={(v) => { setCustomEq(v); setSelectedId("custom"); }} allowNegative placeholder="-15" />
          <NumberField label="Tech shock %" value={customTech} onChange={(v) => { setCustomTech(v); setSelectedId("custom"); }} allowNegative placeholder="-25" />
          <NumberField label="USD/GBP %" value={customFx} onChange={(v) => { setCustomFx(v); setSelectedId("custom"); }} allowNegative placeholder="-5" />
          <NumberField label="Rates bps" value={customRates} onChange={(v) => { setCustomRates(v); setSelectedId("custom"); }} allowNegative placeholder="100" />
        </div>
      </div>

      {data.loading ? (
        <LoadingRows rows={6} />
      ) : data.error ? (
        <ErrorState message="Could not load portfolio positions." details={data.error} onRetry={data.reloadPositions} />
      ) : data.positions.length === 0 ? (
        <EmptyState>No priced open positions found to stress test.</EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Scenario</span>
              <span className="rs-cell__value">{activeResult.scenario.name}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">NAV (GBP)</span>
              <span className="rs-cell__value">{fmtGbp(activeResult.navGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Total P&amp;L</span>
              <span className={`rs-cell__value ${activeResult.totalImpactGbp < 0 ? "rs-down" : "rs-up"}`}>
                {fmtGbp(activeResult.totalImpactGbp, true)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">NAV Impact</span>
              <span className={`rs-cell__value ${activeResult.totalImpactPct < 0 ? "rs-down" : "rs-up"}`}>
                {fmtPct(activeResult.totalImpactPct, 2, true)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Worst Position</span>
              <span className="rs-cell__value rs-down">
                {activeResult.worstPosition
                  ? `${activeResult.worstPosition.symbol} ${fmtGbp(activeResult.worstPosition.totalImpactGbp, true)}`
                  : "—"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Best Position</span>
              <span className="rs-cell__value rs-up">
                {activeResult.bestPosition
                  ? `${activeResult.bestPosition.symbol} ${fmtGbp(activeResult.bestPosition.totalImpactGbp, true)}`
                  : "—"}
              </span>
            </div>
          </div>

          <div className="rs-grid2">
            <div className="rs-card">
              <h3 className="rs-card__title">Preset Scenario Comparison</h3>
              <DataTable
                label="Stress scenario comparison"
                columns={scenarioCols}
                rows={[...presetResults, customResult]}
                rowKey={(r) => r.scenario.id}
                selectedKey={selectedId}
                onRowClick={(r) => setSelectedId(r.scenario.id)}
                exportCsv="risk-stress-scenarios"
              />
            </div>
            <div className="rs-card">
              <h3 className="rs-card__title">Preset NAV Impact (%)</h3>
              <XyChart
                series={[{ label: "NAV Impact %", points: chartPoints, tone: "down", dots: true }]}
                xTicks={chartTicks}
                yFormat={(y) => `${y.toFixed(0)}%`}
                zeroLine
                height={220}
                ariaLabel="Preset stress scenario NAV impact chart"
              />
            </div>
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Position Breakdown — {activeResult.scenario.name}</h3>
            <DataTable
              label="Per-position stress impact"
              columns={posCols}
              rows={activeResult.positions}
              rowKey={(p) => p.symbol}
              initialSort={{ key: "total", dir: "asc" }}
              exportCsv={`risk-stress-${activeResult.scenario.id}`}
            />
          </div>
        </>
      )}
    </div>
  );
}
