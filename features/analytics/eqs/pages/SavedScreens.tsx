import { useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import { formatDay } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { DEFAULT_WEIGHTS, describeRule } from "../eqsEngine";
import type { SavedScreen } from "../types";

export default function SavedScreens() {
  const res = useApi<{ screens: SavedScreen[] }>("/api/eqs/screens");
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<SavedScreen | null>(null);
  const [editName, setEditName] = useState("");
  const [editNote, setEditNote] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const screens = res.data?.screens ?? [];

  useWindowStatus({
    source: "Shared team equity screens (D1)",
    rows: screens.length,
    updatedAt: null,
    stale: false,
  });

  const create = async () => {
    setMsg(null);
    if (!name.trim()) {
      setMsg({ kind: "error", text: "Enter a screen name." });
      return;
    }
    try {
      await api.post("/api/eqs/screens", {
        name: name.trim(),
        rules: [],
        weights: DEFAULT_WEIGHTS,
        note: note.trim() || null,
      });
      setName("");
      setNote("");
      setMsg({ kind: "success", text: "Screen created." });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const startEdit = (s: SavedScreen) => {
    setEditing(s);
    setEditName(s.name);
    setEditNote(s.note ?? "");
    setMsg(null);
  };

  const saveEdit = async () => {
    if (!editing) return;
    if (!editName.trim()) {
      setMsg({ kind: "error", text: "Screen name cannot be empty." });
      return;
    }
    setMsg(null);
    try {
      await api.patch(`/api/eqs/screens/${encodeURIComponent(editing.screenId)}`, {
        version: editing.version,
        name: editName.trim(),
        note: editNote.trim() || null,
      });
      setEditing(null);
      setMsg({ kind: "success", text: "Screen updated." });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const remove = async (s: SavedScreen) => {
    setMsg(null);
    try {
      await api.delete(`/api/eqs/screens/${encodeURIComponent(s.screenId)}`);
      if (editing?.screenId === s.screenId) setEditing(null);
      setMsg({ kind: "success", text: `Deleted "${s.name}".` });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const openScreen = (s: SavedScreen, targetSubpage: "" | "FACTOR") => {
    setOptions({ screen: s.name });
    setSubpage(targetSubpage);
  };

  const columns: Column<SavedScreen>[] = [
    {
      key: "name",
      header: "Screen",
      sortValue: (s) => s.name,
      render: (s) => (
        <button type="button" className="rs-link" onClick={() => openScreen(s, "")}>
          <strong>{s.name}</strong>
        </button>
      ),
    },
    {
      key: "rules",
      header: "Rules",
      sortValue: (s) => s.rules.length,
      render: (s) =>
        s.rules.length === 0 ? (
          <span className="rs-muted">None</span>
        ) : (
          s.rules.map(describeRule).join(" · ")
        ),
    },
    {
      key: "weights",
      header: "Weights (V/Q/G/M/LV)",
      render: (s) =>
        s.weights
          ? `${s.weights.value}/${s.weights.quality}/${s.weights.growth}/${s.weights.momentum}/${s.weights.lowVol}`
          : <span className="rs-muted">Default</span>,
    },
    {
      key: "note",
      header: "Note",
      render: (s) => s.note ?? <span className="rs-muted">—</span>,
    },
    {
      key: "by",
      header: "Created",
      sortValue: (s) => s.createdAt,
      render: (s) => `${s.createdBy} · ${formatDay(s.createdAt.slice(0, 10))}`,
    },
    {
      key: "act",
      header: "",
      render: (s) => (
        <div className="rs-actions">
          <Button onClick={() => openScreen(s, "")}>Open</Button>
          <Button onClick={() => openScreen(s, "FACTOR")}>Rank</Button>
          <Button onClick={() => startEdit(s)}>Edit</Button>
          <Button onClick={() => void remove(s)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Saved Screens</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Screen</Button>
          <Button onClick={() => setSubpage("FACTOR")}>Factor Rank</Button>
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">New screen</h3>
        <div className="ui-form">
          <TextField
            label="Screen name"
            value={name}
            onChange={setName}
            placeholder="e.g. Compounders"
            maxLength={100}
          />
          <TextField
            label="Note"
            value={note}
            onChange={setNote}
            placeholder="Optional research rationale"
            maxLength={500}
          />
          <div className="rs-actions">
            <Button primary onClick={() => void create()}>
              Create Screen
            </Button>
          </div>
          {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
        </div>
      </div>

      {editing && (
        <div className="rs-card">
          <h3 className="rs-card__title">Edit "{editing.name}" (v{editing.version})</h3>
          <div className="ui-form">
            <TextField
              label="Screen name"
              value={editName}
              onChange={setEditName}
              maxLength={100}
            />
            <TextField
              label="Note"
              value={editNote}
              onChange={setEditNote}
              maxLength={500}
            />
            <div className="rs-actions">
              <Button primary onClick={() => void saveEdit()}>Save Changes</Button>
              <Button onClick={() => setEditing(null)}>Cancel</Button>
            </div>
          </div>
        </div>
      )}

      {res.loading && !res.data ? (
        <LoadingRows rows={5} />
      ) : res.error && !res.data ? (
        <ErrorState
          message="Could not load saved screens."
          details={res.error.message}
          onRetry={res.reload}
        />
      ) : screens.length === 0 ? (
        <EmptyState>
          No saved screens yet. Create one here or save filters directly from EQS or EQS FACTOR.
        </EmptyState>
      ) : (
        <DataTable
          label="Saved equity screens"
          columns={columns}
          rows={screens}
          rowKey={(s) => s.screenId}
        />
      )}
    </div>
  );
}
