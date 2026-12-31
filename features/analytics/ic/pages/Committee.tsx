import { useMemo, useState } from "react";
import { api, errorText, useApi, useConnectivityStore } from "@shared/api";
import { useHasRole } from "@shared/auth";
import { formatTimestamp, todayUk } from "@shared/format";
import {
  Button,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  Select,
  TextField,
  useOpenCommand,
  useWindowStatus,
} from "@shared/ui";
import type { MeetingItem } from "../../meet/types";
import {
  ACTUAL_LIMIT_METRICS,
  limitScopeOf,
  partitionRiskLimits,
  RISK_LIMIT_METRICS,
  RISK_LIMIT_PRESETS,
  TESTING_LIMIT_METRICS,
  type RiskLimit,
  type RiskLimitMetric,
  type RiskLimitPreset,
  type RiskLimitScope,
  type RiskLimitSeverity,
} from "../../risk/types";
import { fmtGbp, fmtPct, useRiskData } from "../../risk/useRiskData";
import { Chart } from "./Charts";
import { Referrals } from "./Referrals";
import { committeePdf } from "../pdf";
import { committeeRisk, escalations, limitValues, type Bar, type RiskRow } from "../report";
import "../ic.css";

const ACTUAL_METRIC_OPTIONS = ACTUAL_LIMIT_METRICS.map((metric) => ({
  value: metric,
  label: `[${RISK_LIMIT_METRICS[metric].category === "Actual Performance" ? "Perf" : "Structure"}] ${RISK_LIMIT_METRICS[metric].label}`,
}));

const TESTING_METRIC_OPTIONS = TESTING_LIMIT_METRICS.map((metric) => ({
  value: metric,
  label: RISK_LIMIT_METRICS[metric].label,
}));

const SEVERITY_OPTIONS: { value: RiskLimitSeverity; label: string }[] = [
  { value: "warn", label: "Warn" },
  { value: "breach", label: "Breach" },
];

const ACTUAL_PRESETS = RISK_LIMIT_PRESETS.filter((p) => limitScopeOf(p.metric) === "actual");
const TESTING_PRESETS = RISK_LIMIT_PRESETS.filter((p) => limitScopeOf(p.metric) === "testing");

export default function Committee() {
  const [revision, refresh] = useState(0);
  return <Report key={revision} reload={() => refresh((n) => n + 1)} />;
}

