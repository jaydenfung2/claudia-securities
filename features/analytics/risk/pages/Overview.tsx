import { useMemo, useState } from "react";
import { api, errorText } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  Select,
  TextField,
  useOpenCommand,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { computeLiquidity, computePortfolioRisk, evaluateLimits } from "../riskMath";
import {
  ACTUAL_LIMIT_METRICS,
  limitScopeOf,
  partitionRiskLimits,
  RISK_LIMIT_METRICS,
  RISK_LIMIT_PRESETS,
  TESTING_LIMIT_METRICS,
  type LimitMetrics,
  type PositionRiskRow,
  type RiskLimit,
  type RiskLimitMetric,
  type RiskLimitPreset,
  type RiskLimitSeverity,
  type WindowedPerfRow,
} from "../types";
import { fmtGbp, fmtPct, useRiskData } from "../useRiskData";

interface VarTableRow {
  method: string;
  var1dPct: number;
  var1dGbp: number;
  cvar1dPct: number;
  cvar1dGbp: number;
  var10dPct: number;
  var10dGbp: number;
  cvar10dPct: number;
  cvar10dGbp: number;
}

const CONF_OPTIONS = ["95", "99"] as const;
const DAYS_OPTIONS = ["63", "126", "252", "504"] as const;

const ACTUAL_METRIC_OPTIONS: { value: RiskLimitMetric; label: string }[] = ACTUAL_LIMIT_METRICS.map((metric) => ({
  value: metric,
  label: `[${RISK_LIMIT_METRICS[metric].category === "Actual Performance" ? "Perf" : "Structure"}] ${RISK_LIMIT_METRICS[metric].label}`,
}));

const TESTING_METRIC_OPTIONS: { value: RiskLimitMetric; label: string }[] = TESTING_LIMIT_METRICS.map((metric) => ({
  value: metric,
  label: RISK_LIMIT_METRICS[metric].label,
}));

const ACTUAL_PRESETS = RISK_LIMIT_PRESETS.filter((p) => limitScopeOf(p.metric) === "actual");
const TESTING_PRESETS = RISK_LIMIT_PRESETS.filter((p) => limitScopeOf(p.metric) === "testing");

const SEVERITY_OPTIONS: { value: RiskLimitSeverity; label: string }[] = [
  { value: "warn", label: "Warn" },
  { value: "breach", label: "Breach" },
];

