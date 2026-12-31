import { useMemo, useState, type FormEvent } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useApi } from "@shared/api";
import { formatTimestamp } from "@shared/format";
import {
  Button,
  DataTable,
  DetailModal,
  EmptyState,
  ErrorState,
  LoadingRows,
  useOpenCommand,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  buildAuditQueryUrl,
  diffAuditJson,
  extractAuditItemContext,
  prettyPrintAuditJson,
  summarizeDiff,
  type AuditDiffKind,
  type AuditEntry,
  type AuditResponse,
} from "../auditDiff";
import "../audit.css";

interface FilterState {
  user: string;
  table: string;
  action: string;
  from: string;
  to: string;
  limit: number;
}

const KNOWN_TABLES = [
  "trades",
  "positions",
  "portfolios",
  "securities",
  "users",
  "user_layouts",
  "corporate_actions",
  "prices_daily",
];

const ACTION_OPTIONS = [
  "",
  "create",
  "update",
  "amend",
  "cancel",
  "approve",
  "reject",
  "deactivate",
  "delete",
  "save",
  "reset",
];

const LIMIT_OPTIONS = [50, 100, 200, 500];

const actionTagClass = (action: string): string => {
  const a = action.toLowerCase();
  if (a === "create" || a === "approve" || a === "save") return "rs-tag rs-tag--up";
  if (a === "cancel" || a === "reject" || a === "deactivate" || a === "delete" || a === "reset") {
    return "rs-tag rs-tag--down";
  }
  return "rs-tag rs-tag--accent";
};

const kindTagClass = (kind: AuditDiffKind): string => {
  if (kind === "added") return "rs-tag rs-tag--up";
  if (kind === "removed") return "rs-tag rs-tag--down";
  if (kind === "changed") return "rs-tag rs-tag--accent";
  return "rs-tag";
};

