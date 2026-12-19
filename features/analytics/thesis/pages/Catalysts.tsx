import { useMemo, useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay, todayUk } from "@shared/format";
import { openExternalUrl } from "@shared/platform";
import {
  Button,
  DataTable,
  DateField,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  Select,
  TextField,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { useWindowsStore } from "@shell/windows/windowsStore";
import { daysUntil } from "../thesisMath";
import {
  CATALYST_IMPACTS,
  CATALYST_STATUSES,
  type CatalystImpact,
  type CatalystStatus,
  type ThesisCatalyst,
} from "../types";

function impactClass(impact: CatalystImpact): string {
  if (impact === "high") return "rs-tag rs-tag--down";
  if (impact === "medium") return "rs-tag rs-tag--accent";
  return "rs-tag";
}

function statusClass(status: CatalystStatus): string {
  if (status === "hit") return "rs-tag rs-tag--up";
  if (status === "missed") return "rs-tag rs-tag--down";
  if (status === "upcoming") return "rs-tag rs-tag--accent";
  return "rs-tag";
}

function openTerminalCommand(command: "SEC" | "POLY", symbol: string, polySlug?: string): void {
  const options: Record<string, string> = {};
  let subpage = "";
  if (command === "POLY" && polySlug) {
    subpage = "EVENT";
    options["slug"] = polySlug;
  }
  useWindowsStore.getState().openWindow({
    content: { kind: "open", command, subpage, options },
    ticker: symbol,
    takesTicker: true,
  });
}

function isHttpUrl(ref: string): boolean {
  return /^https?:\/\//i.test(ref);
}

export default function Catalysts({ ticker, options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const setOptions = useSetOptions();
  const setActiveTicker = useSetActiveTicker();

  const statusFilter = (options["status"] ?? "all").toLowerCase();
  const today = todayUk();

  const params = new URLSearchParams();
  if (ticker) params.set("symbol", ticker.toUpperCase());
  if (statusFilter !== "all" && CATALYST_STATUSES.includes(statusFilter as CatalystStatus)) {
    params.set("status", statusFilter);
  }
  const query = params.toString();
  const res = useApi<{ catalysts: ThesisCatalyst[] }>(`/api/thesis/catalysts${query ? `?${query}` : ""}`);
  const catalysts = useMemo(() => res.data?.catalysts ?? [], [res.data?.catalysts]);

  const [newSymbol, setNewSymbol] = useState(ticker ? ticker.toUpperCase() : "");
  const [title, setTitle] = useState("");
  const [expectedDate, setExpectedDate] = useState(today);
  const [impact, setImpact] = useState<CatalystImpact>("high");
  const [linkedRef, setLinkedRef] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useWindowStatus({
    source: "D1 thesis catalysts",
    rows: catalysts.length,
    updatedAt: null,
    stale: false,
  });

  const addCatalyst = async () => {
    const sym = (newSymbol || ticker || "").trim().toUpperCase();
    if (!sym || !title.trim() || !expectedDate) {
      setMsg({ kind: "error", text: "Symbol, title, and expected date are required." });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await api.post("/api/thesis/catalysts", {
        symbol: sym,
        title: title.trim(),
        expectedDate,
        impact,
        status: "upcoming",
        linkedRef: linkedRef.trim() || null,
        note: note.trim() || null,
      });
      setTitle("");
      setLinkedRef("");
      setNote("");
      setMsg({ kind: "success", text: `Added catalyst for ${sym}.` });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const updateStatus = async (c: ThesisCatalyst, nextStatus: CatalystStatus) => {
    setMsg(null);
    try {
      await api.patch(`/api/thesis/catalysts/${encodeURIComponent(c.catalystId)}`, {
        version: c.version,
        status: nextStatus,
      });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const removeCatalyst = async (c: ThesisCatalyst) => {
    setMsg(null);
    try {
      await api.delete(`/api/thesis/catalysts/${encodeURIComponent(c.catalystId)}`);
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const cols: Column<ThesisCatalyst>[] = [
    {
      key: "date",
      header: "Date",
      sortValue: (c) => c.expectedDate,
      render: (c) => formatDay(c.expectedDate),
    },
    {
      key: "days",
      header: "Days",
      numeric: true,
      sortValue: (c) => daysUntil(c.expectedDate, today),
      render: (c) => {
        const d = daysUntil(c.expectedDate, today);
        if (!Number.isFinite(d)) return "—";
        if (d === 0) return <span className="rs-up">Today</span>;
        if (d < 0 && c.status === "upcoming") return <span className="rs-down">{d}d</span>;
        return <span>{d > 0 ? `+${d}d` : `${d}d`}</span>;
      },
    },
    {
      key: "sym",
      header: "Ticker",
      sortValue: (c) => c.symbol,
      render: (c) => (
        <button
          type="button"
          className="rs-link"
          onClick={() => {
            setActiveTicker(c.symbol);
            setSubpage("");
          }}
        >
          <strong>{c.symbol}</strong>
        </button>
      ),
    },
    {
      key: "title",
      header: "Catalyst",
      sortValue: (c) => c.title,
      render: (c) => (
        <span>
          {c.title}
          {c.note ? <span className="rs-muted"> — {c.note}</span> : null}
        </span>
      ),
    },
    {
      key: "impact",
      header: "Impact",
      sortValue: (c) => c.impact,
      render: (c) => <span className={impactClass(c.impact)}>{c.impact.toUpperCase()}</span>,
    },
    {
      key: "status",
      header: "Status",
      sortValue: (c) => c.status,
      render: (c) => (
        <span className="rs-actions">
          <span className={statusClass(c.status)}>{c.status.toUpperCase()}</span>
          <select
            aria-label={`Status for ${c.title}`}
            className="ui-input"
            value={c.status}
            onChange={(e) => void updateStatus(c, e.target.value as CatalystStatus)}
          >
            {CATALYST_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s.toUpperCase()}
              </option>
            ))}
          </select>
        </span>
      ),
    },
    {
      key: "links",
      header: "Links",
      render: (c) => {
        const ref = c.linkedRef?.trim() ?? "";
        const polySlug = ref && !isHttpUrl(ref) ? ref : undefined;
        return (
          <div className="rs-actions">
            <Button onClick={() => openTerminalCommand("SEC", c.symbol)}>SEC</Button>
            <Button onClick={() => openTerminalCommand("POLY", c.symbol, polySlug)}>POLY</Button>
            {ref && isHttpUrl(ref) && (
              <a
                className="rs-link"
                href={ref}
                onClick={(e) => {
                  e.preventDefault();
                  void openExternalUrl(ref);
                }}
              >
                Ref
              </a>
            )}
          </div>
        );
      },
    },
    {
      key: "act",
      header: "",
      render: (c) => <Button onClick={() => void removeCatalyst(c)}>Delete</Button>,
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Catalyst Tracker{ticker ? ` — ${ticker}` : ""}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Thesis Memo</Button>
          <Button onClick={() => setSubpage("IC")}>IC Log</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Filter by status">
          <span className="rs-group__label">Status</span>
          {["all", ...CATALYST_STATUSES].map((s) => (
            <Button
              key={s}
              className={statusFilter === s ? "rs-on" : ""}
              onClick={() => setOptions({ status: s === "all" ? null : s })}
            >
              {s.toUpperCase()}
            </Button>
          ))}
        </div>
      </div>

      <form
        className="rs-card"
        onSubmit={(e) => {
          e.preventDefault();
          void addCatalyst();
        }}
      >
        <div className="rs-controls">
          <TextField label="Ticker" value={newSymbol} onChange={setNewSymbol} placeholder={ticker ?? "NVDA"} maxLength={20} />
          <TextField label="Title" value={title} onChange={setTitle} placeholder="Q4 earnings / product launch" maxLength={200} />
          <DateField label="Expected date" value={expectedDate} onChange={setExpectedDate} />
          <Select
            label="Impact"
            value={impact}
            onChange={(v) => setImpact(v as CatalystImpact)}
            options={CATALYST_IMPACTS.map((i) => ({ value: i, label: i.toUpperCase() }))}
          />
          <TextField label="Ref / POLY slug" value={linkedRef} onChange={setLinkedRef} placeholder="slug or https://..." maxLength={200} />
          <TextField label="Note" value={note} onChange={setNote} placeholder="Optional detail" maxLength={1000} />
          <Button type="submit" primary disabled={busy}>+ Add</Button>
        </div>
        {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
      </form>

      {res.loading && !res.data ? (
        <LoadingRows rows={6} />
      ) : res.error && !res.data ? (
        <ErrorState message="Could not load catalysts." details={res.error.message} onRetry={res.reload} />
      ) : catalysts.length === 0 ? (
        <EmptyState>No catalysts match the current filter.</EmptyState>
      ) : (
        <DataTable label="Dated catalyst tracker" columns={cols} rows={catalysts} rowKey={(c) => c.catalystId} />
      )}
    </div>
  );
}
