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
  Select,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  BACKTEST_MODES,
  FREQ_LABELS,
  MODE_LABELS,
  REBAL_FREQS,
  type BacktestMode,
  type RebalFreq,
  type SavedStrategy,
} from "../types";
import { useBtstState } from "../useBtstData";

export default function SavedStrategies() {
  const res = useApi<{ strategies: SavedStrategy[] }>("/api/btst/strategies");
  const setSubpage = useSetSubpage();
  const setOptions = useSetOptions();
  const { updateConfig, run } = useBtstState();

  const [name, setName] = useState("");
  const [symbolsText, setSymbolsText] = useState("SPY,QQQ,TLT,GLD");
  const [benchmark, setBenchmark] = useState("SPY");
  const [mode, setMode] = useState<BacktestMode>("equal_weight");
  const [freq, setFreq] = useState<RebalFreq>("monthly");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<{ id: string; version: number; name: string; note: string } | null>(null);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const strategies = res.data?.strategies ?? [];

  useWindowStatus({
    source: "Shared team backtest strategies (D1)",
    rows: strategies.length,
    updatedAt: null,
    stale: false,
  });

  const handleCreate = async () => {
    setMsg(null);
    const symbols = [...new Set(symbolsText.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))];
    if (!name.trim() || symbols.length === 0) {
      setMsg({ kind: "error", text: "Enter a strategy name and at least one ticker." });
      return;
    }
    try {
      await api.post("/api/btst/strategies", {
        name: name.trim(),
        config: {
          symbols,
          benchmark: benchmark.trim().toUpperCase() || "SPY",
          mode,
          freq,
          commissionBps: 5,
          slippageBps: 5,
        },
        note: note.trim() || null,
      });
      setName("");
      setNote("");
      setMsg({ kind: "success", text: "Strategy created." });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const handleSaveEdit = async () => {
    if (!editing) return;
    setMsg(null);
    try {
      await api.patch(`/api/btst/strategies/${encodeURIComponent(editing.id)}`, {
        version: editing.version,
        name: editing.name.trim(),
        note: editing.note.trim() || null,
      });
      setEditing(null);
      setMsg({ kind: "success", text: "Strategy updated." });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const handleDelete = async (id: string) => {
    setMsg(null);
    try {
      await api.delete(`/api/btst/strategies/${encodeURIComponent(id)}`);
      setMsg({ kind: "success", text: "Strategy deleted." });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const loadStrategy = (s: SavedStrategy) => {
    updateConfig(s.config);
    setOptions({ mode: s.config.mode, freq: s.config.freq });
    setSubpage("");
    void run(s.config);
  };

  const cols: Column<SavedStrategy>[] = [
    {
      key: "name",
      header: "Strategy",
      sortValue: (s) => s.name,
      render: (s) => (
        <button type="button" className="rs-link" onClick={() => loadStrategy(s)}>
          <strong>{s.name}</strong>
        </button>
      ),
    },
    { key: "mode", header: "Mode", sortValue: (s) => s.config.mode, render: (s) => MODE_LABELS[s.config.mode] ?? s.config.mode },
    { key: "freq", header: "Freq", sortValue: (s) => s.config.freq, render: (s) => FREQ_LABELS[s.config.freq] ?? s.config.freq },
    { key: "syms", header: "Universe", render: (s) => s.config.symbols.join(", ") },
    { key: "bench", header: "Bench", render: (s) => s.config.benchmark },
    { key: "note", header: "Note", render: (s) => s.note ?? <span className="rs-muted">—</span> },
    { key: "by", header: "Created", render: (s) => `${s.createdBy} · ${formatDay(s.createdAt.slice(0, 10))}` },
    {
      key: "act",
      header: "",
      render: (s) => (
        <div className="rs-actions">
          <Button onClick={() => loadStrategy(s)}>Load</Button>
          <Button
            onClick={() =>
              setEditing({ id: s.strategyId, version: s.version, name: s.name, note: s.note ?? "" })
            }
          >
            Edit
          </Button>
          <Button onClick={() => void handleDelete(s.strategyId)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Saved Team Strategies</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Back to Run</Button>
          <Button onClick={() => setSubpage("STATS")}>Stats</Button>
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">New strategy</h3>
        <div className="rs-grid2">
          <div className="ui-form">
            <TextField label="Strategy name" value={name} onChange={setName} placeholder="e.g. Core Momentum 3" maxLength={100} />
            <TextField label="Tickers" value={symbolsText} onChange={setSymbolsText} placeholder="SPY,QQQ,IWM,TLT,GLD" />
            <TextField label="Benchmark" value={benchmark} onChange={setBenchmark} placeholder="SPY" />
          </div>
          <div className="ui-form">
            <Select
              label="Mode"
              value={mode}
              onChange={(v) => setMode(v as BacktestMode)}
              options={BACKTEST_MODES.map((m) => ({ value: m, label: MODE_LABELS[m] }))}
            />
            <Select
              label="Rebalance freq"
              value={freq}
              onChange={(v) => setFreq(v as RebalFreq)}
              options={REBAL_FREQS.map((f) => ({ value: f, label: FREQ_LABELS[f] }))}
            />
            <TextField label="Note" value={note} onChange={setNote} placeholder="Optional rationale" maxLength={500} />
          </div>
        </div>
        <div className="rs-actions">
          <Button primary onClick={() => void handleCreate()}>Create strategy</Button>
        </div>
        {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
      </div>

      {editing && (
        <div className="rs-card">
          <h3 className="rs-card__title">Edit strategy</h3>
          <div className="rs-controls">
            <TextField
              label="Name"
              value={editing.name}
              onChange={(v) => setEditing({ ...editing, name: v })}
              maxLength={100}
            />
            <TextField
              label="Note"
              value={editing.note}
              onChange={(v) => setEditing({ ...editing, note: v })}
              maxLength={500}
            />
            <Button primary onClick={() => void handleSaveEdit()}>Save changes</Button>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
          </div>
        </div>
      )}

      {res.loading && !res.data ? (
        <LoadingRows rows={5} />
      ) : res.error && !res.data ? (
        <ErrorState message="Could not load saved strategies." details={res.error.message} onRetry={res.reload} />
      ) : strategies.length === 0 ? (
        <EmptyState>No saved strategies yet. Create one above or save from the Run screen.</EmptyState>
      ) : (
        <DataTable label="Saved backtest strategies" columns={cols} rows={strategies} rowKey={(s) => s.strategyId} />
      )}
    </div>
  );
}
