import { useEffect, useMemo, useState } from "react";
import { useApi } from "@shared/api";
import { formatTimestamp, todayUk } from "@shared/format";
import {
  Button,
  ErrorState,
  LoadingRows,
  useOpenCommand,
  useSetSubpage,
  useWindowStatus,
} from "@shared/ui";
import type { MeetingItem } from "../../meet/types";
import { fmtGbp, fmtPct, useRiskData } from "../../risk/useRiskData";
import { Chart } from "./Charts";
import { Referrals } from "./Referrals";
import { committeePdf } from "../pdf";
import { committeeRisk, escalations, limitValues, type Bar, type RiskRow } from "../report";
import "../ic.css";

export type IcSection = "OVERVIEW" | "LIMIT" | "FACTORS" | "OPEN" | "HISTORY";

const SECTION_ITEMS: { key: IcSection; label: string }[] = [
  { key: "OVERVIEW", label: "Overview" },
  { key: "LIMIT", label: "Limit" },
  { key: "FACTORS", label: "Factors" },
  { key: "OPEN", label: "Open" },
  { key: "HISTORY", label: "History" },
];

export default function Committee() {
  return <CommitteeView section="OVERVIEW" />;
}

export function CommitteeView({ section = "OVERVIEW" }: { section?: IcSection }) {
  const [revision, refresh] = useState(0);
  return <Report key={revision} initialSection={section} reload={() => refresh((n) => n + 1)} />;
}

