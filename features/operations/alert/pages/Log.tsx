import { useMemo, useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatTimestamp } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import type { AlertEvent } from "../types";

export default function Log({ options }: FeaturePageProps) {
  const initialUnacked = options["unacked"] === "1" || options["unacked"]?.toLowerCase() === "true";
  const [unackedOnly, setUnackedOnly] = useState(initialUnacked);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const query = unackedOnly ? "?unacked=1" : "";
  const res = useApi<{ events: AlertEvent[] }>(`/api/alert/events${query}`);
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const events = res.data?.events ?? [];
  const openCount = useMemo(() => events.filter((e) => !e.acked).length, [events]);

  useWindowStatus({
    source: unackedOnly ? "Alert log (open only)" : "Alert log (D1)",
    rows: events.length,
    updatedAt: events[0]?.triggeredAt ?? null,
    stale: false,
  });

  const acknowledge = async (ev: AlertEvent) => {
    setMsg(null);
    try {
      await api.patch(`/api/alert/events/${encodeURIComponent(ev.eventId)}/ack`, {});
      setMsg({ kind: "success", text: "Alert acknowledged." });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const cols: Column<AlertEvent>[] = [
    {
      key: "time",
      header: "Triggered (UK)",
      sortValue: (e) => e.triggeredAt,
      csvValue: (e) => formatTimestamp(e.triggeredAt),
      render: (e) => formatTimestamp(e.triggeredAt),
    },
    {
      key: "symbol",
      header: "Symbol",
      sortValue: (e) => e.symbol ?? "PORTFOLIO",
      render: (e) =>
        e.symbol ? (
          <button type="button" className="rs-link" onClick={() => setActiveTicker(e.symbol ?? "")}>
            <strong>{e.symbol}</strong>
          </button>
        ) : (
          <span className="rs-muted">Portfolio</span>
        ),
    },
    {
      key: "message",
      header: "Message",
      sortValue: (e) => e.message,
      render: (e) => e.message,
    },
    {
      key: "value",
      header: "Value",
      numeric: true,
      sortValue: (e) => e.triggeredValue,
      render: (e) =>
        e.triggeredValue !== null ? e.triggeredValue.toFixed(2) : <span className="rs-muted">—</span>,
    },
    {
      key: "status",
      header: "Status",
      sortValue: (e) => (e.acked ? "Acked" : "Open"),
      render: (e) => (
        <span className={e.acked ? "rs-tag" : "rs-tag rs-tag--down"}>
          {e.acked ? "Acked" : "Open"}
        </span>
      ),
    },
    {
      key: "ackedBy",
      header: "Acknowledged",
      sortValue: (e) => e.ackedAt ?? "",
      csvValue: (e) =>
        e.acked && e.ackedAt ? `${e.ackedBy ?? ""} ${formatTimestamp(e.ackedAt)}`.trim() : "",
      render: (e) =>
        e.acked && e.ackedAt ? (
          `${e.ackedBy ?? "—"} · ${formatTimestamp(e.ackedAt)}`
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
    {
      key: "action",
      header: "",
      render: (e) =>
        e.acked ? null : <Button onClick={() => void acknowledge(e)}>Acknowledge</Button>,
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Triggered Alert Log</h2>
          <div className="rs-head__sub">
            {openCount} open of {events.length} event(s)
          </div>
        </div>
        <div className="rs-actions">
          <Button
            className={unackedOnly ? "rs-on" : undefined}
            onClick={() => setUnackedOnly((v) => !v)}
          >
            {unackedOnly ? "Showing open only" : "Filter open only"}
          </Button>
          <Button onClick={res.reload}>Refresh</Button>
          <Button onClick={() => setSubpage("")}>Back to Rules</Button>
        </div>
      </div>

      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}

      {res.loading && !res.data ? (
        <LoadingRows rows={5} />
      ) : res.error && !res.data ? (
        <ErrorState message="Could not load alert events." details={res.error.message} onRetry={res.reload} />
      ) : events.length === 0 ? (
        <EmptyState>
          {unackedOnly ? "No unacknowledged alerts." : "No alert events have triggered yet."}
        </EmptyState>
      ) : (
        <DataTable
          label="Triggered alert events"
          columns={cols}
          rows={events}
          rowKey={(e) => e.eventId}
          exportCsv="alert-events"
          initialSort={{ key: "time", dir: "desc" }}
        />
      )}
    </div>
  );
}
