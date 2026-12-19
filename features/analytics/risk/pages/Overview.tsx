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
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { computeLiquidity, computePortfolioRisk, evaluateLimits } from "../riskMath";
import type {
  LimitMetrics,
  PositionRiskRow,
  RiskLimit,
  RiskLimitMetric,
  RiskLimitSeverity,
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

const METRIC_OPTIONS: { value: RiskLimitMetric; label: string }[] = [
  { value: "max_weight_pct", label: "Max weight %" },
  { value: "var_95_pct", label: "1D VaR 95% %" },
  { value: "max_drawdown_pct", label: "Max drawdown %" },
  { value: "gross_exposure_pct", label: "Gross exposure %" },
  { value: "days_to_liquidate", label: "Days to liquidate (10% ADV)" },
];

const SEVERITY_OPTIONS: { value: RiskLimitSeverity; label: string }[] = [
  { value: "warn", label: "Warn" },
  { value: "breach", label: "Breach" },
];

export default function Overview({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const confidence = options["conf"] === "99" ? 99 : 95;
  const parsedDays = Number(options["days"] ?? "252");
  const lookbackDays = Number.isFinite(parsedDays) && parsedDays >= 20 ? Math.round(parsedDays) : 252;

  const data = useRiskData(lookbackDays);

  const summary = useMemo(
    () => computePortfolioRisk(data.positions, data.returnSeries, confidence, data.navGbp),
    [data.positions, data.returnSeries, confidence, data.navGbp],
  );

  // Evaluate limits against 95% 1D historical VaR so var_95_pct limits stay consistent even when viewing 99%.
  const summary95 = useMemo(
    () =>
      confidence === 95
        ? summary
        : computePortfolioRisk(data.positions, data.returnSeries, 95, data.navGbp),
    [confidence, summary, data.positions, data.returnSeries, data.navGbp],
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
      var_95_pct: summary95.observations >= 2 ? summary95.historical1d.varPct : null,
      max_drawdown_pct: summary.observations >= 2 ? summary.maxDrawdownPct : null,
      gross_exposure_pct: data.positions.length > 0 ? summary.grossExposurePct : null,
      days_to_liquidate: maxDaysToLiq,
    }),
    [data.positions.length, summary, summary95, maxDaysToLiq],
  );

  const breaches = useMemo(
    () => evaluateLimits(data.limits, limitMetrics),
    [data.limits, limitMetrics],
  );

  const [limitName, setLimitName] = useState("");
  const [limitMetric, setLimitMetric] = useState<RiskLimitMetric>("max_weight_pct");
  const [limitThreshold, setLimitThreshold] = useState("25");
  const [limitSeverity, setLimitSeverity] = useState<RiskLimitSeverity>("warn");
  const [limitNote, setLimitNote] = useState("");
  const [formMsg, setFormMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useWindowStatus({
    source: `Portfolio risk (${confidence}% · ${lookbackDays}D · ${summary.observations} aligned obs)`,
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
    {
      key: "bar",
      header: "Risk Share",
      render: (r) => {
        const pct = Math.min(100, Math.max(0, Math.abs(r.componentVarPct ?? 0)));
        return (
          <div className="rs-bar" aria-hidden="true">
            <div className="rs-bar__fill rs-bar__fill--down" style={{ width: `${pct.toFixed(1)}%` }} />
          </div>
        );
      },
      csvValue: (r) => (r.componentVarPct !== null ? r.componentVarPct.toFixed(2) : ""),
    },
  ];

  const breachById = useMemo(
    () => new Map(breaches.map((b) => [b.limitId, b])),
    [breaches],
  );

  const createLimit = async () => {
    setFormMsg(null);
    const threshold = Number(limitThreshold);
    if (!limitName.trim()) {
      setFormMsg({ kind: "error", text: "Enter a limit name." });
      return;
    }
    if (!Number.isFinite(threshold) || threshold <= 0) {
      setFormMsg({ kind: "error", text: "Threshold must be a positive number." });
      return;
    }
    try {
      await api.post("/api/risk/limits", {
        name: limitName.trim(),
        metric: limitMetric,
        threshold,
        severity: limitSeverity,
        active: true,
        note: limitNote.trim() || null,
      });
      setLimitName("");
      setLimitNote("");
      setFormMsg({ kind: "success", text: "Saved risk limit." });
      data.reloadLimits();
    } catch (e) {
      setFormMsg({ kind: "error", text: errorText(e) });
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
      key: "metric",
      header: "Metric",
      render: (l) => METRIC_OPTIONS.find((m) => m.value === l.metric)?.label ?? l.metric,
      sortValue: (l) => l.metric,
    },
    {
      key: "threshold",
      header: "Threshold",
      numeric: true,
      render: (l) => `${l.threshold.toFixed(2)}${l.metric === "days_to_liquidate" ? "d" : "%"}`,
      sortValue: (l) => l.threshold,
    },
    {
      key: "actual",
      header: "Current",
      numeric: true,
      render: (l) => {
        const val = limitMetrics[l.metric];
        if (val === null) return <span className="rs-muted">—</span>;
        return `${val.toFixed(2)}${l.metric === "days_to_liquidate" ? "d" : "%"}`;
      },
      sortValue: (l) => limitMetrics[l.metric],
    },
    {
      key: "status",
      header: "Status",
      render: (l) => {
        if (!l.active) return <span className="rs-tag">Paused</span>;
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

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Portfolio Risk Overview</h2>
          <div className="rs-head__sub">
            {confidence}% confidence · {lookbackDays}D lookback · {summary.observations} aligned return days
          </div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("STRESS")}>Stress Tests</Button>
          <Button onClick={() => setSubpage("LIQ")}>Liquidity</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Confidence level">
          <span className="rs-group__label">Confidence</span>
          {CONF_OPTIONS.map((c) => (
            <Button
              key={c}
              className={String(confidence) === c ? "rs-on" : ""}
              onClick={() => setOptions({ conf: c })}
            >
              {c}%
            </Button>
          ))}
        </div>
        <div className="rs-group" role="group" aria-label="Lookback window">
          <span className="rs-group__label">Window</span>
          {DAYS_OPTIONS.map((d) => (
            <Button
              key={d}
              className={String(lookbackDays) === d ? "rs-on" : ""}
              onClick={() => setOptions({ days: d })}
            >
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
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">NAV (GBP)</span>
              <span className="rs-cell__value">{fmtGbp(summary.navGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Gross Exp</span>
              <span className="rs-cell__value">
                {fmtGbp(summary.grossExposureGbp)} ({fmtPct(summary.grossExposurePct, 0)})
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Net Exp</span>
              <span className="rs-cell__value">
                {fmtGbp(summary.netExposureGbp)} ({fmtPct(summary.netExposurePct, 0)})
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Annual Vol</span>
              <span className="rs-cell__value">{fmtPct(summary.annualVolPct, 1)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Sharpe</span>
              <span className="rs-cell__value">{summary.sharpe !== null ? summary.sharpe.toFixed(2) : "—"}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Sortino</span>
              <span className="rs-cell__value">{summary.sortino !== null ? summary.sortino.toFixed(2) : "—"}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Max Drawdown</span>
              <span className="rs-cell__value rs-down">{fmtPct(summary.maxDrawdownPct, 2)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">HHI</span>
              <span className="rs-cell__value">{Math.round(summary.hhi).toLocaleString("en-GB")}</span>
            </div>
          </div>

          {data.unpricedCount > 0 && (
            <p className="rs-note">
              Excludes {data.unpricedCount} open holding{data.unpricedCount === 1 ? "" : "s"} without a live price or FX rate to GBP.
            </p>
          )}
          {data.historyLoading && (
            <p className="rs-note">Loading daily historical bars for covariance and VaR...</p>
          )}

          {breaches.length > 0 && (
            <div className="rs-card">
              <h3 className="rs-card__title">Active Limit Alerts ({breaches.length})</h3>
              {breaches.map((b) => (
                <div key={b.limitId} className="rs-note">
                  <span className={b.severity === "breach" ? "rs-tag rs-tag--down" : "rs-tag rs-tag--accent"}>
                    {b.severity.toUpperCase()}
                  </span>{" "}
                  <strong>{b.name}</strong> — {b.message}
                </div>
              ))}
            </div>
          )}

          <div className="rs-card">
            <h3 className="rs-card__title">Value at Risk &amp; Expected Shortfall ({confidence}% confidence)</h3>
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
        <h3 className="rs-card__title">Team Risk Limits ({data.limits.length})</h3>
        {data.limits.length > 0 ? (
          <DataTable
            label="Team risk limits"
            columns={limitCols}
            rows={data.limits}
            rowKey={(l) => l.limitId}
            exportCsv="risk-limits"
          />
        ) : (
          <p className="rs-note">No risk limits configured yet. Add one below to monitor portfolio thresholds.</p>
        )}

        <div className="rs-controls">
          <TextField
            label="Limit name"
            value={limitName}
            onChange={setLimitName}
            placeholder="e.g. Single Name Cap"
            maxLength={100}
          />
          <Select
            label="Metric"
            value={limitMetric}
            onChange={(v) => setLimitMetric(v as RiskLimitMetric)}
            options={METRIC_OPTIONS}
          />
          <NumberField
            label="Threshold"
            value={limitThreshold}
            onChange={setLimitThreshold}
            placeholder="25"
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
          <Button primary onClick={() => void createLimit()}>
            Add Limit
          </Button>
        </div>
        {formMsg && <FormMessage kind={formMsg.kind}>{formMsg.text}</FormMessage>}
      </div>
    </div>
  );
}
