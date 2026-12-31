import { useMemo, useState } from "react";
import { useApi, usePortfolio, type Position, type SyncSecurity } from "@shared/api";
import { todayUk } from "@shared/format";
import { refreshPrices, usePrices } from "@shared/market";
import {
  Button,
  DataTable,
  EmptyState,
  FormMessage,
  LoadingRows,
  TickerLink,
  useOpenCommand,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { runDataReconciliation, type ReconCheckSummary, type ReconFinding } from "../dataHealth";
import { appendCheckLog } from "../localCheckLog";
import "../data.css";

export default function Reconcile() {
  const setSubpage = useSetSubpage();
  const openCommand = useOpenCommand();
  const [msg, setMsg] = useState<{ kind: "success" | "info"; text: string } | null>(null);
  const pf = usePortfolio();
  const posPath = pf.portfolio ? `/api/portfolio/${encodeURIComponent(pf.portfolio.portfolioId)}/positions` : null;
  const posRes = useApi<Position[]>(posPath);
  const secRes = useApi<SyncSecurity[]>("/api/securities");

  const positions = useMemo(() => posRes.data ?? [], [posRes.data]);
  const securities = useMemo(() => secRes.data ?? [], [secRes.data]);
  const allIds = useMemo(() => {
    const set = new Set<string>();
    for (const p of positions) if (p.exchange.toUpperCase() !== "CASH") set.add(p.securityId);
    for (const s of securities) if (s.exchange.toUpperCase() !== "CASH") set.add(s.securityId);
    return [...set];
  }, [positions, securities]);
  const prices = usePrices(allIds);

  const report = useMemo(
    () =>
      runDataReconciliation({
        securities,
        positions,
        quotes: prices.quotes,
        fx: prices.fx,
        refDateIso: todayUk(),
      }),
    [securities, positions, prices.quotes, prices.fx],
  );

  useWindowStatus({
    source: "DATA Reconcile",
    rows: report.findings.length,
    updatedAt: prices.fetchedAt,
    stale: report.issueCount > 0,
  });

  const checkCols: Column<ReconCheckSummary>[] = [
    { key: "label", header: "Check", render: (r) => <strong>{r.label}</strong>, sortValue: (r) => r.label },
    {
      key: "severity",
      header: "Result",
      sortValue: (r) => (r.severity === "issue" ? 0 : r.severity === "warn" ? 1 : 2),
      render: (r) => (
        <span className={`dt-tag ${r.severity === "ok" ? "dt-tag--up" : r.severity === "warn" ? "dt-tag--stale" : "dt-tag--down"}`}>
          {r.severity === "ok" ? "Clean" : r.severity === "warn" ? "Warning" : "Issue"}
        </span>
      ),
    },
    { key: "count", header: "Count", numeric: true, render: (r) => String(r.count), sortValue: (r) => r.count },
    { key: "detail", header: "Summary", render: (r) => r.detail },
  ];

  const findingCols: Column<ReconFinding>[] = [
    {
      key: "sev",
      header: "Severity",
      sortValue: (r) => (r.severity === "issue" ? 0 : 1),
      render: (r) => (
        <span className={`dt-tag ${r.severity === "issue" ? "dt-tag--down" : "dt-tag--stale"}`}>
          {r.severity.toUpperCase()}
        </span>
      ),
    },
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (r) => r.symbol ?? "",
      render: (r) => (r.symbol ? <TickerLink symbol={r.symbol} /> : <span className="dt-muted">—</span>),
    },
    { key: "summary", header: "Finding", render: (r) => r.summary },
    {
      key: "action",
      header: "Fix",
      render: (r) => {
        if (r.action === "price_edit" && r.symbol) {
          return (
            <Button onClick={() => openCommand("SEC", { ticker: r.symbol, subpage: "PRICE", mode: "tab" })}>
              SEC {r.symbol} PRICE
            </Button>
          );
        }
        if (r.action === "sec_edit" && r.symbol) {
          return (
            <Button onClick={() => openCommand("SEC", { ticker: r.symbol, subpage: "EDIT", mode: "tab" })}>
              SEC {r.symbol} EDIT
            </Button>
          );
        }
        return <Button onClick={() => setSubpage("PRICING")}>Open Pricing</Button>;
      },
    },
  ];

  if (pf.loading && !pf.portfolio) return <LoadingRows rows={6} />;

  return (
    <div className="page dt-wrap">
      <div className="dt-head">
        <div>
          <h2 className="dt-head__title">Data Consolidation &amp; Reconciliation</h2>
          <div className="dt-head__sub">
            Audits prices, FX rates, London GBX/GBP unit consistency, duplicate listings, and manual close freshness
          </div>
        </div>
        <div className="dt-actions">
          <Button
            onClick={() => {
              appendCheckLog({
                kind: "recon",
                outcome: report.issueCount > 0 ? "error" : report.warnCount > 0 ? "warn" : "ok",
                summary: `Reconciled ${report.checks.length} checks (${report.issueCount} issue, ${report.warnCount} warn).`,
                details: report.findings.length > 0 ? report.findings.slice(0, 5).map((f) => f.summary).join(" | ") : null,
                durationMs: null,
              });
              setMsg({ kind: "success", text: "Recorded reconciliation check in local device logs." });
            }}
          >
            Log Recon Check
          </Button>
          <Button onClick={() => void refreshPrices({ force: true })}>Refresh Quotes</Button>
          <Button onClick={() => setSubpage("")}>Data Health</Button>
          <Button onClick={() => setSubpage("PRICING")}>Pricing</Button>
          <Button onClick={() => setSubpage("LOGS")}>Check Logs</Button>
        </div>
      </div>

      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}

      <div className="dt-strip">
        <div className="dt-cell">
          <span className="dt-cell__label">Checks Run</span>
          <span className="dt-cell__value">{report.checks.length}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">Clean</span>
          <span className="dt-cell__value dt-up">{report.cleanCount}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">Warnings</span>
          <span className="dt-cell__value">{report.warnCount}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">Issues</span>
          <span className={`dt-cell__value ${report.issueCount > 0 ? "dt-down" : "dt-up"}`}>{report.issueCount}</span>
        </div>
      </div>

      <div className="dt-card">
        <h3 className="dt-card__title">Reconciliation Checks</h3>
        <DataTable
          label="Data reconciliation checks"
          columns={checkCols}
          rows={report.checks}
          rowKey={(r) => r.id}
          exportCsv="data-recon-checks"
        />
      </div>

      <div className="dt-card">
        <h3 className="dt-card__title">Findings ({report.findings.length})</h3>
        {report.findings.length === 0 ? (
          <EmptyState>All reference-data, pricing, FX, and London currency checks are clean.</EmptyState>
        ) : (
          <DataTable
            label="Data reconciliation findings"
            columns={findingCols}
            rows={report.findings}
            rowKey={(r) => r.id}
            exportCsv="data-recon-findings"
          />
        )}
      </div>
    </div>
  );
}