function LimitStatusTable({
  rows,
  showNotes,
}: {
  rows: RiskRow[];
  showNotes: boolean;
}) {
  if (rows.length === 0) return <p className="rs-note">No active limits in this section.</p>;
  return (
    <div className="ic-table">
      <table>
        <thead>
          <tr>
            <th>Limit</th>
            <th>Category</th>
            <th className="ic-num">Rule</th>
            <th className="ic-num">Current</th>
            <th>Limit used</th>
            <th>Status</th>
            {showNotes && <th>Note</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const v = limitValues(row);
            return (
              <tr key={row.limitId}>
                <td><strong>{row.name}</strong></td>
                <td><span className="rs-tag">{row.category === "Actual Performance" ? "Perf" : row.category === "Portfolio Structure" ? "Structure" : "Hist"}</span></td>
                <td className="ic-num">{v.threshold}</td>
                <td className="ic-num">{v.actual}</td>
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
                  <strong className={row.status === "Breach" ? "rs-down" : row.status === "Warning" ? "rs-accent" : row.status === "Within limit" ? "rs-up" : "rs-muted"}>
                    {row.status}
                  </strong>
                </td>
                {showNotes && <td className="rs-muted">{row.note ?? "—"}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Report({ initialSection, reload }: { initialSection: IcSection; reload: () => void }) {
  const data = useRiskData();
  const meetings = useApi<{ items: MeetingItem[] }>("/api/meet");
  const openCommand = useOpenCommand();
  const setSubpage = useSetSubpage();

  const [activeSection, setActiveSection] = useState<IcSection>(initialSection);
  const [pdfError, setPdfError] = useState(false);

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);

  const selectSection = (next: IcSection) => {
    setActiveSection(next);
    setSubpage(next === "OVERVIEW" ? "" : next);
  };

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

  const items = escalations(meetings.data?.items ?? []);
  const coreError = report.error;
  const meetError = meetings.error?.message ?? null;
  const pending = report.pending || data.loading || data.historyLoading;

  useWindowStatus({
    source: `IC ${activeSection} / RISK / MEET`,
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

  const overviewStats: [string, string][] = [
    ["NAV", fmtGbp(complete ? navGbp : null)],
    ["Gross / Net", `${fmtPct(complete ? summary.grossExposurePct : null, 0)} / ${fmtPct(complete ? summary.netExposurePct : null, 0, true)}`],
    ["Cash Buffer", fmtPct(complete ? structure.cashPct : null, 1)],
    ["Overall Sharpe", actualRisk.sharpe !== null ? actualRisk.sharpe.toFixed(2) : "—"],
    ["Ann. Alpha", actualRisk.alphaAnnPct !== null ? fmtPct(actualRisk.alphaAnnPct, 2, true) : "—"],
    ["Current / Max DD", `${fmtPct(actualRisk.currentDrawdownPct, 1)} / ${fmtPct(actualRisk.maxDrawdownPct, 1)}`],
    ["Actual Alerts", String(actualExceptions.length)],
    ["Open Escalations", String(items.length)],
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

  return (
    <div className="page">
      <div className="rs-head">
        <div className="rs-actions">
          {SECTION_ITEMS.map(({ key, label }) => (
            <Button
              key={key}
              aria-pressed={activeSection === key}
              className={activeSection === key ? "rs-on" : ""}
              onClick={() => selectSection(key)}
            >
              {key === "OPEN" ? `${label} (${items.length})` : label}
            </Button>
          ))}
        </div>
        <div className="rs-actions">
          <Button onClick={() => openCommand("LIMITS", { mode: "tab" })}>Manage Limits</Button>
          <Button onClick={() => openCommand("RISK", { mode: "tab" })}>RISK</Button>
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

        {activeSection === "OVERVIEW" && (
          <>
            <div className="rs-strip">
              {overviewStats.map(([label, value]) => (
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
                  <Chart title="Current factor betas (x)" bars={factorBars} format={(v) => `${v.toFixed(2)}x`} />
                ) : (
                  <div className="ic-chart">
                    <h3 className="rs-card__title">Current factor betas (x)</h3>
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
                        <tr><td>Market Beta</td><td className="ic-num">{actualRisk.beta !== null ? `${actualRisk.beta.toFixed(2)}x` : "—"}</td><td className="ic-num">{factorSnapshot ? `${factorSnapshot.marketBeta.toFixed(2)}x` : "—"}</td></tr>
                        <tr><td>1D VaR (95%)</td><td className="ic-num">—</td><td className="ic-num">{summary.observations >= 2 ? fmtPct(summary.historical1d95.varPct, 2) : "—"}</td></tr>
                        <tr><td>Top-5 Conc</td><td className="ic-num">{fmtPct(complete ? structure.top5ConcentrationPct : null, 1)}</td><td className="ic-num">—</td></tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {(activeSection === "OVERVIEW" || activeSection === "LIMIT") && (
          <>
            <div className="rs-card">
              <div className="rs-head">
                <div>
                  <h3 className="rs-card__title">Actual Mandate Limits</h3>
                  <span className="rs-head__sub">{actualRows.length} active · Realised NAV ({actualRisk.observations}d) &amp; live structure</span>
                </div>
                <Button onClick={() => openCommand("LIMITS", { subpage: "ACTUAL", mode: "tab" })}>Manage Actual</Button>
              </div>
              <LimitStatusTable rows={actualRows} showNotes={activeSection === "LIMIT"} />
            </div>

            <div className="rs-card">
              <div className="rs-head">
                <div>
                  <h3 className="rs-card__title">Historical &amp; Model Testing Limits</h3>
                  <span className="rs-head__sub">{testingRows.length} active · Historical backcast ({summary.observations}d) &amp; ADV liquidity tests</span>
                </div>
                <Button onClick={() => openCommand("LIMITS", { subpage: "HIST", mode: "tab" })}>Manage Historical</Button>
              </div>
              <LimitStatusTable rows={testingRows} showNotes={activeSection === "LIMIT"} />
            </div>
          </>
        )}

        {activeSection === "FACTORS" && (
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
            <h4 className="rs-card__title">Multi-Factor Exposures</h4>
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

        {(activeSection === "OVERVIEW" || activeSection === "OPEN" || activeSection === "HISTORY") && (
          meetError ? (
            <ErrorState message="PM escalations unavailable" details={meetError} onRetry={meetings.reload} />
          ) : (
            <Referrals
              key={activeSection}
              items={activeSection === "HISTORY" ? history : items}
              history={activeSection === "HISTORY"}
              reload={meetings.reload}
            />
          )
        )}
      </article>
    </div>
  );
}