export default function Overview({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();
  const openCommand = useOpenCommand();

  const confidence = options["conf"] === "99" ? 99 : 95;
  const parsedDays = Number(options["days"] ?? "252");
  const lookbackDays = Number.isFinite(parsedDays) && parsedDays >= 20 ? Math.round(parsedDays) : 252;

  const data = useRiskData(lookbackDays);

  const summary = useMemo(
    () => computePortfolioRisk(data.positions, data.returnSeries, confidence, data.navGbp),
    [data.positions, data.returnSeries, confidence, data.navGbp],
  );

  const liqRows = useMemo(
    () => computeLiquidity(data.positions, data.adv20BySymbol, data.navGbp),
    [data.positions, data.adv20BySymbol, data.navGbp],
  );

  const maxDaysToLiq = useMemo(() => {
    const vals = liqRows
      .map((r) => r.daysAt10PctAdv)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    return vals.length > 0 ? Math.max(...vals) : null;
  }, [liqRows]);

  const limitMetrics: LimitMetrics = useMemo(
    () => ({
      max_weight_pct: data.positions.length > 0 ? summary.maxWeightPct : null,
      var_95_pct: summary.observations >= 2 ? summary.historical1d95.varPct : null,
      max_drawdown_pct: summary.observations >= 2 ? summary.maxDrawdownPct : null,
      gross_exposure_pct: data.positions.length > 0 ? summary.grossExposurePct : null,
      days_to_liquidate: maxDaysToLiq,
      actual_drawdown_pct: data.actualRisk.currentDrawdownPct,
      actual_max_drawdown_pct: data.actualRisk.maxDrawdownPct,
      actual_vol_pct: data.actualRisk.annualVolPct,
      min_sharpe: data.actualRisk.sharpe,
      min_alpha_pct: data.actualRisk.alphaAnnPct,
      net_exposure_abs_pct: data.positions.length > 0 ? data.structure.netExposureAbsPct : null,
      short_exposure_pct: data.positions.length > 0 ? data.structure.shortExposurePct : null,
      top5_concentration_pct: data.positions.length > 0 ? data.structure.top5ConcentrationPct : null,
      min_cash_pct: data.positions.length > 0 ? data.structure.cashPct : null,
      market_beta_abs: data.factorSnapshot ? Math.abs(data.factorSnapshot.marketBeta) : null,
    }),
    [data.positions.length, data.actualRisk, data.structure, data.factorSnapshot, summary, maxDaysToLiq],
  );

  const breaches = useMemo(
    () => evaluateLimits(data.limits, limitMetrics),
    [data.limits, limitMetrics],
  );

  const [limitName, setLimitName] = useState("");
  const [limitMetric, setLimitMetric] = useState<RiskLimitMetric>("actual_drawdown_pct");
  const [limitThreshold, setLimitThreshold] = useState("10");
  const [limitSeverity, setLimitSeverity] = useState<RiskLimitSeverity>("breach");
  const [limitNote, setLimitNote] = useState("");
  const [formMsg, setFormMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const [testName, setTestName] = useState("");
  const [testMetric, setTestMetric] = useState<RiskLimitMetric>("var_95_pct");
  const [testThreshold, setTestThreshold] = useState("3");
  const [testSeverity, setTestSeverity] = useState<RiskLimitSeverity>("warn");
  const [testNote, setTestNote] = useState("");
  const [testMsg, setTestMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const { actual: actualLimits, testing: testingLimits } = useMemo(
    () => partitionRiskLimits(data.limits),
    [data.limits],
  );

  useWindowStatus({
    source: `Portfolio risk (${confidence}% · ${lookbackDays}D · ${data.actualRisk.observations} actual days)`,
    rows: summary.positions.length,
    updatedAt: null,
    stale: false,
  });

  const varRows: VarTableRow[] = useMemo(() => {
    const nav = summary.navGbp;
    const build = (method: string, d1: { varPct: number; cvarPct: number }, d10: { varPct: number; cvarPct: number }): VarTableRow => ({
      method,
      var1dPct: d1.varPct,
      var1dGbp: (d1.varPct / 100) * nav,
      cvar1dPct: d1.cvarPct,
      cvar1dGbp: (d1.cvarPct / 100) * nav,
      var10dPct: d10.varPct,
      var10dGbp: (d10.varPct / 100) * nav,
      cvar10dPct: d10.cvarPct,
      cvar10dGbp: (d10.cvarPct / 100) * nav,
    });
    return [
      build("Historical", summary.historical1d, summary.historical10d),
      build("Parametric (Normal)", summary.parametric1d, summary.parametric10d),
      build("Monte Carlo (5k, seed 42)", summary.monteCarlo1d, summary.monteCarlo10d),
    ];
  }, [summary]);

  const varCols: Column<VarTableRow>[] = [
    { key: "method", header: "Method", render: (r) => <strong>{r.method}</strong>, sortValue: (r) => r.method },
    { key: "v1p", header: "1D VaR %", numeric: true, render: (r) => fmtPct(r.var1dPct), sortValue: (r) => r.var1dPct },
    { key: "v1g", header: "1D VaR GBP", numeric: true, render: (r) => fmtGbp(r.var1dGbp), sortValue: (r) => r.var1dGbp },
    { key: "c1p", header: "1D CVaR %", numeric: true, render: (r) => fmtPct(r.cvar1dPct), sortValue: (r) => r.cvar1dPct },
    { key: "c1g", header: "1D CVaR GBP", numeric: true, render: (r) => fmtGbp(r.cvar1dGbp), sortValue: (r) => r.cvar1dGbp },
    { key: "v10p", header: "10D VaR %", numeric: true, render: (r) => fmtPct(r.var10dPct), sortValue: (r) => r.var10dPct },
    { key: "v10g", header: "10D VaR GBP", numeric: true, render: (r) => fmtGbp(r.var10dGbp), sortValue: (r) => r.var10dGbp },
    { key: "c10p", header: "10D CVaR %", numeric: true, render: (r) => fmtPct(r.cvar10dPct), sortValue: (r) => r.cvar10dPct },
    { key: "c10g", header: "10D CVaR GBP", numeric: true, render: (r) => fmtGbp(r.cvar10dGbp), sortValue: (r) => r.cvar10dGbp },
  ];

  const posCols: Column<PositionRiskRow>[] = [
    {
      key: "symbol",
      header: "Ticker",
      render: (r) => (
        <button type="button" className="rs-link" onClick={() => setActiveTicker(r.symbol)}>
          <strong>{r.symbol}</strong>
        </button>
      ),
      sortValue: (r) => r.symbol,
    },
    { key: "ccy", header: "Ccy", render: (r) => r.currency, sortValue: (r) => r.currency },
    {
      key: "qty",
      header: "Qty",
      numeric: true,
      render: (r) => r.quantity.toLocaleString("en-GB", { maximumFractionDigits: 4 }),
      sortValue: (r) => r.quantity,
    },
    { key: "mv", header: "Mkt Value GBP", numeric: true, render: (r) => fmtGbp(r.marketValueGbp), sortValue: (r) => r.marketValueGbp },
    { key: "wt", header: "Weight %", numeric: true, render: (r) => fmtPct(r.weightPct, 1), sortValue: (r) => r.weightPct },
    { key: "vol", header: "Ann Vol %", numeric: true, render: (r) => fmtPct(r.annualVolPct, 1), sortValue: (r) => r.annualVolPct },
    { key: "mctr", header: "MCTR %", numeric: true, render: (r) => fmtPct(r.mctrPct, 2), sortValue: (r) => r.mctrPct },
    {
      key: "cvar",
      header: "Comp VaR GBP",
      numeric: true,
      render: (r) => (
        <span className={r.componentVarGbp !== null && r.componentVarGbp > 0 ? "rs-down" : undefined}>
          {fmtGbp(r.componentVarGbp)}
        </span>
      ),
      sortValue: (r) => r.componentVarGbp,
    },
    {
      key: "cpct",
      header: "% of VaR",
      numeric: true,
      render: (r) => fmtPct(r.componentVarPct, 1),
      sortValue: (r) => r.componentVarPct,
    },
  ];

  const breachById = useMemo(
    () => new Map(breaches.map((b) => [b.limitId, b])),
    [breaches],
  );

  const createScopedLimit = async (kind: "actual" | "testing") => {
    const isTest = kind === "testing";
    const name = isTest ? testName : limitName;
    const metric = isTest ? testMetric : limitMetric;
    const rawThresh = isTest ? testThreshold : limitThreshold;
    const severity = isTest ? testSeverity : limitSeverity;
    const note = isTest ? testNote : limitNote;
    const setMsg = isTest ? setTestMsg : setFormMsg;
    setMsg(null);
    const meta = RISK_LIMIT_METRICS[metric];
    const threshold = Number(rawThresh);
    if (!name.trim()) {
      setMsg({ kind: "error", text: "Enter a limit name." });
      return;
    }
    if (!Number.isFinite(threshold) || (!meta.allowNegative && threshold < 0) || (!meta.allowNegative && !meta.allowZero && threshold <= 0)) {
      setMsg({ kind: "error", text: `Enter a valid threshold for ${meta.label}.` });
      return;
    }
    try {
      await api.post("/api/risk/limits", {
        name: name.trim(),
        metric,
        threshold,
        severity,
        active: true,
        note: note.trim() || null,
      });
      if (isTest) {
        setTestName("");
        setTestNote("");
      } else {
        setLimitName("");
        setLimitNote("");
      }
      setMsg({ kind: "success", text: isTest ? "Saved testing limit." : "Saved actual limit." });
      data.reloadLimits();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const applyPreset = async (preset: RiskLimitPreset) => {
    const isTest = limitScopeOf(preset.metric) === "testing";
    const setMsg = isTest ? setTestMsg : setFormMsg;
    setMsg(null);
    try {
      await api.post("/api/risk/limits", {
        name: preset.name,
        metric: preset.metric,
        threshold: preset.threshold,
        severity: preset.severity,
        active: true,
        note: preset.note,
      });
      setMsg({ kind: "success", text: `Added preset limit: ${preset.name}.` });
      data.reloadLimits();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const toggleLimit = async (l: RiskLimit) => {
    setFormMsg(null);
    try {
      await api.patch(`/api/risk/limits/${encodeURIComponent(l.limitId)}`, {
        version: l.version,
        active: !l.active,
      });
      data.reloadLimits();
    } catch (e) {
      setFormMsg({ kind: "error", text: errorText(e) });
    }
  };

  const deleteLimit = async (l: RiskLimit) => {
    setFormMsg(null);
    try {
      await api.delete(`/api/risk/limits/${encodeURIComponent(l.limitId)}`);
      data.reloadLimits();
    } catch (e) {
      setFormMsg({ kind: "error", text: errorText(e) });
    }
  };

  const limitCols: Column<RiskLimit>[] = [
    { key: "name", header: "Limit", render: (l) => <strong>{l.name}</strong>, sortValue: (l) => l.name },
    {
      key: "cat",
      header: "Type",
      render: (l) => <span className="rs-tag">{RISK_LIMIT_METRICS[l.metric].category === "Actual Performance" ? "Actual" : RISK_LIMIT_METRICS[l.metric].category === "Portfolio Structure" ? "Structure" : "Hist"}</span>,
      sortValue: (l) => RISK_LIMIT_METRICS[l.metric].category,
    },
    {
      key: "metric",
      header: "Metric",
      render: (l) => RISK_LIMIT_METRICS[l.metric].label,
      sortValue: (l) => l.metric,
    },
    {
      key: "threshold",
      header: "Rule",
      numeric: true,
      render: (l) => {
        const m = RISK_LIMIT_METRICS[l.metric];
        return `${m.direction === "min" ? ">=" : "<="} ${l.threshold.toFixed(2)}${m.unit}`;
      },
      sortValue: (l) => l.threshold,
    },
    {
      key: "actual",
      header: "Current",
      numeric: true,
      render: (l) => {
        const val = limitMetrics[l.metric];
        const m = RISK_LIMIT_METRICS[l.metric];
        if (val === null || val === undefined) return <span className="rs-muted">—</span>;
        return `${val.toFixed(2)}${m.unit}`;
      },
      sortValue: (l) => limitMetrics[l.metric] ?? null,
    },
    {
      key: "status",
      header: "Status",
      render: (l) => {
        if (!l.active) return <span className="rs-tag">Paused</span>;
        const val = limitMetrics[l.metric];
        if (val === null || val === undefined) return <span className="rs-tag">N/A</span>;
        const b = breachById.get(l.limitId);
        if (!b) return <span className="rs-tag rs-tag--up">OK</span>;
        return (
          <span className={b.severity === "breach" ? "rs-tag rs-tag--down" : "rs-tag rs-tag--accent"}>
            {b.severity === "breach" ? "BREACH" : "WARN"}
          </span>
        );
      },
      sortValue: (l) => (!l.active ? "paused" : breachById.has(l.limitId) ? "breach" : "ok"),
    },
    {
      key: "actions",
      header: "",
      render: (l) => (
        <div className="rs-actions">
          <Button onClick={() => void toggleLimit(l)}>{l.active ? "Pause" : "Enable"}</Button>
          <Button onClick={() => void deleteLimit(l)}>Delete</Button>
        </div>
      ),
    },
  ];

  const ar = data.actualRisk;
  const fs = data.factorSnapshot;
  const st = data.structure;

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Portfolio Risk &amp; Mandate Monitor</h2>
          <div className="rs-head__sub">
            Actual realised performance ({ar.observations} trading days vs {data.benchmarkSymbol}) · {confidence}% VaR ({lookbackDays}D lookback)
          </div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("FACTOR")}>Factor Model</Button>
          <Button onClick={() => setSubpage("STRESS")}>Stress Tests</Button>
          <Button onClick={() => setSubpage("LIQ")}>Liquidity</Button>
          <Button primary onClick={() => openCommand("IC", { mode: "tab" })}>IC Dashboard</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Confidence level">
          <span className="rs-group__label">Confidence</span>
          {CONF_OPTIONS.map((c) => (
            <Button key={c} className={String(confidence) === c ? "rs-on" : ""} onClick={() => setOptions({ conf: c })}>
              {c}%
            </Button>
          ))}
        </div>
        <div className="rs-group" role="group" aria-label="Lookback window">
          <span className="rs-group__label">Window</span>
          {DAYS_OPTIONS.map((d) => (
            <Button key={d} className={String(lookbackDays) === d ? "rs-on" : ""} onClick={() => setOptions({ days: d })}>
              {d}D
            </Button>
          ))}
        </div>
      </div>

      {data.loading ? (
        <LoadingRows rows={6} />
      ) : data.error ? (
        <ErrorState message="Could not load portfolio positions." details={data.error} onRetry={data.reloadPositions} />
      ) : data.positions.length === 0 ? (
        <EmptyState>
          No priced open positions found. Book trades or ensure market quotes are available to compute portfolio risk.
        </EmptyState>
      ) : (
        <>
          <div className="rs-card">
            <h3 className="rs-card__title">Actual Realised Performance &amp; Risk (vs {ar.benchmarkSymbol})</h3>
            <div className="rs-strip">
              <div className="rs-cell">
                <span className="rs-cell__label">NAV (GBP)</span>
                <span className="rs-cell__value">{fmtGbp(summary.navGbp)}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Overall Sharpe (Actual)</span>
                <span className={`rs-cell__value${ar.sharpe !== null ? (ar.sharpe >= 0 ? " rs-up" : " rs-down") : ""}`}>
                  {ar.sharpe !== null ? ar.sharpe.toFixed(2) : "—"}
                </span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Current Alpha (Ann.)</span>
                <span className={`rs-cell__value${ar.alphaAnnPct !== null ? (ar.alphaAnnPct >= 0 ? " rs-up" : " rs-down") : ""}`}>
                  {fmtPct(ar.alphaAnnPct, 2, true)}
                </span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Realised Beta</span>
                <span className="rs-cell__value">{ar.beta !== null ? `${ar.beta.toFixed(2)}x` : "—"}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Current Drawdown</span>
                <span className="rs-cell__value rs-down">{fmtPct(ar.currentDrawdownPct, 2)}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Actual Max DD</span>
                <span className="rs-cell__value rs-down">{fmtPct(ar.maxDrawdownPct, 2)}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Actual Ann. Vol</span>
                <span className="rs-cell__value">{fmtPct(ar.annualVolPct, 1)}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Sortino / Calmar</span>
                <span className="rs-cell__value">
                  {ar.sortino !== null ? ar.sortino.toFixed(2) : "—"} / {ar.calmar !== null ? ar.calmar.toFixed(2) : "—"}
                </span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Info Ratio / TE</span>
                <span className="rs-cell__value">
                  {ar.infoRatio !== null ? ar.infoRatio.toFixed(2) : "—"} / {fmtPct(ar.trackingErrorPct, 1)}
                </span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Skew / Ex. Kurt</span>
                <span className="rs-cell__value">
                  {ar.skewness !== null ? ar.skewness.toFixed(2) : "—"} / {ar.excessKurtosis !== null ? ar.excessKurtosis.toFixed(2) : "—"}
                </span>
              </div>
            </div>
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Windowed Sharpe &amp; Alpha (Actual NAV vs {ar.benchmarkSymbol})</h3>
            <DataTable<WindowedPerfRow>
              label="Windowed Sharpe and alpha"
              columns={[
                { key: "label", header: "Window", render: (r) => <strong>{r.label}</strong> },
                { key: "obs", header: "Obs", numeric: true, render: (r) => `${r.observations}d` },
                { key: "ret", header: "Return %", numeric: true, render: (r) => <span className={r.returnPct !== null ? (r.returnPct >= 0 ? "rs-up" : "rs-down") : "rs-muted"}>{fmtPct(r.returnPct, 2, true)}</span> },
                { key: "bench", header: "Bench %", numeric: true, render: (r) => fmtPct(r.benchmarkReturnPct, 2, true) },
                { key: "active", header: "Active %", numeric: true, render: (r) => <span className={r.activeReturnPct !== null ? (r.activeReturnPct >= 0 ? "rs-up" : "rs-down") : "rs-muted"}>{fmtPct(r.activeReturnPct, 2, true)}</span> },
                { key: "vol", header: "Ann. Vol %", numeric: true, render: (r) => fmtPct(r.annualVolPct, 1) },
                { key: "sharpe", header: "Sharpe", numeric: true, render: (r) => <strong className={r.sharpe !== null ? (r.sharpe >= 0 ? "rs-up" : "rs-down") : "rs-muted"}>{r.sharpe !== null ? r.sharpe.toFixed(2) : "—"}</strong> },
                { key: "sortino", header: "Sortino", numeric: true, render: (r) => (r.sortino !== null ? r.sortino.toFixed(2) : "—") },
                { key: "alpha", header: "Alpha (Ann.)", numeric: true, render: (r) => <span className={r.alphaAnnPct !== null ? (r.alphaAnnPct >= 0 ? "rs-up" : "rs-down") : "rs-muted"}>{fmtPct(r.alphaAnnPct, 2, true)}</span> },
                { key: "dd", header: "Max DD %", numeric: true, render: (r) => <span className="rs-down">{fmtPct(r.maxDrawdownPct, 2)}</span> },
              ]}
              rows={data.windowedPerf}
              rowKey={(r) => r.window}
              exportCsv="risk-windowed-sharpe"
            />
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Portfolio Structure &amp; Current Factor Exposures</h3>
            <div className="rs-strip">
              <div className="rs-cell">
                <span className="rs-cell__label">Gross / Net Exp</span>
                <span className="rs-cell__value">{fmtPct(summary.grossExposurePct, 0)} / {fmtPct(summary.netExposurePct, 0, true)}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Short Exp %</span>
                <span className="rs-cell__value">{fmtPct(st.shortExposurePct, 1)}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Cash Buffer %</span>
                <span className="rs-cell__value">{fmtPct(st.cashPct, 1)}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Top-5 Conc %</span>
                <span className="rs-cell__value">{fmtPct(st.top5ConcentrationPct, 1)}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Effective N / HHI</span>
                <span className="rs-cell__value">{st.effectiveN.toFixed(1)} / {Math.round(summary.hhi).toLocaleString("en-GB")}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Diversification Ratio</span>
                <span className="rs-cell__value">{st.diversificationRatio !== null ? st.diversificationRatio.toFixed(2) : "—"}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Market Beta ({fs?.marketProxy ?? "SPY"})</span>
                <span className="rs-cell__value">{fs ? `${fs.marketBeta.toFixed(2)}x` : "—"}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Rates Beta (TLT)</span>
                <span className="rs-cell__value">{fs?.ratesBeta !== null && fs?.ratesBeta !== undefined ? `${fs.ratesBeta.toFixed(2)}x` : "—"}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Factor R² / Sys%</span>
                <span className="rs-cell__value">{fs ? `${(fs.r2 * 100).toFixed(0)}% / ${fs.systematicPct.toFixed(0)}%` : "—"}</span>
              </div>
              <div className="rs-cell">
                <span className="rs-cell__label">Backcast Sharpe</span>
                <span className="rs-cell__value">{summary.sharpe !== null ? summary.sharpe.toFixed(2) : "—"}</span>
              </div>
            </div>
            {fs && fs.industryBetas.length > 0 && (
              <p className="rs-note">
                Industry Betas: {fs.industryBetas.slice(0, 5).map((ib) => `${ib.etf} ${ib.beta.toFixed(2)}x`).join(" · ")}
              </p>
            )}
          </div>

          {data.unpricedCount > 0 && (
            <p className="rs-note">
              Excludes {data.unpricedCount} open holding{data.unpricedCount === 1 ? "" : "s"} without a live price or FX rate to GBP.
            </p>
          )}
          {data.historyLoading && (
            <p className="rs-note">Loading daily historical bars for covariance, factor exposures, and VaR...</p>
          )}

          {breaches.length > 0 && (
            <div className="rs-card">
              <h3 className="rs-card__title">Active Limit Alerts ({breaches.length})</h3>
              {breaches.map((b) => (
                <div key={b.limitId} className="rs-note">
                  <span className="rs-tag">{limitScopeOf(b.metric) === "testing" ? "TESTING" : "ACTUAL"}</span>{" "}
                  <span className={b.severity === "breach" ? "rs-tag rs-tag--down" : "rs-tag rs-tag--accent"}>
                    {b.severity.toUpperCase()}
                  </span>{" "}
                  <strong>{b.name}</strong> — {b.message}
                </div>
              ))}
            </div>
          )}

          <div className="rs-card">
            <h3 className="rs-card__title">Tail Risk — Value at Risk &amp; Expected Shortfall ({confidence}% confidence)</h3>
            <DataTable
              label="Portfolio VaR and CVaR comparison"
              columns={varCols}
              rows={varRows}
              rowKey={(r) => r.method}
              exportCsv="risk-var-summary"
            />
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Position Risk Decomposition</h3>
            <DataTable
              label="Position risk decomposition"
              columns={posCols}
              rows={summary.positions}
              rowKey={(r) => r.symbol}
              initialSort={{ key: "cvar", dir: "desc" }}
              exportCsv="risk-positions"
            />
          </div>
        </>
      )}

      <div className="rs-card">
        <h3 className="rs-card__title">Actual Portfolio Limits ({actualLimits.length})</h3>
        <p className="rs-note">Live mandate limits on realised NAV performance, exposures, concentration, cash, and beta.</p>
        {actualLimits.length > 0 ? (
          <DataTable
            label="Actual portfolio limits"
            columns={limitCols}
            rows={actualLimits}
            rowKey={(l) => l.limitId}
            exportCsv="risk-limits-actual"
          />
        ) : (
          <p className="rs-note">No actual portfolio limits configured yet. Use a preset or add one below.</p>
        )}

        <div className="rs-actions">
          <span className="rs-group__label">Actual Presets</span>
          {ACTUAL_PRESETS.slice(0, 5).map((p) => (
            <Button key={p.name} onClick={() => void applyPreset(p)}>+ {p.name}</Button>
          ))}
        </div>

        <div className="rs-controls">
          <TextField
            label="Actual limit name"
            value={limitName}
            onChange={setLimitName}
            placeholder="e.g. Actual DD Cap"
            maxLength={100}
          />
          <Select
            label="Metric"
            value={limitMetric}
            onChange={(v) => {
              const m = v as RiskLimitMetric;
              setLimitMetric(m);
              setLimitThreshold(String(RISK_LIMIT_METRICS[m].defaultThreshold));
            }}
            options={ACTUAL_METRIC_OPTIONS}
          />
          <NumberField
            label="Threshold"
            value={limitThreshold}
            onChange={setLimitThreshold}
            placeholder="10"
            allowNegative
          />
          <Select
            label="Severity"
            value={limitSeverity}
            onChange={(v) => setLimitSeverity(v as RiskLimitSeverity)}
            options={SEVERITY_OPTIONS}
          />
          <TextField
            label="Note"
            value={limitNote}
            onChange={setLimitNote}
            placeholder="Optional policy note"
            maxLength={500}
          />
          <Button primary onClick={() => void createScopedLimit("actual")}>
            Add Actual Limit
          </Button>
        </div>
        {formMsg && <FormMessage kind={formMsg.kind}>{formMsg.text}</FormMessage>}
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Historical &amp; Model Testing Limits ({testingLimits.length})</h3>
        <p className="rs-note">Backward-looking historical simulation tests (VaR, backcast drawdown) and ADV liquidation checks, separate from actual NAV limits.</p>
        {testingLimits.length > 0 ? (
          <DataTable
            label="Historical and model testing limits"
            columns={limitCols}
            rows={testingLimits}
            rowKey={(l) => l.limitId}
            exportCsv="risk-limits-testing"
          />
        ) : (
          <p className="rs-note">No historical or model testing limits configured yet.</p>
        )}

        <div className="rs-actions">
          <span className="rs-group__label">Testing Presets</span>
          {TESTING_PRESETS.map((p) => (
            <Button key={p.name} onClick={() => void applyPreset(p)}>+ {p.name}</Button>
          ))}
        </div>

        <div className="rs-controls">
          <TextField
            label="Testing limit name"
            value={testName}
            onChange={setTestName}
            placeholder="e.g. 1D VaR Test <= 3%"
            maxLength={100}
          />
          <Select
            label="Testing metric"
            value={testMetric}
            onChange={(v) => {
              const m = v as RiskLimitMetric;
              setTestMetric(m);
              setTestThreshold(String(RISK_LIMIT_METRICS[m].defaultThreshold));
            }}
            options={TESTING_METRIC_OPTIONS}
          />
          <NumberField
            label="Threshold"
            value={testThreshold}
            onChange={setTestThreshold}
            placeholder="3"
            allowNegative
          />
          <Select
            label="Severity"
            value={testSeverity}
            onChange={(v) => setTestSeverity(v as RiskLimitSeverity)}
            options={SEVERITY_OPTIONS}
          />
          <TextField
            label="Note"
            value={testNote}
            onChange={setTestNote}
            placeholder="Optional test note"
            maxLength={500}
          />
          <Button onClick={() => void createScopedLimit("testing")}>
            Add Testing Limit
          </Button>
        </div>
        {testMsg && <FormMessage kind={testMsg.kind}>{testMsg.text}</FormMessage>}
      </div>
    </div>
  );
}
