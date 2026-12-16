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
import type { CompGroup } from "../types";
import { fmtBillions, fmtMult, fmtPct, mean, median, PRESET_GROUPS, type CompMetrics } from "../compMath";
import { useCompData } from "../useCompData";

type DisplayRow = CompMetrics & { summary?: boolean };

export default function Table({ ticker, options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const groupsRes = useApi<{ groups: CompGroup[] }>("/api/comp/groups");
  const savedGroups = groupsRes.data?.groups ?? [];

  const activeGroup = options["group"]
    ? savedGroups.find((g) => g.name.toLowerCase() === options["group"]!.toLowerCase() || g.groupId === options["group"])
    : undefined;
  const activePreset = options["preset"] && Object.hasOwn(PRESET_GROUPS, options["preset"]) ? options["preset"] : "AI & Semis";

  const symbols = useMemo(() => {
    if (options["peers"]) {
      const parsed = options["peers"].split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
      const list = ticker ? [ticker.toUpperCase(), ...parsed] : parsed;
      return [...new Set(list)].slice(0, 12);
    }
    if (activeGroup) return activeGroup.symbols;
    const base = [...(PRESET_GROUPS[activePreset] ?? PRESET_GROUPS["AI & Semis"]!)];
    if (ticker && !base.includes(ticker.toUpperCase())) return [ticker.toUpperCase(), ...base].slice(0, 10);
    return base;
  }, [options, activeGroup, activePreset, ticker]);

  const [peerInput, setPeerInput] = useState(symbols.join(","));
  const [saveName, setSaveName] = useState("");
  const [saveMsg, setSaveMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const { rows, loading } = useCompData(symbols);

  useWindowStatus({
    source: "SEC EDGAR financials + live quotes",
    rows: rows.length,
    updatedAt: null,
    stale: false,
  });

  const displayRows: DisplayRow[] = useMemo(() => {
    if (rows.length === 0) return [];
    const agg = (label: string, fn: (vals: readonly (number | null)[]) => number | null): DisplayRow => ({
      symbol: label,
      name: "",
      price: null,
      marketCap: fn(rows.map((r) => r.marketCap)),
      ev: fn(rows.map((r) => r.ev)),
      pe: fn(rows.map((r) => r.pe)),
      evSales: fn(rows.map((r) => r.evSales)),
      evEbit: fn(rows.map((r) => r.evEbit)),
      pb: fn(rows.map((r) => r.pb)),
      fcfYield: fn(rows.map((r) => r.fcfYield)),
      grossMargin: fn(rows.map((r) => r.grossMargin)),
      opMargin: fn(rows.map((r) => r.opMargin)),
      fcfMargin: fn(rows.map((r) => r.fcfMargin)),
      revGrowth: fn(rows.map((r) => r.revGrowth)),
      netDebtToEbit: fn(rows.map((r) => r.netDebtToEbit)),
      summary: true,
    });
    return [...rows, agg("MEDIAN", median), agg("MEAN", mean)];
  }, [rows]);

  const anchor = ticker ? rows.find((r) => r.symbol === ticker.toUpperCase()) : null;
  const medPe = median(rows.map((r) => r.pe));
  const medEvSales = median(rows.map((r) => r.evSales));
  const pePrem = anchor?.pe && medPe ? ((anchor.pe - medPe) / medPe) * 100 : null;
  const evsPrem = anchor?.evSales && medEvSales ? ((anchor.evSales - medEvSales) / medEvSales) * 100 : null;

  const saveGroup = async () => {
    if (!saveName.trim() || symbols.length === 0) return;
    setSaveMsg(null);
    try {
      await api.post("/api/comp/groups", {
        name: saveName.trim(),
        anchorTicker: ticker ?? null,
        symbols,
      });
      setSaveName("");
      setSaveMsg({ kind: "success", text: "Saved shared peer group to D1." });
      groupsRes.reload();
    } catch (e) {
      setSaveMsg({ kind: "error", text: errorText(e) });
    }
  };

  const cols: Column<DisplayRow>[] = [
    {
      key: "sym",
      header: "Ticker",
      render: (r) =>
        r.summary ? (
          <strong>{r.symbol}</strong>
        ) : (
          <button type="button" className="rs-link" onClick={() => setActiveTicker(r.symbol)}>
            <strong>{r.symbol}</strong>
          </button>
        ),
    },
    { key: "px", header: "Price", numeric: true, render: (r) => (r.price !== null ? `$${r.price.toFixed(2)}` : r.summary ? "" : "n/a") },
    { key: "mc", header: "Mkt Cap", numeric: true, render: (r) => fmtBillions(r.marketCap) },
    { key: "ev", header: "EV", numeric: true, render: (r) => fmtBillions(r.ev) },
    { key: "pe", header: "P/E", numeric: true, render: (r) => fmtMult(r.pe) },
    { key: "evs", header: "EV/Sales", numeric: true, render: (r) => fmtMult(r.evSales) },
    { key: "eve", header: "EV/EBIT", numeric: true, render: (r) => fmtMult(r.evEbit) },
    { key: "pb", header: "P/B", numeric: true, render: (r) => fmtMult(r.pb) },
    { key: "fcfy", header: "FCF Yld", numeric: true, render: (r) => fmtPct(r.fcfYield) },
    { key: "gm", header: "Gross %", numeric: true, render: (r) => fmtPct(r.grossMargin) },
    { key: "om", header: "Op %", numeric: true, render: (r) => fmtPct(r.opMargin) },
    { key: "fcfm", header: "FCF %", numeric: true, render: (r) => fmtPct(r.fcfMargin) },
    { key: "revg", header: "Rev YoY", numeric: true, render: (r) => fmtPct(r.revGrowth) },
    { key: "nd", header: "NetDebt/EBIT", numeric: true, render: (r) => fmtMult(r.netDebtToEbit) },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Peer Comps{activeGroup ? ` — ${activeGroup.name}` : ticker ? ` — ${ticker}` : ""}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("CHART")}>Valuation Chart</Button>
          <Button onClick={() => setSubpage("GROUPS")}>Saved Groups ({savedGroups.length})</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Built-in presets">
          <span className="rs-group__label">Presets</span>
          {Object.keys(PRESET_GROUPS).map((name) => (
            <Button
              key={name}
              className={!options["peers"] && !activeGroup && activePreset === name ? "rs-on" : ""}
              onClick={() => {
                setPeerInput(PRESET_GROUPS[name]!.join(","));
                setOptions({ preset: name, peers: null, group: null });
              }}
            >
              {name}
            </Button>
          ))}
        </div>
        {savedGroups.length > 0 && (
          <div className="rs-group" role="group" aria-label="Team groups">
            <span className="rs-group__label">Team</span>
            {savedGroups.map((g) => (
              <Button
                key={g.groupId}
                className={activeGroup?.groupId === g.groupId ? "rs-on" : ""}
                onClick={() => {
                  setPeerInput(g.symbols.join(","));
                  setOptions({ group: g.name, peers: null, preset: null });
                }}
              >
                {g.name}
              </Button>
            ))}
          </div>
        )}
      </div>

      <form
        className="rs-controls"
        onSubmit={(e) => {
          e.preventDefault();
          const cleaned = peerInput.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean).join(",");
          if (cleaned) setOptions({ peers: cleaned, group: null, preset: null });
        }}
      >
        <TextField label="Peer tickers" value={peerInput} onChange={setPeerInput} placeholder="NVDA,AMD,AVGO,QCOM" />
        <Button type="submit" primary>Run Comps</Button>
      </form>

      {anchor && (
        <div className="rs-strip">
          <div className="rs-cell">
            <span className="rs-cell__label">{anchor.symbol} P/E vs Median</span>
            <span className="rs-cell__value">
              {fmtMult(anchor.pe)} vs {fmtMult(medPe)} {pePrem !== null ? `(${pePrem >= 0 ? "+" : ""}${pePrem.toFixed(0)}%)` : ""}
            </span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">{anchor.symbol} EV/Sales vs Median</span>
            <span className="rs-cell__value">
              {fmtMult(anchor.evSales)} vs {fmtMult(medEvSales)} {evsPrem !== null ? `(${evsPrem >= 0 ? "+" : ""}${evsPrem.toFixed(0)}%)` : ""}
            </span>
          </div>
        </div>
      )}

      {loading && rows.length === 0 ? (
        <LoadingRows rows={6} />
      ) : displayRows.length === 0 ? (
        <EmptyState>No comparable tickers loaded.</EmptyState>
      ) : (
        <DataTable label="Peer comparable valuation table" columns={cols} rows={displayRows} rowKey={(r) => r.symbol} />
      )}

      <div className="rs-card">
        <div className="rs-controls">
          <TextField label="Save current peer set as" value={saveName} onChange={setSaveName} placeholder="e.g. EU Luxury or AI Infra" maxLength={100} />
          <Button onClick={() => void saveGroup()}>Save group</Button>
        </div>
        {saveMsg && <FormMessage kind={saveMsg.kind}>{saveMsg.text}</FormMessage>}
      </div>
    </div>
  );
}
