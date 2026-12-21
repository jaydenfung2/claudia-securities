import { useMemo, useState } from "react";
import { useApi } from "@shared/api";
import { formatTimestamp, todayUk } from "@shared/format";
import { Button, ErrorState, LoadingRows, useWindowStatus } from "@shared/ui";
import type { MeetingItem } from "../../meet/types";
import { fmtGbp, fmtPct, useRiskData } from "../../risk/useRiskData";
import { Chart } from "./Charts";
import { Referrals } from "./Referrals";
import { committeePdf } from "../pdf";
import { committeeRisk, escalations, limitValues } from "../report";
import "../ic.css";

export default function Committee() {
  const [revision, refresh] = useState(0);
  return <Report key={revision} reload={() => refresh((n) => n + 1)} />;
}

function Report({ reload }: { reload: () => void }) {
  const data = useRiskData();
  const meetings = useApi<{ items: MeetingItem[] }>("/api/meet");
  const [tab, setTab] = useState("Overview");
  const [pdfError, setPdfError] = useState(false);
  const history = (meetings.data?.items ?? []).filter(m => m.icResult)
    .sort((a,b) => (b.icAt ?? "").localeCompare(a.icAt ?? ""));
  const { positions, navGbp, returnSeries, adv20BySymbol, limits, unpricedCount, report } = data;
  const { summary, rows, complete, exceptions, holdings, exposure } = useMemo(
    () => committeeRisk({ positions, navGbp, returnSeries, adv20BySymbol, limits, unpricedCount }, report.incompletePrices),
    [positions, navGbp, returnSeries, adv20BySymbol, limits, unpricedCount, report.incompletePrices],
  );
  const items = escalations(meetings.data?.items ?? []);
  const error = report.error ?? meetings.error?.message;
  const pending = report.pending || data.loading || data.historyLoading || meetings.loading;
  useWindowStatus({
    source: "RISK / MEET",
    rows: rows.length + items.length,
    updatedAt: meetings.updatedAt,
    stale: Boolean(error || report.incompletePrices),
  });

  if (error) return <ErrorState message="Committee report unavailable" details={error} onRetry={reload} />;
  if (pending) return <LoadingRows rows={6} />;

  const stats: [string, string][] = [
    ["NAV", fmtGbp(complete ? navGbp : null)],
    ["Gross", fmtPct(complete ? summary.grossExposurePct : null)],
    ["Net", fmtPct(complete ? summary.netExposurePct : null)],
    ["Largest weight", fmtPct(complete ? summary.maxWeightPct : null)],
    ["Exceptions", String(exceptions.length)],
    ["Unavailable limits", String(rows.filter((row) => row.status === "Unavailable").length)],
  ];


  const warning = complete ? "" : positions.length + unpricedCount === 0
    ? "No open positions." : "Exposure unavailable. Check prices, FX and NAV in RISK.";
  const prepared = "Prepared " + formatTimestamp(new Date().toISOString()) +
    (report.pricesAt ? " / Oldest quote fetch " + formatTimestamp(report.pricesAt) : "");
  function download(doc: Document) {
    setPdfError(false);
    try {
      const pdf = committeePdf(doc, { fund: report.fund, prepared, stats, exposure, holdings, rows, items, warning });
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
          {["Overview", "Limits", "Open", "History"].map(name =>
            <Button key={name} aria-pressed={name === tab} className={tab === name ? "rs-on" : ""}
              onClick={() => setTab(name)}>{name}{name === "Open" ? " (" + items.length + ")" : ""}</Button>)}
        </div>
        <div className="rs-actions">
          <Button onClick={reload}>Refresh</Button>
          <Button primary onClick={e => download(e.currentTarget.ownerDocument)}>Download PDF</Button>
        </div>
      </div>
      {pdfError && <p role="alert">Could not create the PDF. Refresh and retry.</p>}
      <article className="ic-report">
        <h2 className="rs-head__title">Investment committee report</h2>
        <p className="rs-head__sub">{report.fund} / {prepared}</p>
        {tab === "Overview" && <>
          <div className="rs-strip">
            {stats.map(([label, value]) => <div className="rs-cell" key={label}>
              <span className="rs-cell__label">{label}</span>
              <span className="rs-cell__value">{value}</span>
            </div>)}
          </div>
          {warning ? <p role="status">{warning}</p> : <div className="ic-charts">
            <Chart title="Exposure / % NAV" bars={exposure} />
            <Chart title="Largest positions / % NAV" bars={holdings} />
          </div>}
        </>}
        {(tab === "Overview" || tab === "Limits") && <>
          <h3 className="rs-card__title">Active risk limits ({rows.length})</h3>
          {rows.length === 0 ? <p>No active limits.</p> : <div className="ic-table">
            <table>
              <thead><tr><th>Limit</th><th>Metric</th><th>Threshold</th><th>Actual</th><th>Limit used</th><th>Status</th></tr></thead>
              <tbody>{rows.map(row => {
                const v = limitValues(row);
                return <tr key={row.limitId}>
                  <td>{row.name}</td><td>{row.metricName}</td><td>{v.threshold}</td><td>{v.actual}</td>
                  <td>{v.used === null ? "-" : <progress value={v.used} max={100} aria-label={row.name}
                    className={row.status === "Breach" ? "breached" : ""} />}</td>
                  <td><strong className={row.status === "Breach" ? "rs-down" : undefined}>{row.status}</strong></td>
                </tr>;
              })}</tbody>
            </table>
          </div>}
          <p className="rs-note">RISK / 252 trading days / {summary.observations} aligned returns. Unavailable checks require review.</p>
        </>}
        {tab !== "Limits" && <Referrals key={tab} items={tab === "History" ? history : items}
          history={tab === "History"} reload={meetings.reload} />}
      </article>
    </div>
  );
}
