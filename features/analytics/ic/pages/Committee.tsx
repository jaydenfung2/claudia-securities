import { useMemo, useRef, useState } from "react";
import { useApi } from "@shared/api";
import { formatTimestamp, todayUk } from "@shared/format";
import { Button, ErrorState, LoadingRows, useWindowStatus } from "@shared/ui";
import type { MeetingItem } from "../../meet/types";
import { fmtGbp, fmtPct, useRiskData } from "../../risk/useRiskData";
import { committeeRisk, escalations } from "../report";
import "../ic.css";

function downloadReport(article: HTMLElement) {
  const doc = article.ownerDocument;
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
    <title>Investment committee report</title>
    <style>
      body {font: 11pt system-ui; max-width: 960px; margin: 2em auto; overflow-wrap: anywhere}
      section, tr {break-inside: avoid} h3 {break-after: avoid}
      .rs-strip {display: flex; flex-wrap: wrap; gap: 1em}
      .rs-cell__value {display: block; font-weight: bold}
      table {width: 100%; border-collapse: collapse; text-align: left}
      td, th {border-bottom: 1px solid; padding: 5px}
      p {white-space: pre-wrap}
    </style><body>${article.outerHTML}</body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  const link = doc.createElement("a");
  link.href = url;
  link.download = `committee-${todayUk()}.html`;
  doc.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Committee() {
  const [revision, refresh] = useState(0);
  return <Report key={revision} reload={() => refresh((n) => n + 1)} />;
}

function Report({ reload }: { reload: () => void }) {
  const data = useRiskData();
  const meetings = useApi<{ items: MeetingItem[] }>("/api/meet");
  const ref = useRef<HTMLElement>(null);
  const { positions, navGbp, returnSeries, adv20BySymbol, limits, unpricedCount, report } = data;
  const { summary, rows, complete, exceptions } = useMemo(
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

  const stats = [
    ["NAV", fmtGbp(complete ? navGbp : null)],
    ["Gross", fmtPct(complete ? summary.grossExposurePct : null)],
    ["Net", fmtPct(complete ? summary.netExposurePct : null)],
    ["Largest weight", fmtPct(complete ? summary.maxWeightPct : null)],
    ["Exceptions", exceptions.length],
    ["Unavailable limits", rows.filter((row) => row.status === "Unavailable").length],
  ];

  return (
    <div className="page">
      <div className="rs-actions">
        <Button onClick={reload}>Refresh</Button>
        <Button primary onClick={() => ref.current && downloadReport(ref.current)}>Download printable HTML</Button>
      </div>
      <article ref={ref} className="ic-report">
        <h2 className="rs-head__title">Investment committee report</h2>
        <p className="rs-head__sub">{report.fund} · Prepared {formatTimestamp(new Date().toISOString())}
          {report.pricesAt && <> · Oldest quote fetch {formatTimestamp(report.pricesAt)}</>}
        </p>
        <div className="rs-strip">
          {stats.map(([label, value]) => (
            <div className="rs-cell" key={label}>
              <span className="rs-cell__label">{label}</span>
              <span className="rs-cell__value">{value}</span>
            </div>
          ))}
        </div>
        {!complete && <p role="status">{positions.length + unpricedCount === 0
          ? "No open positions."
          : "Exposure checks unavailable. Review missing quotes, FX or NAV in RISK."}</p>}
        <h3 className="rs-card__title">Active risk limits ({rows.length})</h3>
        {rows.length === 0 ? <p>No active limits.</p> : (
          <div className="ic-table">
            <table>
              <thead><tr><th>Limit</th><th>Metric</th><th>Threshold</th><th>Actual</th><th>Status</th></tr></thead>
              <tbody>{rows.map((row) => {
                const days = row.metric === "days_to_liquidate";
                return (
                  <tr key={row.limitId}>
                    <td>{row.name}</td><td>{row.metricName}</td>
                    <td>{row.threshold}{days ? "d" : "%"}</td>
                    <td>{days && row.actual !== null ? `${row.actual.toFixed(2)}d` : fmtPct(row.actual)}</td>
                    <td><strong className={row.status === "Breach" ? "rs-down" : undefined}>{row.status}</strong></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
        <p className="rs-note">RISK · 252 trading days · {summary.observations} aligned returns. Unavailable checks require review.</p>
        <h3 className="rs-card__title">PM escalations ({items.length})</h3>
        {items.length === 0 && <p>No escalations from MEET.</p>}
        {items.map((item) => (
          <section key={item.id} className="rs-card">
            <div className="rs-head__sub">{item.date} · {item.symbol ?? "Fund"} · {item.createdBy}</div>
            <h4 className="rs-card__title">{item.title}</h4>
            {item.note && <p>{item.note}</p>}
            <p><strong>{item.decidedBy ?? "PM"} · </strong>{item.decision || "No rationale recorded."}</p>
          </section>
        ))}
      </article>
    </div>
  );
}
