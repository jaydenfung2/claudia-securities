import { useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import { formatDay, todayUk } from "@shared/format";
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
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  CALENDAR_CATEGORIES,
  CALENDAR_IMPACTS,
  type CalendarCategory,
  type CalendarImpact,
  type CustomCalEvent,
} from "../types";
import "../cal.css";

const CATEGORY_OPTIONS = CALENDAR_CATEGORIES.map((c) => ({ value: c, label: c.replace("_", " ") }));
const IMPACT_OPTIONS = CALENDAR_IMPACTS.map((i) => ({ value: i, label: i }));

export default function CustomEvents() {
  const res = useApi<{ events: CustomCalEvent[] }>("/api/cal/events");
  const setSubpage = useSetSubpage();

  const [editing, setEditing] = useState<CustomCalEvent | null>(null);
  const [title, setTitle] = useState("");
  const [eventDate, setEventDate] = useState(todayUk());
  const [timeUk, setTimeUk] = useState("");
  const [category, setCategory] = useState<CalendarCategory>("custom");
  const [impact, setImpact] = useState<CalendarImpact>("medium");
  const [symbol, setSymbol] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const events = res.data?.events ?? [];

  useWindowStatus({
    source: "Shared team custom events (D1)",
    rows: events.length,
    updatedAt: null,
    stale: false,
  });

  const resetForm = () => {
    setEditing(null);
    setTitle("");
    setEventDate(todayUk());
    setTimeUk("");
    setCategory("custom");
    setImpact("medium");
    setSymbol("");
    setNote("");
  };

  const startEdit = (ev: CustomCalEvent) => {
    setEditing(ev);
    setTitle(ev.title);
    setEventDate(ev.eventDate);
    setTimeUk(ev.timeUk ?? "");
    setCategory(ev.category);
    setImpact(ev.impact);
    setSymbol(ev.symbol ?? "");
    setNote(ev.note ?? "");
    setMsg(null);
  };

  const submit = async () => {
    setMsg(null);
    if (!title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
      setMsg({ kind: "error", text: "Enter an event title and valid YYYY-MM-DD date." });
      return;
    }

    const payload = {
      title: title.trim(),
      eventDate,
      timeUk: timeUk.trim() || null,
      category,
      impact,
      symbol: symbol.trim() ? symbol.trim().toUpperCase() : null,
      note: note.trim() || null,
    };

    try {
      if (editing) {
        await api.patch(`/api/cal/events/${encodeURIComponent(editing.eventId)}`, {
          version: editing.version,
          ...payload,
        });
        setMsg({ kind: "success", text: "Custom event updated." });
      } else {
        await api.post("/api/cal/events", payload);
        setMsg({ kind: "success", text: "Custom event added." });
      }
      resetForm();
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const remove = async (ev: CustomCalEvent) => {
    setMsg(null);
    try {
      await api.delete(`/api/cal/events/${encodeURIComponent(ev.eventId)}`);
      if (editing?.eventId === ev.eventId) resetForm();
      setMsg({ kind: "success", text: "Custom event deleted." });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const cols: Column<CustomCalEvent>[] = [
    {
      key: "date",
      header: "Date",
      width: "100px",
      render: (e) => formatDay(e.eventDate),
      sortValue: (e) => e.eventDate,
    },
    {
      key: "time",
      header: "Time",
      width: "80px",
      render: (e) => e.timeUk ?? <span className="rs-muted">—</span>,
    },
    {
      key: "cat",
      header: "Category",
      width: "94px",
      render: (e) => <span className="cal-badge">{e.category.replace("_", " ")}</span>,
      sortValue: (e) => e.category,
    },
    {
      key: "impact",
      header: "Impact",
      width: "74px",
      render: (e) => <span className={`cal-badge cal-badge--${e.impact}`}>{e.impact}</span>,
      sortValue: (e) => e.impact,
    },
    {
      key: "symbol",
      header: "Symbol",
      width: "78px",
      render: (e) => e.symbol ?? <span className="rs-muted">MKT</span>,
      sortValue: (e) => e.symbol ?? "",
    },
    { key: "title", header: "Title", render: (e) => <strong>{e.title}</strong>, sortValue: (e) => e.title },
    { key: "note", header: "Note", render: (e) => e.note ?? <span className="rs-muted">—</span> },
    {
      key: "created",
      header: "Created",
      width: "120px",
      render: (e) => `${e.createdBy} · ${formatDay(e.createdAt.slice(0, 10))}`,
    },
    {
      key: "actions",
      header: "",
      width: "120px",
      render: (e) => (
        <div className="rs-actions">
          <Button onClick={() => startEdit(e)}>Edit</Button>
          <Button onClick={() => void remove(e)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Team Custom Events</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Calendar</Button>
          <Button onClick={() => setSubpage("AGENDA")}>Agenda</Button>
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">{editing ? "Edit custom event" : "Add custom event"}</h3>
        <div className="ui-form">
          <TextField
            label="Title"
            value={title}
            onChange={setTitle}
            placeholder="e.g. NVDA GTC Keynote"
            maxLength={160}
          />
          <DateField label="Date" value={eventDate} onChange={setEventDate} />
          <TextField
            label="Time (UK)"
            value={timeUk}
            onChange={setTimeUk}
            placeholder="e.g. 16:00 UK"
            maxLength={30}
          />
          <Select
            label="Category"
            value={category}
            onChange={(v) => setCategory(v as CalendarCategory)}
            options={CATEGORY_OPTIONS}
          />
          <Select
            label="Impact"
            value={impact}
            onChange={(v) => setImpact(v as CalendarImpact)}
            options={IMPACT_OPTIONS}
          />
          <TextField
            label="Ticker (optional)"
            value={symbol}
            onChange={setSymbol}
            placeholder="e.g. NVDA"
            maxLength={20}
          />
          <TextField
            label="Note"
            value={note}
            onChange={setNote}
            placeholder="Optional catalyst context"
            maxLength={500}
          />
          <div className="rs-actions">
            <Button primary onClick={() => void submit()}>
              {editing ? "Save changes" : "Add event"}
            </Button>
            {editing && <Button onClick={resetForm}>Cancel edit</Button>}
          </div>
          {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
        </div>
      </div>

      {res.loading && !res.data ? (
        <LoadingRows rows={4} />
      ) : res.error && !res.data ? (
        <ErrorState message="Could not load custom events." details={res.error.message} onRetry={res.reload} />
      ) : events.length === 0 ? (
        <EmptyState>No custom team events saved yet.</EmptyState>
      ) : (
        <DataTable
          label="Team custom events"
          columns={cols}
          rows={events}
          rowKey={(e) => e.eventId}
          initialSort={{ key: "date", dir: "asc" }}
        />
      )}
    </div>
  );
}
