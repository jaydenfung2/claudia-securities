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
  RISK_LIMIT_METRIC_ORDER,
  RISK_LIMIT_METRICS,
  RISK_LIMIT_PRESETS,
  type RiskLimit,
  type RiskLimitMetric,
  type RiskLimitPreset,
  type RiskLimitSeverity,
} from "../../risk/types";
import { fmtGbp, fmtPct, useRiskData } from "../../risk/useRiskData";
import { Chart } from "./Charts";
import { Referrals } from "./Referrals";
import { committeePdf } from "../pdf";
import { committeeRisk, escalations, limitValues, type Bar } from "../report";
import "../ic.css";

const METRIC_OPTIONS = RISK_LIMIT_METRIC_ORDER.map((metric) => ({
  value: metric,
  label: `[${RISK_LIMIT_METRICS[metric].category === "Actual Performance" ? "Actual" : RISK_LIMIT_METRICS[metric].category === "Portfolio Structure" ? "Structure" : "Hist"}] ${RISK_LIMIT_METRICS[metric].label}`,
}));

const SEVERITY_OPTIONS: { value: RiskLimitSeverity; label: string }[] = [
  { value: "warn", label: "Warn" },
  { value: "breach", label: "Breach" },
];

export default function Committee() {
  const [revision, refresh] = useState(0);
  return <Report key={revision} reload={() => refresh((n) => n + 1)} />;
}

