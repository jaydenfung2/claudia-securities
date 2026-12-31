import { useMemo, useState } from "react";
import { formatTimestamp } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  FormMessage,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  clearCheckLogs,
  loadCheckLogs,
  type DataCheckKind,
  type DataCheckLogEntry,
} from "../localCheckLog";
import "../data.css";

const FILTERS: { key: "all" | DataCheckKind; label: string }[] = [
  { key: "all", label: "All" },
  { key: "probe", label: "Probe" },
  { key: "sync", label: "Sync" },
  { key: "quotes", label: "Quotes" },
  { key: "cache", label: "Cache" },
  { key: "recon", label: "Recon" },
];

export default function CheckLogs() {
  const setSubpage = useSetSubpage();
  const [filter, setFilter] = useState<"all" | DataCheckKind>("all");
  const [logs, setLogs] = useState<DataCheckLogEntry[]>(() => loadCheckLogs());
  const [msg, setMsg] = useState<{ kind: "success" | "info"; text: string } | null>(null);

  const visible = useMemo(
    () => (filter === "all" ? logs : logs.filter((e) => e.kind === filter)),
    [logs, filter],
  );

  const refresh = () => {
    setLogs(loadCheckLogs());
    setMsg(null);
  };

  const handleClear = () => {
    clearCheckLogs();
    setLogs([]);
    setMsg({ kind: "success", text: "Cleared local device check logs." });
  };

  const columns: Column<DataCheckLogEntry>[] = [
    {
      key: "checkedAt",
      header: "Checked At (UK)",
      sortValue: (r) => r.checkedAt,
      render: (r) => formatTimestamp(r.checkedAt),
    },
    {
      key: "kind",
      header: "Check",
      sortValue: (r) => r.kind,
      render: (r) => <span className="dt-tag">{r.kind.toUpperCase()}</span>,
    },
    {
      key: "outcome",
      header: "Outcome",
      sortValue: (r) => r.outcome,
      render: (r) => (
        <span
          className={`dt-tag ${r.outcome === "ok" ? "dt-tag--up" : r.outcome === "warn" ? "dt-tag--stale" : "dt-tag--down"}`}
        >
          {r.outcome.toUpperCase()}
        </span>
      ),
    },
    {
      key: "duration",
      header: "Duration",
      numeric: true,
      sortValue: (r) => r.durationMs ?? -1,
      render: (r) => (r.durationMs !== null ? `${r.durationMs} ms` : "—"),
    },
    {
      key: "summary",
      header: "Summary",
      sortValue: (r) => r.summary,
      render: (r) => <strong>{r.summary}</strong>,
    },
    {
      key: "details",
      header: "Details",
      render: (r) => (r.details ? <span className="dt-muted">{r.details}</span> : <span className="dt-muted">—</span>),
    },
  ];

  useWindowStatus({
    source: "DATA Local Check Logs",
    rows: visible.length,
    updatedAt: logs[0]?.checkedAt ?? null,
    stale: false,
  });

  return (
    <div className="page dt-wrap">
      <div className="dt-head">
        <div>
          <h2 className="dt-head__title">Local Device Check Logs</h2>
          <div className="dt-head__sub">
            Stored locally on this device only (not synced to D1) · Retains the most recent 100 checks
          </div>
        </div>
        <div className="dt-actions">
          <Button onClick={refresh}>Refresh</Button>
          <Button onClick={handleClear} disabled={logs.length === 0}>
            Clear Local Logs
          </Button>
          <Button onClick={() => setSubpage("")}>Data Health</Button>
          <Button onClick={() => setSubpage("PRICING")}>Pricing</Button>
          <Button onClick={() => setSubpage("RECON")}>Reconcile</Button>
        </div>
      </div>

      <div className="dt-actions">
        {FILTERS.map((f) => (
          <Button
            key={f.key}
            className={filter === f.key ? "rs-on" : undefined}
            aria-pressed={filter === f.key}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
          </Button>
        ))}
      </div>

      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}

      <div className="dt-card">
        <h3 className="dt-card__title">Check History ({visible.length})</h3>
        {visible.length === 0 ? (
          <EmptyState>
            No local device check logs yet. Run a probe, sync, quote refresh, cache clear, or reconciliation check in DATA.
          </EmptyState>
        ) : (
          <DataTable
            label="Local device check logs"
            columns={columns}
            rows={visible}
            rowKey={(r) => r.id}
            exportCsv="data-device-check-logs"
          />
        )}
      </div>
    </div>
  );
}
