import { useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  Select,
  TextField,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import type { ErnNote, ErnStance } from "../types";

const STANCE_OPTIONS: { value: ErnStance; label: string }[] = [
  { value: "bullish", label: "Bullish" },
  { value: "neutral", label: "Neutral" },
  { value: "bearish", label: "Bearish" },
  { value: "watch", label: "Watch" },
];

function stanceTagClass(stance: ErnStance): string {
  if (stance === "bullish") return "rs-tag rs-tag--up";
  if (stance === "bearish") return "rs-tag rs-tag--down";
  if (stance === "watch") return "rs-tag rs-tag--accent";
  return "rs-tag";
}

/** Shared quarter earnings note panel supporting create, versioned edit, and delete via /api/ern/notes. */
export function NotesPanel({
  symbol,
  defaultPeriod = "",
  updateStatus = false,
}: {
  symbol: string | null;
  defaultPeriod?: string;
  updateStatus?: boolean;
}) {
  const query = symbol ? `?symbol=${encodeURIComponent(symbol.toUpperCase())}` : "";
  const notesRes = useApi<{ notes: ErnNote[] }>(`/api/ern/notes${query}`);
  const notes = notesRes.data?.notes ?? [];

  const [newSymbol, setNewSymbol] = useState(symbol?.toUpperCase() ?? "");
  const [fiscalPeriod, setFiscalPeriod] = useState(defaultPeriod);
  const [stance, setStance] = useState<ErnStance>("neutral");
  const [noteText, setNoteText] = useState("");
  const [editing, setEditing] = useState<ErnNote | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useWindowStatus(
    updateStatus
      ? { source: "Shared earnings notes (D1)", rows: notes.length, updatedAt: null, stale: false }
      : {},
  );

  const activeSym = (symbol ?? newSymbol).trim().toUpperCase();

  const resetForm = () => {
    setEditing(null);
    setFiscalPeriod(defaultPeriod);
    setStance("neutral");
    setNoteText("");
    if (!symbol) setNewSymbol("");
  };

  const save = async () => {
    setMsg(null);
    if (!activeSym || !fiscalPeriod.trim() || !noteText.trim()) {
      setMsg({ kind: "error", text: "Symbol, fiscal period, and note are required." });
      return;
    }
    setBusy(true);
    try {
      if (editing) {
        await api.patch(`/api/ern/notes/${encodeURIComponent(editing.noteId)}`, {
          version: editing.version,
          symbol: activeSym,
          fiscalPeriod: fiscalPeriod.trim(),
          stance,
          note: noteText.trim(),
        });
        setMsg({ kind: "success", text: `Updated note for ${activeSym} ${fiscalPeriod.trim()}.` });
      } else {
        await api.post("/api/ern/notes", {
          symbol: activeSym,
          fiscalPeriod: fiscalPeriod.trim(),
          stance,
          note: noteText.trim(),
        });
        setMsg({ kind: "success", text: `Saved note for ${activeSym} ${fiscalPeriod.trim()}.` });
      }
      resetForm();
      notesRes.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (n: ErnNote) => {
    setEditing(n);
    if (!symbol) setNewSymbol(n.symbol);
    setFiscalPeriod(n.fiscalPeriod);
    setStance(n.stance);
    setNoteText(n.note);
    setMsg(null);
  };

  const remove = async (n: ErnNote) => {
    setMsg(null);
    try {
      await api.delete(`/api/ern/notes/${encodeURIComponent(n.noteId)}`);
      if (editing?.noteId === n.noteId) resetForm();
      notesRes.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const cols: Column<ErnNote>[] = [
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (n) => n.symbol,
      render: (n) => <strong>{n.symbol}</strong>,
    },
    {
      key: "period",
      header: "Period",
      sortValue: (n) => n.fiscalPeriod,
      render: (n) => n.fiscalPeriod,
    },
    {
      key: "stance",
      header: "Stance",
      sortValue: (n) => n.stance,
      render: (n) => <span className={stanceTagClass(n.stance)}>{n.stance.toUpperCase()}</span>,
    },
    {
      key: "note",
      header: "Note",
      sortValue: (n) => n.note,
      render: (n) => n.note,
    },
    {
      key: "meta",
      header: "Author",
      sortValue: (n) => n.createdAt,
      csvValue: (n) => `${n.createdBy} ${n.createdAt.slice(0, 10)}`,
      render: (n) => `${n.createdBy} · ${n.createdAt.slice(0, 10)}`,
    },
    {
      key: "act",
      header: "",
      render: (n) => (
        <div className="rs-actions">
          <Button onClick={() => startEdit(n)}>Edit</Button>
          <Button onClick={() => void remove(n)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div className="rs-card">
      <h3 className="rs-card__title">
        {editing ? `Edit note (${editing.symbol} ${editing.fiscalPeriod})` : "Quarter research notes"}
      </h3>
      <div className="rs-controls">
        {!symbol && (
          <TextField
            label="Ticker"
            value={newSymbol}
            onChange={setNewSymbol}
            placeholder="NVDA"
            maxLength={20}
          />
        )}
        <TextField
          label="Fiscal period"
          value={fiscalPeriod}
          onChange={setFiscalPeriod}
          placeholder="Q4 FY2025"
          maxLength={40}
        />
        <Select
          label="Stance"
          value={stance}
          onChange={(v) => setStance(v as ErnStance)}
          options={STANCE_OPTIONS}
        />
        <TextField
          label="Note"
          value={noteText}
          onChange={setNoteText}
          placeholder="Margin beat, guide raised, receivables watched"
          maxLength={2000}
        />
        <Button primary disabled={busy} onClick={() => void save()}>
          {editing ? "Update note" : "Save note"}
        </Button>
        {editing && (
          <Button disabled={busy} onClick={resetForm}>
            Cancel
          </Button>
        )}
      </div>
      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}

      {notesRes.loading && !notesRes.data ? (
        <LoadingRows rows={3} />
      ) : notesRes.error && !notesRes.data ? (
        <ErrorState message="Could not load earnings notes." details={notesRes.error.message} onRetry={notesRes.reload} />
      ) : notes.length === 0 ? (
        <EmptyState>No quarter notes saved{symbol ? ` for ${symbol.toUpperCase()}` : ""} yet.</EmptyState>
      ) : (
        <DataTable
          label="Earnings research notes"
          columns={cols}
          rows={notes}
          rowKey={(n) => n.noteId}
          exportCsv={symbol ? `ern-notes-${symbol.toLowerCase()}` : "ern-notes"}
        />
      )}
    </div>
  );
}
