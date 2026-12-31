export interface AuditEntry {
  auditId: number;
  at: string;
  userId: string;
  userInitials: string;
  feature: string;
  action: string;
  tableName: string;
  recordId: string;
  before: string | null;
  after: string | null;
  requestId: string | null;
}

export interface AuditResponse {
  entries: AuditEntry[];
}

export type AuditDiffKind = "added" | "removed" | "changed" | "same";

export interface AuditDiffRow {
  key: string;
  before: string | null;
  after: string | null;
  kind: AuditDiffKind;
}

export interface AuditDiffSummary {
  added: number;
  removed: number;
  changed: number;
  same: number;
}

type ParsedSide =
  | { ok: true; kind: "empty" }
  | { ok: true; kind: "object"; value: Record<string, unknown> }
  | { ok: true; kind: "other"; value: unknown }
  | { ok: false; raw: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(",")}}`;
}

function formatAuditValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function parseSide(raw: string | null | undefined): ParsedSide {
  if (raw === null || raw === undefined) return { ok: true, kind: "empty" };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, kind: "empty" };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null) return { ok: true, kind: "empty" };
    if (isPlainObject(parsed)) return { ok: true, kind: "object", value: parsed };
    return { ok: true, kind: "other", value: parsed };
  } catch {
    return { ok: false, raw };
  }
}

/**
 * Compares `before` and `after` JSON strings from an `audit_log` row and returns
 * a sorted list of key-level diffs. Handles null/empty values, invalid JSON, arrays,
 * primitives, and nested objects gracefully.
 */
export function diffAuditJson(
  before: string | null | undefined,
  after: string | null | undefined,
): AuditDiffRow[] {
  const b = parseSide(before);
  const a = parseSide(after);

  if (b.ok && b.kind === "empty" && a.ok && a.kind === "empty") return [];

  if (!b.ok || !a.ok) {
    const bText = b.ok ? (b.kind === "empty" ? null : b.kind === "object" ? JSON.stringify(b.value) : formatAuditValue(b.value)) : b.raw;
    const aText = a.ok ? (a.kind === "empty" ? null : a.kind === "object" ? JSON.stringify(a.value) : formatAuditValue(a.value)) : a.raw;
    const kind: AuditDiffKind =
      bText === aText ? "same" : bText === null ? "added" : aText === null ? "removed" : "changed";
    return [{ key: "(raw)", before: bText, after: aText, kind }];
  }

  const bIsObj = b.kind === "object";
  const aIsObj = a.kind === "object";

  // Handle non-object JSON values (arrays, numbers, strings, booleans).
  if ((b.kind === "other" && !aIsObj) || (a.kind === "other" && !bIsObj)) {
    const hasB = b.kind === "other";
    const hasA = a.kind === "other";
    if (!hasB && hasA) {
      return [{ key: "$value", before: null, after: formatAuditValue(a.value), kind: "added" }];
    }
    if (hasB && !hasA) {
      return [{ key: "$value", before: formatAuditValue(b.value), after: null, kind: "removed" }];
    }
    if (hasB && hasA) {
      const same = stableStringify(b.value) === stableStringify(a.value);
      return [{ key: "$value", before: formatAuditValue(b.value), after: formatAuditValue(a.value), kind: same ? "same" : "changed" }];
    }
    return [];
  }

  // Mismatched shape: object vs non-object primitive/array.
  if ((bIsObj && a.kind === "other") || (aIsObj && b.kind === "other")) {
    const bText = b.kind === "object" ? JSON.stringify(b.value) : formatAuditValue(b.value);
    const aText = a.kind === "object" ? JSON.stringify(a.value) : formatAuditValue(a.value);
    return [{ key: "$value", before: bText, after: aText, kind: "changed" }];
  }

  const bObj: Record<string, unknown> = b.kind === "object" ? b.value : {};
  const aObj: Record<string, unknown> = a.kind === "object" ? a.value : {};
  const keys = [...new Set([...Object.keys(bObj), ...Object.keys(aObj)])].sort((x, y) =>
    x.localeCompare(y),
  );

  return keys.map((key): AuditDiffRow => {
    const inB = Object.prototype.hasOwnProperty.call(bObj, key);
    const inA = Object.prototype.hasOwnProperty.call(aObj, key);
    if (!inB && inA) {
      return { key, before: null, after: formatAuditValue(aObj[key]), kind: "added" };
    }
    if (inB && !inA) {
      return { key, before: formatAuditValue(bObj[key]), after: null, kind: "removed" };
    }
    const bVal = bObj[key];
    const aVal = aObj[key];
    const same = stableStringify(bVal) === stableStringify(aVal);
    return {
      key,
      before: formatAuditValue(bVal),
      after: formatAuditValue(aVal),
      kind: same ? "same" : "changed",
    };
  });
}

export function summarizeDiff(rows: readonly AuditDiffRow[]): AuditDiffSummary {
  let added = 0;
  let removed = 0;
  let changed = 0;
  let same = 0;
  for (const r of rows) {
    if (r.kind === "added") added += 1;
    else if (r.kind === "removed") removed += 1;
    else if (r.kind === "changed") changed += 1;
    else same += 1;
  }
  return { added, removed, changed, same };
}

export function prettyPrintAuditJson(raw: string | null | undefined): string {
  if (raw === null || raw === undefined || raw.trim() === "") return "(null)";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function buildAuditQueryUrl(filters: {
  user?: string;
  table?: string;
  action?: string;
  from?: string;
  to?: string;
  limit?: number;
}): string {
  const params = new URLSearchParams();
  if (filters.user?.trim()) params.set("user", filters.user.trim());
  if (filters.table?.trim()) params.set("table", filters.table.trim());
  if (filters.action?.trim()) params.set("action", filters.action.trim());
  if (filters.from?.trim()) params.set("from", filters.from.trim());
  if (filters.to?.trim()) params.set("to", filters.to.trim());
  params.set("limit", String(filters.limit ?? 200));
  return `/api/audit?${params.toString()}`;
}

export interface AuditHighlight {
  label: string;
  value: string;
}

export interface AuditQuickLink {
  label: string;
  command: string;
  ticker?: string;
  subpage?: string;
}

export interface AuditItemContext {
  headline: string;
  changeSummary: string[];
  highlights: AuditHighlight[];
  links: AuditQuickLink[];
}

function readObject(raw: string | null | undefined): Record<string, unknown> | null {
  const parsed = parseSide(raw);
  return parsed.ok && parsed.kind === "object" ? parsed.value : null;
}

function pickString(obj: Record<string, unknown> | null, keys: readonly string[]): string | null {
  if (!obj) return null;
  for (const key of keys) {
    const val = obj[key];
    if (val === null || val === undefined) continue;
    const text = formatAuditValue(val).trim();
    if (text !== "") return text;
  }
  return null;
}

const HIGHLIGHT_FIELDS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["Symbol", ["symbol", "ticker"]],
  ["Exchange", ["exchange"]],
  ["Name", ["name"]],
  ["Side", ["side"]],
  ["Quantity", ["quantity", "qty"]],
  ["Price", ["price"]],
  ["Currency", ["currency"]],
  ["FX Rate", ["fxRate", "fx_rate"]],
  ["Status", ["status"]],
  ["Trade Date", ["tradeDate", "trade_date"]],
  ["Fees", ["fees"]],
  ["Approved By", ["approvedBy", "approved_by"]],
  ["Rejected By", ["rejectedBy", "rejected_by"]],
  ["Rejection Reason", ["rejectionReason", "rejection_reason"]],
  ["Note", ["note"]],
  ["Metric", ["metric"]],
  ["Threshold", ["threshold"]],
  ["Severity", ["severity"]],
  ["Active", ["active"]],
  ["Title", ["title"]],
  ["Decision", ["decision"]],
  ["Role", ["role"]],
  ["Username", ["username"]],
  ["Starting Capital", ["startingCapital", "starting_capital"]],
  ["Benchmark", ["benchmarkSymbol", "benchmark_symbol"]],
  ["Version", ["version"]],
];

/** Extracts human-readable summary, item details, and quick navigation links from an audit log entry. */
export function extractAuditItemContext(entry: AuditEntry): AuditItemContext {
  const beforeObj = readObject(entry.before);
  const afterObj = readObject(entry.after);
  const snapshot = afterObj ?? beforeObj;
  const table = entry.tableName.toLowerCase();
  const action = entry.action.toLowerCase();

  const symbol = pickString(snapshot, ["symbol", "ticker"]);
  const side = pickString(snapshot, ["side"]);
  const qty = pickString(snapshot, ["quantity", "qty"]);
  const name = pickString(snapshot, ["name"]);
  const title = pickString(snapshot, ["title"]);
  const username = pickString(snapshot, ["username"]);

  let headline = `${entry.action.toUpperCase()} ${entry.tableName} (${entry.recordId})`;
  if (table === "trades" && (symbol || side || qty)) {
    headline = `Trade ${action}: ${[side, qty, symbol].filter(Boolean).join(" ")}`.trim();
  } else if (table === "positions" && symbol) {
    headline = `Position ${action}: ${symbol}${qty ? ` (qty ${qty})` : ""}`;
  } else if (table === "risk_limits" && name) {
    headline = `Limit ${action}: ${name}`;
  } else if (table === "securities" && symbol) {
    headline = `Security ${action}: ${symbol}${name ? ` (${name})` : ""}`;
  } else if (table === "meet_items" && title) {
    headline = `Meeting item ${action}: ${title}`;
  } else if ((table === "alert_rules" || table === "alert_events") && (name || title || symbol)) {
    headline = `Alert ${action}: ${name ?? title ?? symbol}`;
  } else if (table === "corporate_actions" && symbol) {
    headline = `Corporate action ${action}: ${symbol}`;
  } else if (table === "portfolios" && name) {
    headline = `Portfolio ${action}: ${name}`;
  } else if (table === "users" && (username || name)) {
    headline = `User ${action}: ${username ?? name}`;
  }

  const diffRows = diffAuditJson(entry.before, entry.after);
  const changed = diffRows.filter((r) => r.kind !== "same");
  const changeSummary: string[] = [];

  if (!beforeObj && afterObj) {
    changeSummary.push(`Created new ${entry.tableName} record (${changed.length} field${changed.length === 1 ? "" : "s"} set).`);
  } else if (beforeObj && !afterObj) {
    changeSummary.push(`Removed ${entry.tableName} snapshot (${changed.length} field${changed.length === 1 ? "" : "s"}).`);
  } else if (changed.length === 0) {
    changeSummary.push("No field differences detected between before and after snapshots.");
  } else {
    for (const row of changed.slice(0, 6)) {
      if (row.kind === "added") {
        changeSummary.push(`${row.key}: added ${row.after ?? "null"}`);
      } else if (row.kind === "removed") {
        changeSummary.push(`${row.key}: removed ${row.before ?? "null"}`);
      } else {
        changeSummary.push(`${row.key}: ${row.before ?? "null"} -> ${row.after ?? "null"}`);
      }
    }
    if (changed.length > 6) {
      changeSummary.push(`Plus ${changed.length - 6} more field change${changed.length - 6 === 1 ? "" : "s"}.`);
    }
  }

  const highlights: AuditHighlight[] = [];
  for (const [label, keys] of HIGHLIGHT_FIELDS) {
    const val = pickString(snapshot, keys);
    if (val !== null) {
      highlights.push({ label, value: val });
    }
  }

  const links: AuditQuickLink[] = [];
  const exchange = pickString(snapshot, ["exchange"]);
  if (symbol && exchange?.toUpperCase() !== "CASH") {
    links.push({ label: `SEC ${symbol.toUpperCase()}`, command: "SEC", ticker: symbol.toUpperCase() });
  }
  if (table === "trades") {
    links.push({ label: "TRADE BLOTTER", command: "TRADE", subpage: "BLOTTER" });
  } else if (table === "risk_limits") {
    links.push({ label: "LIMITS", command: "LIMITS" });
  } else if (table === "meet_items") {
    links.push({ label: "MEET", command: "MEET" });
  } else if (table === "alert_rules" || table === "alert_events") {
    links.push({ label: "ALERT", command: "ALERT" });
  } else if (table === "corporate_actions") {
    links.push({ label: "CORP", command: "CORP" });
  } else if (table === "users") {
    links.push({ label: "USERS", command: "USERS" });
  } else if (table === "portfolios" || table === "positions") {
    links.push({ label: "PORT", command: "PORT" });
  }

  return { headline, changeSummary, highlights, links };
}