export default function Log({ options }: FeaturePageProps) {
  const initialFilters: FilterState = {
    user: options["user"] ?? "",
    table: options["table"] ?? "",
    action: options["action"] ?? "",
    from: "",
    to: "",
    limit: 200,
  };

  const openCommand = useOpenCommand();
  const [draft, setDraft] = useState<FilterState>(initialFilters);
  const [applied, setApplied] = useState<FilterState>(initialFilters);
  const [searchText, setSearchText] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [inspectedId, setInspectedId] = useState<number | null>(null);
  const [changesOnly, setChangesOnly] = useState(true);
  const [showRaw, setShowRaw] = useState(false);

  const url = useMemo(() => buildAuditQueryUrl(applied), [applied]);
  const res = useApi<AuditResponse>(url);

  const allEntries = useMemo(() => res.data?.entries ?? [], [res.data]);

  const filteredEntries = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return allEntries;
    return allEntries.filter((e) => {
      const hay = [
        String(e.auditId),
        e.userInitials,
        e.userId,
        e.feature,
        e.action,
        e.tableName,
        e.recordId,
        e.requestId ?? "",
        e.before ?? "",
        e.after ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [allEntries, searchText]);

  const diffCache = useMemo(() => {
    const map = new Map<number, ReturnType<typeof diffAuditJson>>();
    for (const e of filteredEntries) {
      map.set(e.auditId, diffAuditJson(e.before, e.after));
    }
    return map;
  }, [filteredEntries]);

  const selectedEntry: AuditEntry | null = useMemo(() => {
    if (selectedId === null) return filteredEntries[0] ?? null;
    return filteredEntries.find((e) => e.auditId === selectedId) ?? filteredEntries[0] ?? null;
  }, [filteredEntries, selectedId]);

  const selectedDiff = useMemo(() => {
    if (!selectedEntry) return [];
    const rows = diffCache.get(selectedEntry.auditId) ?? diffAuditJson(selectedEntry.before, selectedEntry.after);
    return changesOnly ? rows.filter((r) => r.kind !== "same") : rows;
  }, [selectedEntry, diffCache, changesOnly]);

  const selectedSummary = useMemo(() => {
    if (!selectedEntry) return null;
    const rows = diffCache.get(selectedEntry.auditId) ?? diffAuditJson(selectedEntry.before, selectedEntry.after);
    return summarizeDiff(rows);
  }, [selectedEntry, diffCache]);

  const inspectedEntry: AuditEntry | null = useMemo(() => {
    if (inspectedId === null) return null;
    return filteredEntries.find((e) => e.auditId === inspectedId) ?? null;
  }, [filteredEntries, inspectedId]);

  const inspectedContext = useMemo(
    () => (inspectedEntry ? extractAuditItemContext(inspectedEntry) : null),
    [inspectedEntry],
  );

  const inspectedDiff = useMemo(() => {
    if (!inspectedEntry) return [];
    const rows = diffCache.get(inspectedEntry.auditId) ?? diffAuditJson(inspectedEntry.before, inspectedEntry.after);
    return changesOnly ? rows.filter((r) => r.kind !== "same") : rows;
  }, [inspectedEntry, diffCache, changesOnly]);

  const inspectedSummary = useMemo(() => {
    if (!inspectedEntry) return null;
    const rows = diffCache.get(inspectedEntry.auditId) ?? diffAuditJson(inspectedEntry.before, inspectedEntry.after);
    return summarizeDiff(rows);
  }, [inspectedEntry, diffCache]);

  const stats = useMemo(() => {
    let creates = 0;
    let updates = 0;
    const users = new Set<string>();
    const tables = new Set<string>();
    for (const e of filteredEntries) {
      users.add(e.userInitials);
      tables.add(e.tableName);
      const a = e.action.toLowerCase();
      if (a === "create") creates += 1;
      else if (a === "update" || a === "amend") updates += 1;
    }
    return {
      total: filteredEntries.length,
      creates,
      updates,
      other: Math.max(0, filteredEntries.length - creates - updates),
      users: users.size,
      tables: tables.size,
    };
  }, [filteredEntries]);

  useWindowStatus({
    source: "Audit log",
    rows: filteredEntries.length,
    updatedAt: res.updatedAt,
  });

  const columns: Column<AuditEntry>[] = useMemo(
    () => [
      {
        key: "auditId",
        header: "ID",
        numeric: true,
        sortValue: (e) => e.auditId,
        render: (e) => `#${e.auditId}`,
      },
      {
        key: "at",
        header: "Timestamp (UK)",
        sortValue: (e) => e.at,
        render: (e) => {
          try {
            return formatTimestamp(e.at);
          } catch {
            return e.at;
          }
        },
      },
      {
        key: "userInitials",
        header: "User",
        sortValue: (e) => e.userInitials,
        render: (e) => <strong title={e.userId}>{e.userInitials}</strong>,
      },
      {
        key: "feature",
        header: "Feature",
        sortValue: (e) => e.feature,
        render: (e) => e.feature,
      },
      {
        key: "action",
        header: "Action",
        sortValue: (e) => e.action,
        render: (e) => <span className={actionTagClass(e.action)}>{e.action.toUpperCase()}</span>,
      },
      {
        key: "tableName",
        header: "Table",
        sortValue: (e) => e.tableName,
        render: (e) => <span className="audit-mono">{e.tableName}</span>,
      },
      {
        key: "recordId",
        header: "Record ID",
        sortValue: (e) => e.recordId,
        render: (e) => <span className="audit-mono">{e.recordId}</span>,
      },
      {
        key: "changes",
        header: "Diff",
        numeric: true,
        render: (e) => {
          const rows = diffCache.get(e.auditId) ?? [];
          if (rows.length === 0) return <span className="rs-muted">–</span>;
          const s = summarizeDiff(rows);
          return (
            <span>
              {s.added > 0 && <span className="rs-up">+{s.added} </span>}
              {s.changed > 0 && <span style={{ color: "var(--color-accent)" }}>~{s.changed} </span>}
              {s.removed > 0 && <span className="rs-down">−{s.removed}</span>}
              {s.added === 0 && s.changed === 0 && s.removed === 0 && <span className="rs-muted">0</span>}
            </span>
          );
        },
      },
    ],
    [diffCache],
  );

  const onApply = (e: FormEvent) => {
    e.preventDefault();
    setApplied({ ...draft });
    setSelectedId(null);
    setInspectedId(null);
  };

  const onClear = () => {
    const empty: FilterState = { user: "", table: "", action: "", from: "", to: "", limit: 200 };
    setDraft(empty);
    setApplied(empty);
    setSearchText("");
    setSelectedId(null);
    setInspectedId(null);
  };

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Audit Log</h2>
          <div className="rs-head__sub">
            Append-only mutation trail from D1 audit_log · Timestamps displayed in UK time (Europe/London)
          </div>
        </div>
        <div className="rs-actions">
          <Button onClick={res.reload}>Refresh</Button>
        </div>
      </div>

      <form className="audit-filters" onSubmit={onApply} aria-label="Audit log filters">
        <div className="audit-field">
          <label className="audit-field__label" htmlFor="audit-user">User / Initials</label>
          <input
            id="audit-user"
            className="audit-field__input"
            type="text"
            placeholder="e.g. JF"
            value={draft.user}
            onChange={(e) => setDraft((prev) => ({ ...prev, user: e.target.value }))}
          />
        </div>
        <div className="audit-field">
          <label className="audit-field__label" htmlFor="audit-table">Table</label>
          <input
            id="audit-table"
            className="audit-field__input"
            type="text"
            list="audit-table-list"
            placeholder="All tables"
            value={draft.table}
            onChange={(e) => setDraft((prev) => ({ ...prev, table: e.target.value }))}
          />
          <datalist id="audit-table-list">
            {KNOWN_TABLES.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </div>
        <div className="audit-field">
          <label className="audit-field__label" htmlFor="audit-action">Action</label>
          <select
            id="audit-action"
            className="audit-field__input"
            value={draft.action}
            onChange={(e) => setDraft((prev) => ({ ...prev, action: e.target.value }))}
          >
            {ACTION_OPTIONS.map((a) => (
              <option key={a || "all"} value={a}>
                {a ? a.toUpperCase() : "All actions"}
              </option>
            ))}
          </select>
        </div>
        <div className="audit-field">
          <label className="audit-field__label" htmlFor="audit-from">From</label>
          <input
            id="audit-from"
            className="audit-field__input"
            type="date"
            value={draft.from}
            onChange={(e) => setDraft((prev) => ({ ...prev, from: e.target.value }))}
          />
        </div>
        <div className="audit-field">
          <label className="audit-field__label" htmlFor="audit-to">To</label>
          <input
            id="audit-to"
            className="audit-field__input"
            type="date"
            value={draft.to}
            onChange={(e) => setDraft((prev) => ({ ...prev, to: e.target.value }))}
          />
        </div>
        <div className="audit-field">
          <label className="audit-field__label" htmlFor="audit-limit">Limit</label>
          <select
            id="audit-limit"
            className="audit-field__input"
            value={String(draft.limit)}
            onChange={(e) => setDraft((prev) => ({ ...prev, limit: Number(e.target.value) || 200 }))}
          >
            {LIMIT_OPTIONS.map((n) => (
              <option key={n} value={String(n)}>{n}</option>
            ))}
          </select>
        </div>
        <div className="audit-field">
          <label className="audit-field__label" htmlFor="audit-search">Search text</label>
          <input
            id="audit-search"
            className="audit-field__input"
            type="search"
            placeholder="Record ID, JSON..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </div>
        <div className="rs-actions">
          <Button type="submit" primary>Apply</Button>
          <Button type="button" onClick={onClear}>Clear</Button>
        </div>
      </form>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Entries</span>
          <span className="rs-cell__value">{stats.total}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Creates</span>
          <span className="rs-cell__value rs-up">{stats.creates}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Updates / Amends</span>
          <span className="rs-cell__value">{stats.updates}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Other Actions</span>
          <span className="rs-cell__value">{stats.other}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Users</span>
          <span className="rs-cell__value">{stats.users}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Tables</span>
          <span className="rs-cell__value">{stats.tables}</span>
        </div>
      </div>

      {res.error && !res.data ? (
        <ErrorState message="Could not load audit log." details={res.error.message} onRetry={res.reload} />
      ) : !res.data ? (
        <LoadingRows />
      ) : filteredEntries.length === 0 ? (
        <EmptyState>No audit entries match the current filters. Adjust filters or click Clear.</EmptyState>
      ) : (
        <>
          <DataTable
            label="Audit log entries"
            columns={columns}
            rows={filteredEntries}
            rowKey={(e) => String(e.auditId)}
            initialSort={{ key: "auditId", dir: "desc" }}
            selectedKey={selectedEntry ? String(selectedEntry.auditId) : null}
            onRowClick={(e) => {
              setSelectedId(e.auditId);
              setInspectedId(e.auditId);
            }}
            exportCsv="audit-log"
          />

          {inspectedEntry && inspectedContext && (
            <DetailModal
              title={`Audit #${inspectedEntry.auditId} · ${inspectedEntry.action.toUpperCase()} ${inspectedEntry.tableName}`}
              subtitle={inspectedContext.headline}
              onClose={() => setInspectedId(null)}
              testId="audit-detail-modal"
              headerActions={inspectedContext.links.map((link) => (
                <Button
                  key={`${link.command}-${link.subpage ?? ""}-${link.ticker ?? ""}`}
                  onClick={() =>
                    openCommand(link.command, {
                      ...(link.ticker ? { ticker: link.ticker } : {}),
                      ...(link.subpage ? { subpage: link.subpage } : {}),
                      mode: "tab",
                    })
                  }
                >
                  {link.label}
                </Button>
              ))}
            >
              <div className="audit-diff-meta" style={{ marginBottom: 0 }}>
                <span>
                  Time:{" "}
                  <strong>
                    {(() => {
                      try {
                        return formatTimestamp(inspectedEntry.at);
                      } catch {
                        return inspectedEntry.at;
                      }
                    })()}
                  </strong>
                </span>
                <span>User: <strong>{inspectedEntry.userInitials}</strong> ({inspectedEntry.userId})</span>
                <span>Feature: <strong>{inspectedEntry.feature}</strong></span>
                <span>Table: <strong className="audit-mono">{inspectedEntry.tableName}</strong></span>
                <span>Record: <strong className="audit-mono">{inspectedEntry.recordId}</strong></span>
                {inspectedEntry.requestId && <span className="audit-mono">req: {inspectedEntry.requestId}</span>}
              </div>

              <div className="ui-kv">
                <span className="ui-kv__label">What changed</span>
                <div className="ui-kv__value">
                  {inspectedContext.changeSummary.map((line, i) => (
                    <div key={`${i}-${line}`}>{line}</div>
                  ))}
                  {inspectedSummary && (
                    <div className="audit-diff-meta" style={{ marginTop: 4, marginBottom: 0 }}>
                      <span className="rs-up">+{inspectedSummary.added} added</span>
                      <span style={{ color: "var(--color-accent)" }}>~{inspectedSummary.changed} changed</span>
                      <span className="rs-down">−{inspectedSummary.removed} removed</span>
                      <span className="rs-muted">{inspectedSummary.same} same</span>
                    </div>
                  )}
                </div>
              </div>

              {inspectedContext.highlights.length > 0 && (
                <div>
                  <div className="audit-field__label" style={{ marginBottom: 4 }}>Item details</div>
                  <div className="ui-kv-grid">
                    {inspectedContext.highlights.map((h) => (
                      <div key={h.label} className="ui-kv">
                        <span className="ui-kv__label">{h.label}</span>
                        <span className="ui-kv__value">{h.value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="audit-diff-head">
                  <span className="audit-field__label">Field diff</span>
                  <div className="rs-actions">
                    <Button className={changesOnly ? "rs-on" : ""} onClick={() => setChangesOnly((v) => !v)}>
                      {changesOnly ? "Changes only" : "All keys"}
                    </Button>
                    <Button className={showRaw ? "rs-on" : ""} onClick={() => setShowRaw((v) => !v)}>
                      Raw JSON
                    </Button>
                  </div>
                </div>

                {inspectedDiff.length === 0 ? (
                  <EmptyState>
                    {changesOnly
                      ? "No changed keys between before and after snapshots. Toggle \"All keys\" to inspect unchanged fields."
                      : "Both before and after payloads are empty."}
                  </EmptyState>
                ) : (
                  <table className="audit-diff-table" aria-label="Audit entry before and after diff">
                    <thead>
                      <tr>
                        <th style={{ width: "22%" }}>Key</th>
                        <th style={{ width: "10%" }}>Kind</th>
                        <th style={{ width: "34%" }}>Before</th>
                        <th style={{ width: "34%" }}>After</th>
                      </tr>
                    </thead>
                    <tbody>
                      {inspectedDiff.map((row) => (
                        <tr key={row.key} className={`audit-diff-row--${row.kind}`}>
                          <td className="audit-mono">{row.key}</td>
                          <td><span className={kindTagClass(row.kind)}>{row.kind.toUpperCase()}</span></td>
                          <td className="audit-diff-before audit-mono">{row.before ?? "–"}</td>
                          <td className="audit-diff-after audit-mono">{row.after ?? "–"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {showRaw && (
                  <div className="audit-raw-grid">
                    <div>
                      <div className="audit-field__label" style={{ marginBottom: 4 }}>Before (raw JSON)</div>
                      <pre className="audit-raw-box">{prettyPrintAuditJson(inspectedEntry.before)}</pre>
                    </div>
                    <div>
                      <div className="audit-field__label" style={{ marginBottom: 4 }}>After (raw JSON)</div>
                      <pre className="audit-raw-box">{prettyPrintAuditJson(inspectedEntry.after)}</pre>
                    </div>
                  </div>
                )}
              </div>
            </DetailModal>
          )}

          {selectedEntry && (
            <div className="audit-diff-wrap" data-testid="audit-diff-inspector">
              <div className="audit-diff-head">
                <h3 className="rs-card__title" style={{ margin: 0 }}>
                  Diff Inspector — #{selectedEntry.auditId} ({selectedEntry.tableName} / {selectedEntry.recordId})
                </h3>
                <div className="rs-actions">
                  <Button className={changesOnly ? "rs-on" : ""} onClick={() => setChangesOnly((v) => !v)}>
                    {changesOnly ? "Changes only" : "All keys"}
                  </Button>
                  <Button className={showRaw ? "rs-on" : ""} onClick={() => setShowRaw((v) => !v)}>
                    Raw JSON
                  </Button>
                </div>
              </div>

              <div className="audit-diff-meta">
                <span>
                  Time:{" "}
                  <strong>
                    {(() => {
                      try {
                        return formatTimestamp(selectedEntry.at);
                      } catch {
                        return selectedEntry.at;
                      }
                    })()}
                  </strong>
                </span>
                <span>User: <strong>{selectedEntry.userInitials}</strong> ({selectedEntry.userId})</span>
                <span>Feature: <strong>{selectedEntry.feature}</strong></span>
                <span>Action: <strong>{selectedEntry.action.toUpperCase()}</strong></span>
                {selectedEntry.requestId && <span className="audit-mono">req: {selectedEntry.requestId}</span>}
                {selectedSummary && (
                  <span>
                    <span className="rs-up">+{selectedSummary.added} added</span>{" · "}
                    <span style={{ color: "var(--color-accent)" }}>~{selectedSummary.changed} changed</span>{" · "}
                    <span className="rs-down">−{selectedSummary.removed} removed</span>{" · "}
                    <span className="rs-muted">{selectedSummary.same} same</span>
                  </span>
                )}
              </div>

              {selectedDiff.length === 0 ? (
                <EmptyState>
                  {changesOnly
                    ? "No changed keys between before and after snapshots. Toggle \"All keys\" to inspect unchanged fields."
                    : "Both before and after payloads are empty."}
                </EmptyState>
              ) : (
                <table className="audit-diff-table" aria-label="Before and after diff">
                  <thead>
                    <tr>
                      <th style={{ width: "22%" }}>Key</th>
                      <th style={{ width: "10%" }}>Kind</th>
                      <th style={{ width: "34%" }}>Before</th>
                      <th style={{ width: "34%" }}>After</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedDiff.map((row) => (
                      <tr key={row.key} className={`audit-diff-row--${row.kind}`}>
                        <td className="audit-mono">{row.key}</td>
                        <td><span className={kindTagClass(row.kind)}>{row.kind.toUpperCase()}</span></td>
                        <td className="audit-diff-before audit-mono">{row.before ?? "–"}</td>
                        <td className="audit-diff-after audit-mono">{row.after ?? "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {showRaw && (
                <div className="audit-raw-grid">
                  <div>
                    <div className="audit-field__label" style={{ marginBottom: 4 }}>Before (raw JSON)</div>
                    <pre className="audit-raw-box">{prettyPrintAuditJson(selectedEntry.before)}</pre>
                  </div>
                  <div>
                    <div className="audit-field__label" style={{ marginBottom: 4 }}>After (raw JSON)</div>
                    <pre className="audit-raw-box">{prettyPrintAuditJson(selectedEntry.after)}</pre>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