function Report({ reload }: { reload: () => void }) {
  const data = useRiskData();
  const meetings = useApi<{ items: MeetingItem[] }>("/api/meet");
  const openCommand = useOpenCommand();
  const canEditLimits = useHasRole("research");
  const online = useConnectivityStore((s) => s.online);

  const [tab, setTab] = useState("Overview");
  const [pdfError, setPdfError] = useState(false);

  // Limit editor state
  const [newName, setNewName] = useState("");
  const [newMetric, setNewMetric] = useState<RiskLimitMetric>("actual_drawdown_pct");
  const [newThreshold, setNewThreshold] = useState("10");
  const [newSeverity, setNewSeverity] = useState<RiskLimitSeverity>("breach");
  const [newNote, setNewNote] = useState("");
  const [editing, setEditing] = useState<{ limit: RiskLimit; threshold: string; severity: RiskLimitSeverity; note: string } | null>(null);
  const [limitMsg, setLimitMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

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

  const { summary, rows, complete, exceptions, holdings, exposure } = useMemo(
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

  const breachCount = rows.filter((r) => r.status === "Breach").length;
  const warnCount = rows.filter((r) => r.status === "Warning").length;
  const postureLabel = breachCount > 0 ? `${breachCount} Breach${breachCount === 1 ? "" : "es"}` : warnCount > 0 ? `${warnCount} Warning${warnCount === 1 ? "" : "s"}` : "Within Mandate";
  const postureClass = breachCount > 0 ? "ic-posture--breach" : warnCount > 0 ? "ic-posture--warn" : "ic-posture--ok";

  const factorBars: Bar[] = factorSnapshot
    ? [
        { name: `Mkt (${factorSnapshot.marketProxy})`, value: factorSnapshot.marketBeta },
        ...factorSnapshot.industryBetas.slice(0, 3).map((ib) => ({ name: ib.etf, value: ib.beta })),
        ...(factorSnapshot.ratesBeta !== null ? [{ name: "Rates (TLT)", value: factorSnapshot.ratesBeta }] : []),
      ]
    : [];

  const stats: [string, string][] = [
    ["NAV", fmtGbp(complete ? navGbp : null)],
    ["Gross / Net", `${fmtPct(complete ? summary.grossExposurePct : null, 0)} / ${fmtPct(complete ? summary.netExposurePct : null, 0, true)}`],
    ["Overall Sharpe", actualRisk.sharpe !== null ? actualRisk.sharpe.toFixed(2) : "—"],
    ["Current Alpha (Ann.)", actualRisk.alphaAnnPct !== null ? fmtPct(actualRisk.alphaAnnPct, 2, true) : "—"],
    ["Current DD (Actual)", actualRisk.currentDrawdownPct !== null ? fmtPct(actualRisk.currentDrawdownPct, 2) : "—"],
    ["Actual Ann. Vol", actualRisk.annualVolPct !== null ? fmtPct(actualRisk.annualVolPct, 1) : "—"],
    ["Top-5 Conc", fmtPct(complete ? structure.top5ConcentrationPct : null, 1)],
    ["Exceptions", String(exceptions.length)],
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
        stats,
        exposure,
        holdings,
        factorBars,
        rows,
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

  async function addLimit() {
    setLimitMsg(null);
    const meta = RISK_LIMIT_METRICS[newMetric];
    const threshold = Number(newThreshold);
    if (!newName.trim()) return setLimitMsg({ kind: "error", text: "Enter a limit name." });
    if (!Number.isFinite(threshold) || (!meta.allowNegative && threshold < 0) || (!meta.allowNegative && !meta.allowZero && threshold <= 0)) {
      return setLimitMsg({ kind: "error", text: `Enter a valid threshold for ${meta.label}.` });
    }
    try {
      await api.post("/api/risk/limits", {
        name: newName.trim(),
        metric: newMetric,
        threshold,
        severity: newSeverity,
        active: true,
        note: newNote.trim() || null,
      });
      setNewName("");
      setNewNote("");
      setLimitMsg({ kind: "success", text: "Added mandate risk limit." });
      data.reloadLimits();
    } catch (e) {
      setLimitMsg({ kind: "error", text: errorText(e) });
    }
  }

  async function addPreset(preset: RiskLimitPreset) {
    setLimitMsg(null);
    try {
      await api.post("/api/risk/limits", {
        name: preset.name,
        metric: preset.metric,
        threshold: preset.threshold,
        severity: preset.severity,
        active: true,
        note: preset.note,
      });
      setLimitMsg({ kind: "success", text: `Added preset: ${preset.name}.` });
      data.reloadLimits();
    } catch (e) {
      setLimitMsg({ kind: "error", text: errorText(e) });
    }
  }

  async function saveEdit() {
    if (!editing) return;
    setLimitMsg(null);
    const threshold = Number(editing.threshold);
    if (!Number.isFinite(threshold)) return setLimitMsg({ kind: "error", text: "Invalid threshold." });
    try {
      await api.patch(`/api/risk/limits/${encodeURIComponent(editing.limit.limitId)}`, {
        version: editing.limit.version,
        threshold,
        severity: editing.severity,
        note: editing.note.trim() || null,
      });
      setEditing(null);
      setLimitMsg({ kind: "success", text: "Updated risk limit." });
      data.reloadLimits();
    } catch (e) {
      setLimitMsg({ kind: "error", text: errorText(e) });
    }
  }

  async function toggleLimit(l: RiskLimit) {
    setLimitMsg(null);
    try {
      await api.patch(`/api/risk/limits/${encodeURIComponent(l.limitId)}`, {
        version: l.version,
        active: !l.active,
      });
      data.reloadLimits();
    } catch (e) {
      setLimitMsg({ kind: "error", text: errorText(e) });
    }
  }

  async function removeLimit(l: RiskLimit) {
    setLimitMsg(null);
    try {
      await api.delete(`/api/risk/limits/${encodeURIComponent(l.limitId)}`);
      data.reloadLimits();
    } catch (e) {
      setLimitMsg({ kind: "error", text: errorText(e) });
    }
  }

  const tabs = ["Overview", "Limits", "Perf & Factors", "Open", "History"];

  return (
    <div className="page">
      <div className="rs-head">
        <div className="rs-actions">
          {tabs.map((name) => (
            <Button
              key={name}
              aria-pressed={name === tab}
              className={tab === name ? "rs-on" : ""}
              onClick={() => setTab(name)}
            >
              {name}
              {name === "Open" ? " (" + items.length + ")" : ""}
            </Button>
          ))}
        </div>
        <div className="rs-actions">
          <Button onClick={() => openCommand("RISK", { mode: "tab" })}>RISK</Button>
          <Button onClick={() => openCommand("PNL", { subpage: "FACTOR", mode: "tab" })}>PNL FACTOR</Button>
          <Button onClick={() => openCommand("REPORT", { subpage: "WEEKLY", mode: "tab" })}>Weekly PDF</Button>
          <Button onClick={reload}>Refresh</Button>
          <Button primary onClick={(e) => download(e.currentTarget.ownerDocument)}>
            Download PDF
          </Button>
        </div>
      </div>

      {pdfError && <p role="alert">Could not create the PDF. Refresh and retry.</p>}

      <article className="ic-report">
        <div className="ic-banner">
          <div>
            <h2 className="rs-head__title">Investment committee report</h2>
            <p className="rs-head__sub">{report.fund} / {prepared}</p>
          </div>
          <span className={`ic-posture ${postureClass}`}>{postureLabel}</span>
        </div>

        {tab === "Overview" && (
          <>
            <div className="rs-strip">
              {stats.map(([label, value]) => (
                <div className="rs-cell" key={label}>
                  <span className="rs-cell__label">{label}</span>
                  <span className="rs-cell__value">{value}</span>
                </div>
              ))}
            </div>

            {warning ? (
              <p role="status">{warning}</p>
            ) : (
              <div className="ic-grid-2">
                <Chart title="Exposure / % NAV" bars={exposure} />
                <Chart title="Largest positions / % NAV" bars={holdings} />
                {factorBars.length > 0 ? (
                  <Chart title="Current factor betas (x)" bars={factorBars} />
                ) : (
                  <div className="ic-chart">
                    <h3 className="rs-card__title">Current factor exposures</h3>
                    <p className="rs-note">Insufficient aligned factor series to compute current betas.</p>
                  </div>
                )}
                <div className="ic-chart">
                  <h3 className="rs-card__title">Actual vs Backcast Risk ({actualRisk.benchmarkSymbol})</h3>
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
                        <tr><td>Current Drawdown</td><td className="ic-num">{fmtPct(actualRisk.currentDrawdownPct, 2)}</td><td className="ic-num">—</td></tr>
                        <tr><td>Realised Beta</td><td className="ic-num">{actualRisk.beta !== null ? `${actualRisk.beta.toFixed(2)}x` : "—"}</td><td className="ic-num">{factorSnapshot ? `${factorSnapshot.marketBeta.toFixed(2)}x` : "—"}</td></tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {tab === "Perf & Factors" && (
          <div className="rs-card">
            <h3 className="rs-card__title">Actual Realised Performance &amp; Factor Profile</h3>
            <div className="rs-strip">
              <div className="rs-cell"><span className="rs-cell__label">Observations</span><span className="rs-cell__value">{actualRisk.observations}d</span></div>
              <div className="rs-cell"><span className="rs-cell__label">Actual Return</span><span className="rs-cell__value">{fmtPct(actualRisk.totalReturnPct, 2, true)}</span></div>
              <div className="rs-cell"><span className="rs-cell__label">Benchmark ({actualRisk.benchmarkSymbol})</span><span className="rs-cell__value">{fmtPct(actualRisk.benchmarkReturnPct, 2, true)}</span></div>
              <div className="rs-cell"><span className="rs-cell__label">Overall Sharpe</span><span className="rs-cell__value">{actualRisk.sharpe !== null ? actualRisk.sharpe.toFixed(2) : "—"}</span></div>
              <div className="rs-cell"><span className="rs-cell__label">Current Alpha (Ann.)</span><span className="rs-cell__value">{fmtPct(actualRisk.alphaAnnPct, 2, true)}</span></div>
              <div className="rs-cell"><span className="rs-cell__label">Sortino</span><span className="rs-cell__value">{actualRisk.sortino !== null ? actualRisk.sortino.toFixed(2) : "—"}</span></div>
              <div className="rs-cell"><span className="rs-cell__label">Calmar</span><span className="rs-cell__value">{actualRisk.calmar !== null ? actualRisk.calmar.toFixed(2) : "—"}</span></div>
              <div className="rs-cell"><span className="rs-cell__label">Info Ratio</span><span className="rs-cell__value">{actualRisk.infoRatio !== null ? actualRisk.infoRatio.toFixed(2) : "—"}</span></div>
              <div className="rs-cell"><span className="rs-cell__label">Tracking Error</span><span className="rs-cell__value">{fmtPct(actualRisk.trackingErrorPct, 2)}</span></div>
              <div className="rs-cell"><span className="rs-cell__label">Win Rate</span><span className="rs-cell__value">{fmtPct(actualRisk.winRatePct, 1)}</span></div>
            </div>
            <h4 className="rs-card__title">Windowed Sharpe &amp; Alpha (vs {actualRisk.benchmarkSymbol})</h4>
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
              <p className="rs-note">Insufficient aligned price history for current factor decomposition.</p>
            )}
          </div>
        )}

        {(tab === "Overview" || tab === "Limits") && (
          <div className="rs-card">
            <h3 className="rs-card__title">Active risk limits ({rows.length})</h3>
            {rows.length === 0 ? (
              <p>No active limits.</p>
            ) : (
              <div className="ic-table">
                <table>
                  <thead>
                    <tr>
                      <th>Limit</th>
                      <th>Category</th>
                      <th>Rule</th>
                      <th>Actual</th>
                      <th>Limit used</th>
                      <th>Status</th>
                      {tab === "Limits" && canEditLimits && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const v = limitValues(row);
                      return (
                        <tr key={row.limitId}>
                          <td><strong>{row.name}</strong></td>
                          <td><span className="rs-tag">{row.category === "Actual Performance" ? "Actual" : row.category === "Portfolio Structure" ? "Structure" : "Hist"}</span></td>
                          <td>{v.threshold}</td>
                          <td>{v.actual}</td>
                          <td>
                            {v.used === null ? (
                              "-"
                            ) : (
                              <progress
                                value={v.used}
                                max={100}
                                aria-label={row.name}
                                className={row.status === "Breach" ? "breached" : ""}
                              />
                            )}
                          </td>
                          <td>
                            <strong className={row.status === "Breach" ? "rs-down" : row.status === "Warning" ? "rs-accent" : undefined}>
                              {row.status}
                            </strong>
                          </td>
                          {tab === "Limits" && canEditLimits && (
                            <td>
                              <div className="rs-actions">
                                <Button
                                  disabled={!online}
                                  onClick={() =>
                                    setEditing({
                                      limit: row,
                                      threshold: String(row.threshold),
                                      severity: row.severity,
                                      note: row.note ?? "",
                                    })
                                  }
                                >
                                  Edit
                                </Button>
                                <Button disabled={!online} onClick={() => void toggleLimit(row)}>Pause</Button>
                                <Button disabled={!online} onClick={() => void removeLimit(row)}>Delete</Button>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {tab === "Limits" && limits.some((l) => !l.active) && (
              <>
                <h4 className="rs-card__title">Paused limits ({limits.filter((l) => !l.active).length})</h4>
                <div className="ic-table">
                  <table>
                    <thead><tr><th>Limit</th><th>Metric</th><th>Threshold</th><th>Actions</th></tr></thead>
                    <tbody>
                      {limits.filter((l) => !l.active).map((l) => (
                        <tr key={l.limitId}>
                          <td>{l.name}</td>
                          <td>{RISK_LIMIT_METRICS[l.metric].label}</td>
                          <td>{l.threshold.toFixed(2)}{RISK_LIMIT_METRICS[l.metric].unit}</td>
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
              </>
            )}

            {tab === "Limits" && editing && (
              <div className="rs-controls">
                <span className="rs-group__label">Editing: {editing.limit.name}</span>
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
            )}

            {tab === "Limits" && canEditLimits && (
              <>
                <div className="ic-presets">
                  <span className="rs-group__label">Quick Presets</span>
                  {RISK_LIMIT_PRESETS.map((p) => (
                    <Button key={p.name} disabled={!online} onClick={() => void addPreset(p)}>
                      + {p.name}
                    </Button>
                  ))}
                </div>
                <div className="rs-controls">
                  <TextField label="Limit name" value={newName} onChange={setNewName} placeholder="e.g. Actual DD <= 10%" maxLength={100} />
                  <Select
                    label="Metric"
                    value={newMetric}
                    onChange={(v) => {
                      const m = v as RiskLimitMetric;
                      setNewMetric(m);
                      setNewThreshold(String(RISK_LIMIT_METRICS[m].defaultThreshold));
                    }}
                    options={METRIC_OPTIONS}
                  />
                  <NumberField label="Threshold" value={newThreshold} onChange={setNewThreshold} allowNegative />
                  <Select label="Severity" value={newSeverity} onChange={(v) => setNewSeverity(v as RiskLimitSeverity)} options={SEVERITY_OPTIONS} />
                  <TextField label="Policy note" value={newNote} onChange={setNewNote} maxLength={500} />
                  <Button primary disabled={!online} onClick={() => void addLimit()}>Add Limit</Button>
                </div>
              </>
            )}

            {limitMsg && <FormMessage kind={limitMsg.kind}>{limitMsg.text}</FormMessage>}
            <p className="rs-note">
              Actual performance uses {actualRisk.observations} daily NAV returns vs {actualRisk.benchmarkSymbol}. Historical VaR uses 252 trading days ({summary.observations} aligned returns).
            </p>
          </div>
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