function LimitTable({
  rows,
  editable,
  online,
  onEdit,
  onToggle,
  onRemove,
}: {
  rows: RiskRow[];
  editable: boolean;
  online: boolean;
  onEdit: (row: RiskRow) => void;
  onToggle: (row: RiskRow) => void;
  onRemove: (row: RiskRow) => void;
}) {
  if (rows.length === 0) {
    return <p className="ic-empty">No active limits in this section.</p>;
  }
  return (
    <div className="ic-table">
      <table>
        <thead>
          <tr>
            <th>Limit</th>
            <th>Category</th>
            <th className="ic-num">Rule</th>
            <th className="ic-num">Current</th>
            <th>Utilisation</th>
            <th>Status</th>
            {editable && <th>Actions</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const v = limitValues(row);
            const meterClass =
              row.status === "Breach"
                ? "ic-meter__fill ic-meter__fill--breach"
                : row.status === "Warning"
                  ? "ic-meter__fill ic-meter__fill--warn"
                  : row.status === "Within limit"
                    ? "ic-meter__fill ic-meter__fill--ok"
                    : "ic-meter__fill";
            return (
              <tr key={row.limitId}>
                <td><strong>{row.name}</strong></td>
                <td><span className="rs-tag">{row.category === "Actual Performance" ? "Perf" : row.category === "Portfolio Structure" ? "Structure" : "Test"}</span></td>
                <td className="ic-num">{v.threshold}</td>
                <td className="ic-num">{v.actual}</td>
                <td>
                  {v.used === null ? (
                    <span className="rs-muted">—</span>
                  ) : (
                    <div className="ic-meter" aria-label={`${row.name} utilisation ${Math.round(v.used)}%`}>
                      <span className={meterClass} style={{ width: `${Math.max(2, Math.min(100, v.used))}%` }} />
                    </div>
                  )}
                </td>
                <td>
                  <strong className={row.status === "Breach" ? "rs-down" : row.status === "Warning" ? "rs-accent" : row.status === "Within limit" ? "rs-up" : "rs-muted"}>
                    {row.status}
                  </strong>
                </td>
                {editable && (
                  <td>
                    <div className="rs-actions">
                      <Button disabled={!online} onClick={() => onEdit(row)}>Edit</Button>
                      <Button disabled={!online} onClick={() => onToggle(row)}>Pause</Button>
                      <Button disabled={!online} onClick={() => onRemove(row)}>Delete</Button>
                    </div>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Report({ reload }: { reload: () => void }) {
  const data = useRiskData();
  const meetings = useApi<{ items: MeetingItem[] }>("/api/meet");
  const openCommand = useOpenCommand();
  const canEditLimits = useHasRole("research");
  const online = useConnectivityStore((s) => s.online);

  const [tab, setTab] = useState("Overview");
  const [pdfError, setPdfError] = useState(false);

  // Scoped limit editor state (actual vs testing)
  const [actualName, setActualName] = useState("");
  const [actualMetric, setActualMetric] = useState<RiskLimitMetric>("actual_drawdown_pct");
  const [actualThreshold, setActualThreshold] = useState("10");
  const [actualSeverity, setActualSeverity] = useState<RiskLimitSeverity>("breach");
  const [actualNote, setActualNote] = useState("");

  const [testingName, setTestingName] = useState("");
  const [testingMetric, setTestingMetric] = useState<RiskLimitMetric>("var_95_pct");
  const [testingThreshold, setTestingThreshold] = useState("3");
  const [testingSeverity, setTestingSeverity] = useState<RiskLimitSeverity>("warn");
  const [testingNote, setTestingNote] = useState("");

  const [editing, setEditing] = useState<{ limit: RiskLimit; threshold: string; severity: RiskLimitSeverity; note: string } | null>(null);
  const [actualMsg, setActualMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [testingMsg, setTestingMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const history = (meetings.data?.items ?? [])
    .filter((m) => m.icResult)
    .sort((a, b) => (b.icAt ?? "").localeCompare(a.icAt ?? ""));

  const {
    positions,
    navGbp,
    returnSeries,
    adv20BySymbol,
    limits,
    unpricedCount,
    report,
    actualRisk,
    factorSnapshot,
    structure,
  } = data;

  const {
    summary,
    rows,
    actualRows,
    testingRows,
    complete,
    actualExceptions,
    testingExceptions,
    holdings,
    exposure,
  } = useMemo(
    () =>
      committeeRisk(
        {
          positions,
          navGbp,
          returnSeries,
          adv20BySymbol,
          limits,
          unpricedCount,
          actualRisk,
          factorSnapshot,
          structure,
        },
        report.incompletePrices,
      ),
    [positions, navGbp, returnSeries, adv20BySymbol, limits, unpricedCount, actualRisk, factorSnapshot, structure, report.incompletePrices],
  );

  const { actual: pausedActual, testing: pausedTesting } = useMemo(
    () => partitionRiskLimits(limits.filter((l) => !l.active)),
    [limits],
  );

  const items = escalations(meetings.data?.items ?? []);
  const coreError = report.error;
  const meetError = meetings.error?.message ?? null;
  const pending = report.pending || data.loading || data.historyLoading;

  useWindowStatus({
    source: "IC / RISK / MEET",
    rows: rows.length + items.length,
    updatedAt: meetings.updatedAt,
    stale: Boolean(coreError || meetError || report.incompletePrices),
  });

  if (coreError) return <ErrorState message="Committee report unavailable" details={coreError} onRetry={reload} />;
  if (pending) return <LoadingRows rows={6} />;

  const actualBreaches = actualRows.filter((r) => r.status === "Breach").length;
  const actualWarns = actualRows.filter((r) => r.status === "Warning").length;
  const testingAlerts = testingRows.filter((r) => r.status === "Breach" || r.status === "Warning").length;
  const postureLabel =
    actualBreaches > 0
      ? `${actualBreaches} Actual Breach${actualBreaches === 1 ? "" : "es"}`
      : actualWarns > 0
        ? `${actualWarns} Actual Warning${actualWarns === 1 ? "" : "s"}`
        : testingAlerts > 0
          ? `${testingAlerts} Test Alert${testingAlerts === 1 ? "" : "s"}`
          : "Within Mandate";
  const postureClass =
    actualBreaches > 0 ? "ic-posture--breach" : actualWarns > 0 || testingAlerts > 0 ? "ic-posture--warn" : "ic-posture--ok";

  const factorBars: Bar[] = factorSnapshot
    ? [
        { name: `Mkt (${factorSnapshot.marketProxy})`, value: factorSnapshot.marketBeta },
        ...factorSnapshot.industryBetas.slice(0, 3).map((ib) => ({ name: ib.etf, value: ib.beta })),
        ...(factorSnapshot.ratesBeta !== null ? [{ name: "Rates (TLT)", value: factorSnapshot.ratesBeta }] : []),
      ]
    : [];

  const pdfStats: [string, string][] = [
    ["NAV", fmtGbp(complete ? navGbp : null)],
    ["Gross / Net", `${fmtPct(complete ? summary.grossExposurePct : null, 0)} / ${fmtPct(complete ? summary.netExposurePct : null, 0, true)}`],
    ["Overall Sharpe", actualRisk.sharpe !== null ? actualRisk.sharpe.toFixed(2) : "—"],
    ["Current Alpha (Ann.)", actualRisk.alphaAnnPct !== null ? fmtPct(actualRisk.alphaAnnPct, 2, true) : "—"],
    ["Current DD (Actual)", actualRisk.currentDrawdownPct !== null ? fmtPct(actualRisk.currentDrawdownPct, 2) : "—"],
    ["Actual Ann. Vol", actualRisk.annualVolPct !== null ? fmtPct(actualRisk.annualVolPct, 1) : "—"],
    ["Actual Alerts", String(actualExceptions.length)],
    ["Testing Alerts", String(testingExceptions.length)],
  ];

  const warning = complete
    ? ""
    : positions.length + unpricedCount === 0
      ? "No open positions."
      : "Exposure unavailable. Check prices, FX and NAV in RISK.";
  const prepared =
    "Prepared " +
    formatTimestamp(new Date().toISOString()) +
    (report.pricesAt ? " / Oldest quote fetch " + formatTimestamp(report.pricesAt) : "");

  function download(doc: Document) {
    setPdfError(false);
    try {
      const pdf = committeePdf(doc, {
        fund: report.fund,
        prepared,
        stats: pdfStats,
        exposure,
        holdings,
        factorBars,
        rows,
        actualRows,
        testingRows,
        items,
        warning,
      });
      const link = doc.createElement("a");
      const url = URL.createObjectURL(pdf);
      link.href = url;
      link.download = "committee-" + todayUk() + ".pdf";
      doc.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      setPdfError(true);
    }
  }

  async function addScopedLimit(scope: RiskLimitScope) {
    const isTest = scope === "testing";
    const setMsg = isTest ? setTestingMsg : setActualMsg;
    const name = isTest ? testingName : actualName;
    const metric = isTest ? testingMetric : actualMetric;
    const rawThreshold = isTest ? testingThreshold : actualThreshold;
    const severity = isTest ? testingSeverity : actualSeverity;
    const note = isTest ? testingNote : actualNote;
    setMsg(null);
    const meta = RISK_LIMIT_METRICS[metric];
    const threshold = Number(rawThreshold);
    if (!name.trim()) return setMsg({ kind: "error", text: "Enter a limit name." });
    if (!Number.isFinite(threshold) || (!meta.allowNegative && threshold < 0) || (!meta.allowNegative && !meta.allowZero && threshold <= 0)) {
      return setMsg({ kind: "error", text: `Enter a valid threshold for ${meta.label}.` });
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
        setTestingName("");
        setTestingNote("");
      } else {
        setActualName("");
        setActualNote("");
      }
      setMsg({ kind: "success", text: isTest ? "Added testing limit." : "Added actual mandate limit." });
      data.reloadLimits();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  }

  async function addPreset(preset: RiskLimitPreset) {
    const setMsg = limitScopeOf(preset.metric) === "testing" ? setTestingMsg : setActualMsg;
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
      setMsg({ kind: "success", text: `Added preset: ${preset.name}.` });
      data.reloadLimits();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  }

  async function saveEdit() {
    if (!editing) return;
    const setMsg = limitScopeOf(editing.limit.metric) === "testing" ? setTestingMsg : setActualMsg;
    setMsg(null);
    const threshold = Number(editing.threshold);
    if (!Number.isFinite(threshold)) return setMsg({ kind: "error", text: "Invalid threshold." });
    try {
      await api.patch(`/api/risk/limits/${encodeURIComponent(editing.limit.limitId)}`, {
        version: editing.limit.version,
        threshold,
        severity: editing.severity,
        note: editing.note.trim() || null,
      });
      setEditing(null);
      setMsg({ kind: "success", text: "Updated risk limit." });
      data.reloadLimits();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  }

  async function toggleLimit(l: RiskLimit) {
    const setMsg = limitScopeOf(l.metric) === "testing" ? setTestingMsg : setActualMsg;
    setMsg(null);
    try {
      await api.patch(`/api/risk/limits/${encodeURIComponent(l.limitId)}`, {
        version: l.version,
        active: !l.active,
      });
      data.reloadLimits();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  }

  async function removeLimit(l: RiskLimit) {
    const setMsg = limitScopeOf(l.metric) === "testing" ? setTestingMsg : setActualMsg;
    setMsg(null);
    try {
      await api.delete(`/api/risk/limits/${encodeURIComponent(l.limitId)}`);
      data.reloadLimits();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  }

  const tabs = ["Overview", "Limits", "Perf & Factors", "Open", "History"];

  return (
    <div className="page">
      <article className="ic-report">
        <header className="ic-header">
          <div className="ic-header__meta">
            <h2 className="rs-head__title">Investment committee report</h2>
            <p className="rs-head__sub">{report.fund} · {prepared}</p>
          </div>
          <div className="ic-header__right">
            <span className={`ic-posture ${postureClass}`}>{postureLabel}</span>
            <Button onClick={reload}>Refresh</Button>
            <Button primary onClick={(e) => download(e.currentTarget.ownerDocument)}>
              Download PDF
            </Button>
          </div>
        </header>

        <nav className="ic-tabs" aria-label="Committee sections">
          <div className="ic-tabs__list">
            {tabs.map((name) => (
              <button
                type="button"
                key={name}
                aria-pressed={name === tab}
                className={`ic-tab${tab === name ? " ic-tab--active" : ""}`}
                onClick={() => setTab(name)}
              >
                {name}
                {name === "Open" && <span className="ic-tab__count">{items.length}</span>}
              </button>
            ))}
          </div>
          <div className="ic-tabs__links">
            <Button onClick={() => openCommand("RISK", { mode: "tab" })}>RISK</Button>
            <Button onClick={() => openCommand("PNL", { subpage: "FACTOR", mode: "tab" })}>PNL FACTOR</Button>
            <Button onClick={() => openCommand("REPORT", { subpage: "WEEKLY", mode: "tab" })}>Weekly PDF</Button>
          </div>
        </nav>

        {pdfError && <p role="alert">Could not create the PDF. Refresh and retry.</p>}

        {tab === "Overview" && (
          <>
            <div className="ic-kpi-grid">
              <div className="ic-kpi">
                <span className="ic-kpi__label">NAV</span>
                <span className="ic-kpi__value">{fmtGbp(complete ? navGbp : null)}</span>
                <span className="ic-kpi__sub">
                  Gross {fmtPct(complete ? summary.grossExposurePct : null, 0)} · Net {fmtPct(complete ? summary.netExposurePct : null, 0, true)}
                </span>
              </div>
              <div className="ic-kpi">
                <span className="ic-kpi__label">Overall Sharpe</span>
                <span className={`ic-kpi__value${actualRisk.sharpe !== null ? (actualRisk.sharpe >= 0 ? " rs-up" : " rs-down") : ""}`}>
                  {actualRisk.sharpe !== null ? actualRisk.sharpe.toFixed(2) : "—"}
                </span>
                <span className="ic-kpi__sub">
                  Ann. Alpha {actualRisk.alphaAnnPct !== null ? fmtPct(actualRisk.alphaAnnPct, 2, true) : "—"}
                </span>
              </div>
              <div className="ic-kpi">
                <span className="ic-kpi__label">Current Drawdown</span>
                <span className="ic-kpi__value rs-down">
                  {actualRisk.currentDrawdownPct !== null ? fmtPct(actualRisk.currentDrawdownPct, 2) : "—"}
                </span>
                <span className="ic-kpi__sub">
                  Actual Vol {actualRisk.annualVolPct !== null ? fmtPct(actualRisk.annualVolPct, 1) : "—"}
                </span>
              </div>
              <div className="ic-kpi">
                <span className="ic-kpi__label">Market Beta</span>
                <span className="ic-kpi__value">
                  {factorSnapshot ? `${factorSnapshot.marketBeta.toFixed(2)}x` : "—"}
                </span>
                <span className="ic-kpi__sub">
                  Top-5 Conc {fmtPct(complete ? structure.top5ConcentrationPct : null, 1)}
                </span>
              </div>
              <div className="ic-kpi">
                <span className="ic-kpi__label">Actual Limits</span>
                <span className={`ic-kpi__value${actualBreaches > 0 ? " rs-down" : actualWarns > 0 ? " rs-accent" : " rs-up"}`}>
                  {actualBreaches > 0 ? `${actualBreaches} Breach` : actualWarns > 0 ? `${actualWarns} Warn` : "OK"}
                </span>
                <span className="ic-kpi__sub">{actualRows.length} active mandate rules</span>
              </div>
              <div className="ic-kpi">
                <span className="ic-kpi__label">Testing Limits</span>
                <span className={`ic-kpi__value${testingAlerts > 0 ? " rs-accent" : " rs-up"}`}>
                  {testingAlerts > 0 ? `${testingAlerts} Alert` : "OK"}
                </span>
                <span className="ic-kpi__sub">{testingRows.length} historical / ADV tests</span>
              </div>
            </div>

            {warning ? (
              <p role="status">{warning}</p>
            ) : (
              <div className="ic-overview-grid">
                <section className="ic-panel">
                  <div className="ic-panel__head">
                    <h3 className="ic-panel__title">Exposure &amp; Top Holdings</h3>
                    <span className="ic-panel__sub">% of NAV</span>
                  </div>
                  <div className="ic-sub-grid">
                    <Chart title="Portfolio Exposure" bars={exposure} />
                    <Chart title="Largest Positions" bars={holdings} />
                  </div>
                </section>

                <section className="ic-panel">
                  <div className="ic-panel__head">
                    <h3 className="ic-panel__title">Actual Realised vs Backcast</h3>
                    <span className="ic-panel__sub">Benchmark {actualRisk.benchmarkSymbol}</span>
                  </div>
                  <div className="ic-table">
                    <table>
                      <thead>
                        <tr><th>Metric</th><th className="ic-num">Actual</th><th className="ic-num">Backcast</th></tr>
                      </thead>
                      <tbody>
                        <tr><td>Sharpe Ratio</td><td className="ic-num">{actualRisk.sharpe !== null ? actualRisk.sharpe.toFixed(2) : "—"}</td><td className="ic-num">{summary.sharpe !== null ? summary.sharpe.toFixed(2) : "—"}</td></tr>
                        <tr><td>Ann. Alpha</td><td className="ic-num">{fmtPct(actualRisk.alphaAnnPct, 2, true)}</td><td className="ic-num">{factorSnapshot ? fmtPct(factorSnapshot.factorAlphaAnnPct, 2, true) : "—"}</td></tr>
                        <tr><td>Ann. Volatility</td><td className="ic-num">{fmtPct(actualRisk.annualVolPct, 1)}</td><td className="ic-num">{fmtPct(summary.annualVolPct, 1)}</td></tr>
                        <tr><td>Max Drawdown</td><td className="ic-num">{fmtPct(actualRisk.maxDrawdownPct, 2)}</td><td className="ic-num">{fmtPct(summary.maxDrawdownPct, 2)}</td></tr>
                        <tr><td>Market Beta</td><td className="ic-num">{actualRisk.beta !== null ? `${actualRisk.beta.toFixed(2)}x` : "—"}</td><td className="ic-num">{factorSnapshot ? `${factorSnapshot.marketBeta.toFixed(2)}x` : "—"}</td></tr>
                      </tbody>
                    </table>
                  </div>
                  {factorBars.length > 0 ? (
                    <Chart title="Current Factor Betas" bars={factorBars} format={(v) => `${v.toFixed(2)}x`} />
                  ) : (
                    <p className="ic-empty">Insufficient aligned factor series to compute current betas.</p>
                  )}
                </section>
              </div>
            )}

            <section className="ic-panel">
              <div className="ic-panel__head">
                <h3 className="ic-panel__title">Actual Mandate Limits</h3>
                <span className="ic-panel__sub">
                  {actualRows.length} active · Realised NAV ({actualRisk.observations}d) &amp; live portfolio structure
                </span>
              </div>
              <LimitTable
                rows={actualRows}
                editable={false}
                online={online}
                onEdit={() => undefined}
                onToggle={() => undefined}
                onRemove={() => undefined}
              />
            </section>

            <section className="ic-panel ic-panel--testing">
              <div className="ic-panel__head">
                <h3 className="ic-panel__title">Historical &amp; Model Testing Limits</h3>
                <span className="ic-panel__sub">
                  {testingRows.length} active · Historical backcast ({summary.observations}d) &amp; ADV liquidity tests
                </span>
              </div>
              <LimitTable
                rows={testingRows}
                editable={false}
                online={online}
                onEdit={() => undefined}
                onToggle={() => undefined}
                onRemove={() => undefined}
              />
            </section>
          </>
        )}

        {tab === "Limits" && (
          <>
            {editing && (
              <section className="ic-panel">
                <div className="ic-panel__head">
                  <h3 className="ic-panel__title">Editing {editing.limit.name}</h3>
                  <span className="ic-panel__sub">
                    {limitScopeOf(editing.limit.metric) === "testing" ? "Testing limit" : "Actual mandate limit"}
                  </span>
                </div>
                <div className="ic-limit-form">
                  <NumberField
                    label="Threshold"
                    value={editing.threshold}
                    onChange={(v) => setEditing({ ...editing, threshold: v })}
                    allowNegative
                  />
                  <Select
                    label="Severity"
                    value={editing.severity}
                    onChange={(v) => setEditing({ ...editing, severity: v as RiskLimitSeverity })}
                    options={SEVERITY_OPTIONS}
                  />
                  <TextField
                    label="Note"
                    value={editing.note}
                    onChange={(v) => setEditing({ ...editing, note: v })}
                    maxLength={500}
                  />
                  <Button primary disabled={!online} onClick={() => void saveEdit()}>Save Changes</Button>
                  <Button onClick={() => setEditing(null)}>Cancel</Button>
                </div>
              </section>
            )}

            <section className="ic-panel">
              <div className="ic-panel__head">
                <h3 className="ic-panel__title">Actual Mandate Limits</h3>
                <span className="ic-panel__sub">
                  {actualRows.length} active · Realised NAV performance &amp; live exposure caps
                </span>
              </div>
              <LimitTable
                rows={actualRows}
                editable={canEditLimits}
                online={online}
                onEdit={(row) =>
                  setEditing({
                    limit: row,
                    threshold: String(row.threshold),
                    severity: row.severity,
                    note: row.note ?? "",
                  })
                }
                onToggle={(row) => void toggleLimit(row)}
                onRemove={(row) => void removeLimit(row)}
              />
              {pausedActual.length > 0 && (
                <div className="ic-table">
                  <table>
                    <thead><tr><th>Paused Actual Limit</th><th>Metric</th><th className="ic-num">Threshold</th><th>Actions</th></tr></thead>
                    <tbody>
                      {pausedActual.map((l) => (
                        <tr key={l.limitId}>
                          <td>{l.name}</td>
                          <td>{RISK_LIMIT_METRICS[l.metric].label}</td>
                          <td className="ic-num">{l.threshold.toFixed(2)}{RISK_LIMIT_METRICS[l.metric].unit}</td>
                          <td>
                            {canEditLimits && (
                              <div className="rs-actions">
                                <Button disabled={!online} onClick={() => void toggleLimit(l)}>Enable</Button>
                                <Button disabled={!online} onClick={() => void removeLimit(l)}>Delete</Button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {canEditLimits && (
                <>
                  <div className="ic-presets">
                    <span className="rs-group__label">Actual Presets</span>
                    {ACTUAL_PRESETS.map((p) => (
                      <Button key={p.name} disabled={!online} onClick={() => void addPreset(p)}>
                        + {p.name}
                      </Button>
                    ))}
                  </div>
                  <div className="ic-limit-form">
                    <TextField label="Actual limit name" value={actualName} onChange={setActualName} placeholder="e.g. Actual DD <= 10%" maxLength={100} />
                    <Select
                      label="Metric"
                      value={actualMetric}
                      onChange={(v) => {
                        const m = v as RiskLimitMetric;
                        setActualMetric(m);
                        setActualThreshold(String(RISK_LIMIT_METRICS[m].defaultThreshold));
                      }}
                      options={ACTUAL_METRIC_OPTIONS}
                    />
                    <NumberField label="Threshold" value={actualThreshold} onChange={setActualThreshold} allowNegative />
                    <Select label="Severity" value={actualSeverity} onChange={(v) => setActualSeverity(v as RiskLimitSeverity)} options={SEVERITY_OPTIONS} />
                    <TextField label="Policy note" value={actualNote} onChange={setActualNote} maxLength={500} />
                    <Button primary disabled={!online} onClick={() => void addScopedLimit("actual")}>Add Actual Limit</Button>
                  </div>
                </>
              )}
              {actualMsg && <FormMessage kind={actualMsg.kind}>{actualMsg.text}</FormMessage>}
            </section>

            <section className="ic-panel ic-panel--testing">
              <div className="ic-panel__head">
                <h3 className="ic-panel__title">Historical &amp; Model Testing Limits</h3>
                <span className="ic-panel__sub">
                  {testingRows.length} active · Historical VaR, backcast drawdown, and ADV exit tests
                </span>
              </div>
              <LimitTable
                rows={testingRows}
                editable={canEditLimits}
                online={online}
                onEdit={(row) =>
                  setEditing({
                    limit: row,
                    threshold: String(row.threshold),
                    severity: row.severity,
                    note: row.note ?? "",
                  })
                }
                onToggle={(row) => void toggleLimit(row)}
                onRemove={(row) => void removeLimit(row)}
              />
              {pausedTesting.length > 0 && (
                <div className="ic-table">
                  <table>
                    <thead><tr><th>Paused Testing Limit</th><th>Metric</th><th className="ic-num">Threshold</th><th>Actions</th></tr></thead>
                    <tbody>
                      {pausedTesting.map((l) => (
                        <tr key={l.limitId}>
                          <td>{l.name}</td>
                          <td>{RISK_LIMIT_METRICS[l.metric].label}</td>
                          <td className="ic-num">{l.threshold.toFixed(2)}{RISK_LIMIT_METRICS[l.metric].unit}</td>
                          <td>
                            {canEditLimits && (
                              <div className="rs-actions">
                                <Button disabled={!online} onClick={() => void toggleLimit(l)}>Enable</Button>
                                <Button disabled={!online} onClick={() => void removeLimit(l)}>Delete</Button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {canEditLimits && (
                <>
                  <div className="ic-presets">
                    <span className="rs-group__label">Testing Presets</span>
                    {TESTING_PRESETS.map((p) => (
                      <Button key={p.name} disabled={!online} onClick={() => void addPreset(p)}>
                        + {p.name}
                      </Button>
                    ))}
                  </div>
                  <div className="ic-limit-form">
                    <TextField label="Testing limit name" value={testingName} onChange={setTestingName} placeholder="e.g. 1D VaR Test <= 3%" maxLength={100} />
                    <Select
                      label="Testing metric"
                      value={testingMetric}
                      onChange={(v) => {
                        const m = v as RiskLimitMetric;
                        setTestingMetric(m);
                        setTestingThreshold(String(RISK_LIMIT_METRICS[m].defaultThreshold));
                      }}
                      options={TESTING_METRIC_OPTIONS}
                    />
                    <NumberField label="Threshold" value={testingThreshold} onChange={setTestingThreshold} allowNegative />
                    <Select label="Severity" value={testingSeverity} onChange={(v) => setTestingSeverity(v as RiskLimitSeverity)} options={SEVERITY_OPTIONS} />
                    <TextField label="Test note" value={testingNote} onChange={setTestingNote} maxLength={500} />
                    <Button disabled={!online} onClick={() => void addScopedLimit("testing")}>Add Testing Limit</Button>
                  </div>
                </>
              )}
              {testingMsg && <FormMessage kind={testingMsg.kind}>{testingMsg.text}</FormMessage>}
            </section>
          </>
        )}

        {tab === "Perf & Factors" && (
          <section className="ic-panel">
            <div className="ic-panel__head">
              <h3 className="ic-panel__title">Actual Realised Performance &amp; Factor Profile</h3>
              <span className="ic-panel__sub">{actualRisk.observations} daily NAV returns vs {actualRisk.benchmarkSymbol}</span>
            </div>
            <div className="ic-kpi-grid">
              <div className="ic-kpi"><span className="ic-kpi__label">Overall Sharpe</span><span className="ic-kpi__value">{actualRisk.sharpe !== null ? actualRisk.sharpe.toFixed(2) : "—"}</span><span className="ic-kpi__sub">Sortino {actualRisk.sortino !== null ? actualRisk.sortino.toFixed(2) : "—"}</span></div>
              <div className="ic-kpi"><span className="ic-kpi__label">Actual Return</span><span className="ic-kpi__value">{fmtPct(actualRisk.totalReturnPct, 2, true)}</span><span className="ic-kpi__sub">Bench {fmtPct(actualRisk.benchmarkReturnPct, 2, true)}</span></div>
              <div className="ic-kpi"><span className="ic-kpi__label">Current Alpha (Ann.)</span><span className="ic-kpi__value">{fmtPct(actualRisk.alphaAnnPct, 2, true)}</span><span className="ic-kpi__sub">Info Ratio {actualRisk.infoRatio !== null ? actualRisk.infoRatio.toFixed(2) : "—"}</span></div>
              <div className="ic-kpi"><span className="ic-kpi__label">Calmar / TE</span><span className="ic-kpi__value">{actualRisk.calmar !== null ? actualRisk.calmar.toFixed(2) : "—"}</span><span className="ic-kpi__sub">TE {fmtPct(actualRisk.trackingErrorPct, 2)}</span></div>
              <div className="ic-kpi"><span className="ic-kpi__label">Win Rate</span><span className="ic-kpi__value">{fmtPct(actualRisk.winRatePct, 1)}</span><span className="ic-kpi__sub">Obs {actualRisk.observations}d</span></div>
            </div>
            <div className="ic-panel__head">
              <h4 className="ic-panel__title">Windowed Sharpe &amp; Alpha (vs {actualRisk.benchmarkSymbol})</h4>
            </div>
            <div className="ic-table">
              <table>
                <thead>
                  <tr>
                    <th>Window</th>
                    <th className="ic-num">Obs</th>
                    <th className="ic-num">Return %</th>
                    <th className="ic-num">Bench %</th>
                    <th className="ic-num">Active %</th>
                    <th className="ic-num">Vol %</th>
                    <th className="ic-num">Sharpe</th>
                    <th className="ic-num">Alpha (Ann.)</th>
                    <th className="ic-num">Max DD %</th>
                  </tr>
                </thead>
                <tbody>
                  {data.windowedPerf.map((r) => (
                    <tr key={r.window}>
                      <td><strong>{r.label}</strong></td>
                      <td className="ic-num">{r.observations}d</td>
                      <td className="ic-num">{fmtPct(r.returnPct, 2, true)}</td>
                      <td className="ic-num">{fmtPct(r.benchmarkReturnPct, 2, true)}</td>
                      <td className="ic-num">{fmtPct(r.activeReturnPct, 2, true)}</td>
                      <td className="ic-num">{fmtPct(r.annualVolPct, 1)}</td>
                      <td className="ic-num"><strong>{r.sharpe !== null ? r.sharpe.toFixed(2) : "—"}</strong></td>
                      <td className="ic-num">{fmtPct(r.alphaAnnPct, 2, true)}</td>
                      <td className="ic-num">{fmtPct(r.maxDrawdownPct, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {factorSnapshot ? (
              <div className="ic-table">
                <table>
                  <thead><tr><th>Factor</th><th className="ic-num">Exposure</th></tr></thead>
                  <tbody>
                    <tr><td>Market Beta ({factorSnapshot.marketProxy})</td><td className="ic-num">{factorSnapshot.marketBeta.toFixed(2)}x</td></tr>
                    {factorSnapshot.industryBetas.map((ib) => (
                      <tr key={ib.etf}><td>Industry {ib.etf} ({ib.sector})</td><td className="ic-num">{ib.beta.toFixed(2)}x</td></tr>
                    ))}
                    <tr><td>Rates Beta (TLT ⊥ M,I)</td><td className="ic-num">{factorSnapshot.ratesBeta !== null ? `${factorSnapshot.ratesBeta.toFixed(2)}x` : "—"}</td></tr>
                    <tr><td>Model R²</td><td className="ic-num">{(factorSnapshot.r2 * 100).toFixed(1)}%</td></tr>
                    <tr><td>Systematic / Idiosyncratic Variance</td><td className="ic-num">{factorSnapshot.systematicPct.toFixed(1)}% / {factorSnapshot.idioPct.toFixed(1)}%</td></tr>
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="ic-empty">Insufficient aligned price history for current factor decomposition.</p>
            )}
          </section>
        )}

        {tab !== "Limits" && tab !== "Perf & Factors" && (
          meetError ? (
            <ErrorState message="PM escalations unavailable" details={meetError} onRetry={meetings.reload} />
          ) : (
            <Referrals key={tab} items={tab === "History" ? history : items} history={tab === "History"} reload={meetings.reload} />
          )
        )}
      </article>
    </div>
  );
}
