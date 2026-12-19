import { useMemo, useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  FormMessage,
  LoadingRows,
  TextField,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { fmtPct, fmtPrice, fmtRelVol, fmtVol, PRESET_LISTS, sparklinePath } from "../monMath";
import type { MonList, MonRow } from "../types";
import { resolveActiveList, useMonData } from "../useMonData";
import "../mon.css";

function parseSymbols(raw: string): string[] {
  return [...new Set(raw.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))];
}

function pctClass(v: number | null): string | undefined {
  if (v === null || !Number.isFinite(v)) return undefined;
  if (v > 0) return "rs-up";
  if (v < 0) return "rs-down";
  return "rs-muted";
}

function Sparkline({ values, change }: { values: number[]; change: number | null }) {
  const d = sparklinePath(values, 68, 18);
  if (!d) return <span className="rs-muted">—</span>;
  const mod =
    change !== null && change > 0
      ? " mon-spark__line--up"
      : change !== null && change < 0
        ? " mon-spark__line--down"
        : "";
  return (
    <svg className="mon-spark" viewBox="0 0 68 18" preserveAspectRatio="none" aria-hidden="true">
      <path className={`mon-spark__line${mod}`} d={d} />
    </svg>
  );
}

export default function Lists({ ticker, options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const listsRes = useApi<{ lists: MonList[] }>("/api/mon/lists");
  const savedLists = listsRes.data?.lists ?? [];
  const active = useMemo(
    () => resolveActiveList(savedLists, options["list"], ticker),
    [savedLists, options, ticker],
  );

  const { rows, loading, updatedAt } = useMonData(active.symbols);

  const [mode, setMode] = useState<"none" | "create" | "edit">("none");
  const [nameInput, setNameInput] = useState("");
  const [symbolsInput, setSymbolsInput] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [sharedInput, setSharedInput] = useState(true);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useWindowStatus({
    source: `Watchlist ${active.name} · live quotes + daily history`,
    rows: rows.length,
    updatedAt,
    stale: rows.some((r) => r.stale),
  });

  const openCreate = () => {
    setMode("create");
    setNameInput("");
    setSymbolsInput(active.symbols.join(","));
    setNoteInput("");
    setSharedInput(true);
    setMsg(null);
  };

  const openEdit = () => {
    if (!active.saved) return;
    setMode("edit");
    setNameInput(active.saved.name);
    setSymbolsInput(active.saved.symbols.join(","));
    setNoteInput(active.saved.note ?? "");
    setSharedInput(active.saved.isShared);
    setMsg(null);
  };

  const saveList = async () => {
    setMsg(null);
    const symbols = parseSymbols(symbolsInput);
    if (!nameInput.trim() || symbols.length === 0) {
      setMsg({ kind: "error", text: "Enter a list name and at least one ticker." });
      return;
    }
    try {
      if (mode === "create") {
        const res = await api.post<{ list: MonList }>("/api/mon/lists", {
          name: nameInput.trim(),
          symbols,
          isShared: sharedInput,
          note: noteInput.trim() || null,
        });
        setMsg({ kind: "success", text: `Created watchlist "${res.list.name}".` });
        setMode("none");
        listsRes.reload();
        setOptions({ list: res.list.name });
      } else if (mode === "edit" && active.saved) {
        const res = await api.patch<{ list: MonList }>(`/api/mon/lists/${encodeURIComponent(active.saved.listId)}`, {
          version: active.saved.version,
          name: nameInput.trim(),
          symbols,
          isShared: sharedInput,
          note: noteInput.trim() || null,
        });
        setMsg({ kind: "success", text: `Updated watchlist "${res.list.name}".` });
        setMode("none");
        listsRes.reload();
        setOptions({ list: res.list.name });
      }
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const deleteList = async () => {
    if (!active.saved) return;
    setMsg(null);
    try {
      await api.delete(`/api/mon/lists/${encodeURIComponent(active.saved.listId)}`);
      setMsg({ kind: "success", text: `Deleted watchlist "${active.saved.name}".` });
      setMode("none");
      listsRes.reload();
      setOptions({ list: null });
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const advancers = rows.filter((r) => (r.change1dPct ?? 0) > 0).length;
  const decliners = rows.filter((r) => (r.change1dPct ?? 0) < 0).length;
  const avg1d = (() => {
    const vals = rows.map((r) => r.change1dPct).filter((v): v is number => v !== null && Number.isFinite(v));
    return vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  })();

  const cols: Column<MonRow>[] = [
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (r) => r.symbol,
      render: (r) => (
        <>
          <strong>{r.symbol}</strong>
          {r.stale && <span className="mon-badge">stale</span>}
        </>
      ),
    },
    { key: "name", header: "Name", sortValue: (r) => r.name, render: (r) => r.name },
    {
      key: "price",
      header: "Last",
      numeric: true,
      sortValue: (r) => r.price,
      render: (r) => fmtPrice(r.price),
    },
    {
      key: "c1d",
      header: "1D",
      numeric: true,
      sortValue: (r) => r.change1dPct,
      render: (r) => <span className={pctClass(r.change1dPct)}>{fmtPct(r.change1dPct)}</span>,
    },
    {
      key: "c5d",
      header: "5D",
      numeric: true,
      sortValue: (r) => r.change5dPct,
      render: (r) => <span className={pctClass(r.change5dPct)}>{fmtPct(r.change5dPct)}</span>,
    },
    {
      key: "c1m",
      header: "1M",
      numeric: true,
      sortValue: (r) => r.change1mPct,
      render: (r) => <span className={pctClass(r.change1mPct)}>{fmtPct(r.change1mPct)}</span>,
    },
    {
      key: "cytd",
      header: "YTD",
      numeric: true,
      sortValue: (r) => r.changeYtdPct,
      render: (r) => <span className={pctClass(r.changeYtdPct)}>{fmtPct(r.changeYtdPct)}</span>,
    },
    {
      key: "spark",
      header: "20D",
      render: (r) => <Sparkline values={r.sparkline} change={r.change1mPct ?? r.change5dPct ?? r.change1dPct} />,
    },
    {
      key: "vol",
      header: "Vol",
      numeric: true,
      sortValue: (r) => r.volume,
      render: (r) => fmtVol(r.volume),
    },
    {
      key: "rvol",
      header: "Rel Vol",
      numeric: true,
      sortValue: (r) => r.relVolume,
      render: (r) => fmtRelVol(r.relVolume),
    },
    {
      key: "hi52",
      header: "vs 52W Hi",
      numeric: true,
      sortValue: (r) => r.dist52wHighPct,
      render: (r) => <span className={pctClass(r.dist52wHighPct)}>{fmtPct(r.dist52wHighPct, 1)}</span>,
    },
    {
      key: "lo52",
      header: "vs 52W Lo",
      numeric: true,
      sortValue: (r) => r.dist52wLowPct,
      render: (r) => <span className={pctClass(r.dist52wLowPct)}>{fmtPct(r.dist52wLowPct, 1)}</span>,
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Market Monitor — {active.name}</h2>
          {active.saved?.note && <span className="rs-head__sub">{active.saved.note}</span>}
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("MAP")}>Heatmap</Button>
          <Button onClick={() => setSubpage("MOVER")}>Movers</Button>
          <Button primary onClick={openCreate}>New list</Button>
          {active.saved && (
            <>
              <Button onClick={openEdit}>Edit list</Button>
              <Button onClick={() => void deleteList()}>Delete</Button>
            </>
          )}
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Preset watchlists">
          <span className="rs-group__label">Presets</span>
          {Object.keys(PRESET_LISTS).map((name) => (
            <Button
              key={name}
              className={!active.saved && active.name === name ? "rs-on" : ""}
              onClick={() => setOptions({ list: name })}
            >
              {name}
            </Button>
          ))}
        </div>
        {savedLists.length > 0 && (
          <div className="rs-group" role="group" aria-label="Saved watchlists">
            <span className="rs-group__label">Saved</span>
            {savedLists.map((l) => (
              <Button
                key={l.listId}
                className={active.saved?.listId === l.listId ? "rs-on" : ""}
                onClick={() => setOptions({ list: l.name })}
              >
                {l.name}
                {!l.isShared ? " (priv)" : ""}
              </Button>
            ))}
          </div>
        )}
      </div>

      {mode !== "none" && (
        <div className="rs-card">
          <h3 className="rs-card__title">{mode === "create" ? "Create watchlist" : `Edit watchlist — ${active.saved?.name ?? ""}`}</h3>
          <div className="mon-editor">
            <TextField label="Name" value={nameInput} onChange={setNameInput} placeholder="e.g. Core Holdings" maxLength={100} />
            <TextField
              label="Tickers (comma separated)"
              value={symbolsInput}
              onChange={setSymbolsInput}
              placeholder="AAPL,MSFT,NVDA,AMZN"
            />
            <TextField label="Note" value={noteInput} onChange={setNoteInput} placeholder="Optional note" maxLength={500} />
            <label className="mon-checkbox">
              <input type="checkbox" checked={sharedInput} onChange={(e) => setSharedInput(e.target.checked)} />
              Shared with team
            </label>
            <div className="rs-actions">
              <Button primary onClick={() => void saveList()}>{mode === "create" ? "Create" : "Save changes"}</Button>
              <Button onClick={() => setMode("none")}>Cancel</Button>
            </div>
          </div>
        </div>
      )}

      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Tickers</span>
          <span className="rs-cell__value">{rows.length}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Adv / Dec</span>
          <span className="rs-cell__value">
            <span className="rs-up">{advancers}</span> / <span className="rs-down">{decliners}</span>
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Avg 1D</span>
          <span className={`rs-cell__value ${pctClass(avg1d) ?? ""}`}>{fmtPct(avg1d)}</span>
        </div>
      </div>

      {loading && rows.length === 0 ? (
        <LoadingRows rows={6} />
      ) : rows.length === 0 ? (
        <EmptyState>No tickers in this watchlist yet.</EmptyState>
      ) : (
        <DataTable
          label={`Watchlist ${active.name}`}
          columns={cols}
          rows={rows}
          rowKey={(r) => r.symbol}
          initialSort={{ key: "c1d", dir: "desc" }}
          onRowClick={(r) => setActiveTicker(r.symbol)}
          exportCsv={`mon-${active.name}`}
        />
      )}
    </div>
  );
}
