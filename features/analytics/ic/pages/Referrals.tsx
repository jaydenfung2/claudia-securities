import { useState } from "react";
import { api, errorText, useConnectivityStore } from "@shared/api";
import { useHasRole } from "@shared/auth";
import { formatDay, formatTimestamp } from "@shared/format";
import { Button, FormMessage, useOpenCommand } from "@shared/ui";
import type { MeetingItem } from "../../meet/types";

export function Referrals({ items, reload, history = false }: {
  items: MeetingItem[]; reload: () => void; history?: boolean;
}) {
  const canClose = useHasRole("pm");
  const online = useConnectivityStore(s => s.online);
  const open = useOpenCommand();
  const [draft, setDraft] = useState<{ item: MeetingItem; result: "resolved" | "cancelled"; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    if (!draft || !online || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.patch("/api/meet/" + draft.item.id + "/close", {
        version: draft.item.version, result: draft.result, note: draft.note,
      });
      setDraft(null);
      reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <h3 className="rs-card__title">{history ? "Closed escalations" : "PM escalations"} ({items.length})</h3>
    {!items.length && <p>No {history ? "closed" : "open"} escalations.</p>}
    {items.map(item => <section key={item.id} className="rs-card">
      <div className="rs-actions">
        <button className="rs-link" onClick={() => open("MEET", { options: { date: item.date }, mode: "tab" })}>
          {formatDay(item.date)}
        </button>
        <span>{item.symbol ?? "Fund"} / {item.createdBy}</span>
      </div>
      <h4 className="rs-card__title">{item.title}</h4>
      {item.note && <p>{item.note}</p>}
      <p><strong>{item.decidedBy ?? "PM"} / </strong>{item.decision}</p>
      {item.icResult && <p><strong>IC {item.icResult} / {item.icBy} / {item.icAt && formatTimestamp(item.icAt)}</strong> {item.icNote}</p>}
      {!history && canClose && !draft && <div className="rs-actions">
        <Button disabled={!online} onClick={() => setDraft({ item, result: "resolved", note: "" })}>Resolve</Button>
        <Button disabled={!online} onClick={() => setDraft({ item, result: "cancelled", note: "" })}>Cancel escalation</Button>
      </div>}
      {draft?.item.id === item.id && <form onSubmit={e => { e.preventDefault(); void save(); }}>
        <textarea className="ui-input" aria-label="Closure note" placeholder="Record the outcome or reason for cancellation"
          required maxLength={4000} value={draft.note} onChange={e => setDraft({ ...draft, note: e.target.value })} />
        <div className="rs-actions">
          <Button primary type="submit" disabled={busy || !online || !draft.note.trim()}>
            {draft.result === "resolved" ? "Confirm resolution" : "Confirm cancellation"}
          </Button>
          <Button disabled={busy} onClick={() => { setError(""); setDraft(null); }}>Keep open</Button>
        </div>
        {error && <FormMessage kind="error">{error}</FormMessage>}
      </form>}
    </section>)}
  </>;
}
