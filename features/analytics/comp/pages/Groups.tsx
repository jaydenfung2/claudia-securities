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
import type { CompGroup } from "../types";

export default function Groups() {
  const res = useApi<{ groups: CompGroup[] }>("/api/comp/groups");
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const [name, setName] = useState("");
  const [symbolsText, setSymbolsText] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const groups = res.data?.groups ?? [];

  useWindowStatus({
    source: "Shared team peer groups (D1)",
    rows: groups.length,
    updatedAt: null,
    stale: false,
  });

  const create = async () => {
    setMsg(null);
    const symbols = [...new Set(symbolsText.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))];
    if (!name.trim() || symbols.length === 0) {
      setMsg({ kind: "error", text: "Enter a group name and at least one ticker." });
      return;
    }
    try {
      await api.post("/api/comp/groups", { name: name.trim(), symbols, note: note.trim() || null });
      setName("");
      setSymbolsText("");
      setNote("");
      setMsg({ kind: "success", text: "Peer group created." });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const cols: Column<CompGroup>[] = [
    {
      key: "name",
      header: "Group",
      render: (g) => (
        <button
          type="button"
          className="rs-link"
          onClick={() => {
            setOptions({ group: g.name, peers: null, preset: null });
            setSubpage("");
          }}
        >
          <strong>{g.name}</strong>
        </button>
      ),
    },
    { key: "syms", header: "Tickers", render: (g) => g.symbols.join(", ") },
    { key: "note", header: "Note", render: (g) => g.note ?? <span className="rs-muted">—</span> },
    { key: "by", header: "Created", render: (g) => `${g.createdBy} · ${formatDay(g.createdAt.slice(0, 10))}` },
    {
      key: "act",
      header: "",
      render: (g) => (
        <div className="rs-actions">
          <Button
            onClick={() => {
              setOptions({ group: g.name, peers: null, preset: null });
              setSubpage("");
            }}
          >
            Open
          </Button>
          <Button
            onClick={async () => {
              await api.delete(`/api/comp/groups/${encodeURIComponent(g.groupId)}`);
              res.reload();
            }}
          >
            Delete
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Shared Peer Groups</h2>
        <Button onClick={() => setSubpage("")}>Back to Comps Table</Button>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">New peer group</h3>
        <div className="ui-form">
          <TextField label="Group name" value={name} onChange={setName} placeholder="e.g. Hyperscalers" maxLength={100} />
          <TextField label="Tickers (comma separated)" value={symbolsText} onChange={setSymbolsText} placeholder="MSFT,AMZN,GOOGL,META,ORCL" />
          <TextField label="Note" value={note} onChange={setNote} placeholder="Optional research rationale" maxLength={500} />
          <div className="rs-actions">
            <Button primary onClick={() => void create()}>Create peer group</Button>
          </div>
          {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
        </div>
      </div>

      {res.loading && !res.data ? (
        <LoadingRows rows={5} />
      ) : res.error && !res.data ? (
        <ErrorState message="Could not load peer groups." details={res.error.message} onRetry={res.reload} />
      ) : groups.length === 0 ? (
        <EmptyState>No custom peer groups saved yet. Built-in presets are always available in COMP.</EmptyState>
      ) : (
        <DataTable label="Saved peer groups" columns={cols} rows={groups} rowKey={(g) => g.groupId} />
      )}
    </div>
  );
}
