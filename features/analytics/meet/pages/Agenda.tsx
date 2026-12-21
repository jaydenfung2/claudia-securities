import { useState } from "react";
import { api, errorText, useApi, useConnectivityStore } from "@shared/api";
import { useHasRole } from "@shared/auth";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { Month } from "./Month";
import { formatDay, todayUk } from "@shared/format";
import {
  Button, EmptyState, ErrorState, FormMessage, LoadingRows,
  useOpenCommand, useSetOptions, useWindowStatus,
} from "@shared/ui";
import { outcomes, type MeetingItem, type MeetingOutcome } from "../types";
import "../meet.css";

const labels: Record<MeetingItem["status"], string> = {
  suggested: "Suggested", approved: "Approved", declined: "Declined",
  deferred: "Deferred", escalated: "Referred to IC", cancelled: "Cancelled",
};

export default function Agenda({ ticker, options }: FeaturePageProps) {
  const canSuggest = useHasRole("trade");
  const admin = useHasRole("admin");
  const canDecide = useHasRole("pm");
  const online = useConnectivityStore((s) => s.online);
  const setOptions = useSetOptions();
  const open = useOpenCommand();
  const { data, error, loading, reload } = useApi<{ items: MeetingItem[] }>("/api/meet");
  const dates = [...new Set(data?.items.map((item) => item.date))].sort();
  const today = todayUk();
  const requested = options.date ?? "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(requested) && Number.isFinite(Date.parse(requested))
    ? requested : dates.find((day) => day >= today) || today;
  const [calendar, setCalendar] = useState(true);
  const [removal, setRemoval] = useState<{ scope: "item" | "agenda"; items: MeetingItem[] } | null>(null);
  const agenda = data?.items.filter((item) => item.date === date) ?? [];
  const [draft, setDraft] = useState<{ original?: MeetingItem; date: string; symbol: string; title: string; note: string } | null>(null);
  const [review, setReview] = useState<{ item: MeetingItem; status: MeetingOutcome | ""; decision: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const disabled = busy || !online || loading;
  const editing = !!draft || !!review || !!removal;
  function choose(value: string) {
    setOptions({ date: value || null });
    setMessage(null);
  }
  useWindowStatus({ source: !online ? "offline" : error ? "error" : "meet_items", rows: agenda.length, stale: !online });

  async function submit(action: () => Promise<unknown>, text: string) {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage({ kind: "success", text });
      setDraft(null);
      setReview(null);
      setRemoval(null);
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="meet-page">
      <div className="meet-row">
        <strong>Weekly PM agenda</strong>
        <input aria-label="Meeting date" className="ui-input" type="date" value={date} disabled={busy || editing}
          onChange={(e) => { setOptions({ date: e.target.value || null }); setMessage(null); }} />
        {dates.length > 0 && (
          <select className="ui-input" aria-label="Saved agendas" disabled={busy || editing}
            value={dates.includes(date) ? date : ""} onChange={(e) => { setOptions({ date: e.target.value }); setMessage(null); }}>
            <option disabled value="">Saved this month</option>
            {dates.filter(day => day.startsWith(date.slice(0, 7))).map((day) => <option key={day} value={day}>{day}</option>)}
          </select>
        )}
        <Button aria-pressed={calendar} onClick={() => setCalendar(!calendar)}>Calendar</Button>
        <Button onClick={reload} disabled={busy || loading}>Refresh</Button>
        {canSuggest && !editing && (
          <Button primary disabled={disabled} onClick={() => {
            setMessage(null);
            setDraft({ date, symbol: ticker ?? "", title: "", note: "" });
          }}>Suggest item</Button>
        )}
        {admin && !editing && agenda.length > 0 && <Button disabled={disabled}
          onClick={() => setRemoval({ scope: "agenda", items: agenda })}>Remove agenda</Button>}
      </div>
      <div className="meet-layout">
      {calendar && <Month date={date} items={data?.items ?? []} select={choose} disabled={busy || editing} />}
      <div className="meet-detail">
      <strong>{formatDay(date)}</strong>
      <div className="meet-meta">
        {agenda.length} items · {agenda.filter((i) => i.status === "suggested").length} suggested · Decisions never place trades.
      </div>
      {!online && <FormMessage>Offline. Reconnect to update the agenda.</FormMessage>}
      {message && <FormMessage kind={message.kind}>{message.text}</FormMessage>}
      {removal && admin && <div className="meet-panel" role="alert">
        <strong>Remove {removal.scope === "agenda" ? "all " + removal.items.length + " topics" : removal.items[0]?.title} from {formatDay(removal.items[0]!.date)}?</strong>
        <div>Hidden for everyone, including in IC and HUB. Audit history is retained.</div>
        <div className="meet-row">
          <Button disabled={disabled} onClick={() => void submit(() => api.post("/api/meet/archive", {
            date: removal.items[0]!.date, scope: removal.scope, items: removal.items.map(({ id, version }) => ({ id, version })),
          }), "Removed from the meeting calendar.")}>Confirm removal</Button>
          <Button disabled={busy} onClick={() => setRemoval(null)}>Keep</Button>
        </div>
      </div>}
      {draft && canSuggest && (
        <form className="meet-panel" onSubmit={(e) => {
          e.preventDefault();
          const body = { date: draft.date, title: draft.title, note: draft.note, symbol: draft.symbol.trim() || null };
          const original = draft.original;
          void submit(async () => {
            if (original) await api.patch("/api/meet/" + original.id + "/details", { ...body, version: original.version });
            else await api.post("/api/meet", body);
            setOptions({ date: body.date });
          }, original ? "Agenda item updated." : "Added to the " + body.date + " agenda.");
        }}>
          <div className="meet-row">
            <input className="ui-input" aria-label="Topic date" type="date" required value={draft.date}
              onChange={e => setDraft({ ...draft, date: e.target.value })} />
            <input className="ui-input" placeholder="Ticker (optional)" aria-label="Ticker" maxLength={24}
              value={draft.symbol} onChange={(e) => setDraft({ ...draft, symbol: e.target.value.toUpperCase() })} />
            <input className="ui-input meet-grow" placeholder="Discussion topic" aria-label="Discussion topic" required
              maxLength={180} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          </div>
          <textarea className="ui-input" placeholder="Context or requested decision (optional)" aria-label="Context" maxLength={4000}
            value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          <div className="meet-row">
            <Button primary type="submit" disabled={disabled || !draft.title.trim()}>{draft.original ? "Save changes" : "Add to agenda"}</Button>
            <Button disabled={busy} onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {error && <ErrorState message={errorText(error)} onRetry={reload} />}
      {loading && !data && <LoadingRows rows={4} />}
      {!loading && !error && !agenda.length && <EmptyState>No items for {date}. Choose a meeting date above.</EmptyState>}
      {agenda.map((item) => (
        <article className="meet-panel" key={item.id}>
          <div className="meet-row">
            {item.symbol && <Button onClick={() => open("HUB", { ticker: item.symbol, mode: "tab" })}>{item.symbol}</Button>}
            <strong className="meet-grow">{item.title}</strong>
            <span className="meet-meta">By {item.createdBy}</span>
            <strong className="meet-status">{item.icResult ? "IC " + item.icResult : labels[item.status]}</strong>
            {!editing && (canDecide || (canSuggest && item.own && item.status === "suggested")) &&
              <Button disabled={disabled} onClick={() => setDraft({ original: item, date: item.date,
                title: item.title, symbol: item.symbol ?? "", note: item.note })}>Edit</Button>}
            {!editing && admin && <Button disabled={disabled}
              onClick={() => setRemoval({ scope: "item", items: [item] })}>Remove item</Button>}
            {item.status === "escalated" && !item.icResult && <Button onClick={() => open("IC", { mode: "tab" })}>Open IC</Button>}
            {canDecide && !editing && (item.status === "suggested" || item.status === "deferred") && (
              <Button disabled={disabled} onClick={() => { setReview({ item, status: "", decision: "" }); setMessage(null); }}>
                Record outcome
              </Button>
            )}
          </div>
          {item.note && <div className="meet-text">{item.note}</div>}
          {item.decision && <div className="meet-text"><strong>{item.decidedBy}</strong> · {item.decision}</div>}
          {item.icResult && <div className="meet-text"><strong>IC {item.icResult} / {item.icBy}</strong> {item.icNote}</div>}
          {canDecide && review?.item.id === item.id && (
            <form className="meet-row" onSubmit={(e) => {
              e.preventDefault();
              void submit(() => api.patch("/api/meet/" + item.id, {
                version: review.item.version, status: review.status, decision: review.decision,
              }), "PM outcome recorded.");
            }}>
              <select className="ui-input" aria-label="Outcome" required value={review.status}
                onChange={(e) => setReview({ ...review, status: e.target.value as MeetingOutcome })}>
                <option value="" disabled>Choose outcome</option>
                {outcomes.map((value) => <option key={value} value={value}>{labels[value]}</option>)}
              </select>
              <textarea className="ui-input meet-grow" required aria-label="Rationale" placeholder="Rationale and next steps"
                maxLength={4000} value={review.decision} onChange={(e) => setReview({ ...review, decision: e.target.value })} />
              <Button primary type="submit" disabled={disabled || !review.status || !review.decision.trim() || review.item.version !== item.version}>
                Save outcome
              </Button>
              <Button disabled={busy} onClick={() => setReview(null)}>Cancel</Button>
              {review.item.version !== item.version && <FormMessage kind="error">Outcome changed. Cancel to review the new decision.</FormMessage>}
            </form>
          )}
        </article>
      ))}
      </div>
      </div>
    </section>
  );
}
