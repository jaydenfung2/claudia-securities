import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  TextField,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { useWindowsStore } from "@shell/windows/windowsStore";
import {
  filterEquities,
  fmtBillions,
  fmtMult,
  fmtPct,
  fmtRsi,
  PRESET_UNIVERSES,
  SCREEN_FIELDS,
  SCREEN_OP_LABELS,
} from "../eqsEngine";
import type { EquityFactorRow, SavedScreen, ScreenField, ScreenOp, ScreenRule } from "../types";
import { parseSymbols, resolveUniverseSelection, useEqsData } from "../useEqsData";

let ruleSeq = 0;
const nextRuleId = () => `r_${++ruleSeq}`;

function makeDefaultRule(): ScreenRule {
  return { id: nextRuleId(), field: "pe", op: "lt", value: 30, valueTo: null };
}

function pctColorClass(v: number | null): string | undefined {
  if (v === null || !Number.isFinite(v)) return undefined;
  return v > 0 ? "rs-up" : v < 0 ? "rs-down" : undefined;
}

export default function Screen({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();
  const openWindow = useWindowsStore((s) => s.openWindow);

  const screensRes = useApi<{ screens: SavedScreen[] }>("/api/eqs/screens");
  const savedScreens = screensRes.data?.screens ?? [];

  const activeScreen = useMemo(() => {
    const key = options["screen"];
    if (!key) return undefined;
    return savedScreens.find(
      (s) => s.screenId === key || s.name.toLowerCase() === key.toLowerCase(),
    );
  }, [options, savedScreens]);

  const selection = useMemo(
    () => resolveUniverseSelection(options["universe"]),
    [options],
  );
  const [customInput, setCustomInput] = useState(selection.customSymbols);
  const [rules, setRules] = useState<ScreenRule[]>([]);
  const [saveName, setSaveName] = useState("");
  const [saveNote, setSaveNote] = useState("");
  const [saveMsg, setSaveMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const appliedScreenRef = useRef<string | null>(null);

  useEffect(() => {
    if (activeScreen && appliedScreenRef.current !== activeScreen.screenId) {
      appliedScreenRef.current = activeScreen.screenId;
      setRules(activeScreen.rules.map((r) => ({ ...r, id: r.id ?? nextRuleId() })));
      setSaveName(activeScreen.name);
      setSaveNote(activeScreen.note ?? "");
    }
  }, [activeScreen]);

  const { rows, fundCount, loading, error } = useEqsData(selection);
  const filtered = useMemo(() => filterEquities(rows, rules), [rows, rules]);

  useWindowStatus({
    source: "SEC EDGAR + market history + live quotes",
    rows: filtered.length,
    updatedAt: null,
    stale: false,
  });

  const openSecDes = (symbol: string) => {
    setActiveTicker(symbol);
    openWindow({
      content: { kind: "open", command: "SEC", subpage: "DES", options: {} },
      ticker: symbol,
      takesTicker: true,
      mode: "split",
    });
  };

  const addRule = () => setRules((prev) => [...prev, makeDefaultRule()]);

  const updateRule = (idx: number, patch: Partial<ScreenRule>) => {
    setRules((prev) =>
      prev.map((r, i) => {
        if (i !== idx) return r;
        const next: ScreenRule = { ...r, ...patch };
        if (next.op === "between" && (next.valueTo === undefined || next.valueTo === null)) {
          next.valueTo = next.value + 10;
        }
        return next;
      }),
    );
  };

  const removeRule = (idx: number) => {
    setRules((prev) => prev.filter((_, i) => i !== idx));
  };

  const saveScreen = async () => {
    const trimmed = saveName.trim();
    if (!trimmed) {
      setSaveMsg({ kind: "error", text: "Enter a screen name." });
      return;
    }
    setSaveMsg(null);
    const payloadRules = rules.map((r) => ({
      field: r.field,
      op: r.op,
      value: Number.isFinite(r.value) ? r.value : 0,
      ...(r.op === "between" ? { valueTo: Number.isFinite(r.valueTo ?? NaN) ? r.valueTo : 0 } : {}),
    }));
    try {
      const res = await api.post<{ screen: SavedScreen }>("/api/eqs/screens", {
        name: trimmed,
        rules: payloadRules,
        weights: activeScreen?.weights ?? null,
        note: saveNote.trim() || null,
      });
      appliedScreenRef.current = res.screen.screenId;
      setSaveMsg({ kind: "success", text: `Saved screen "${res.screen.name}".` });
      screensRes.reload();
    } catch (e) {
      setSaveMsg({ kind: "error", text: errorText(e) });
    }
  };

  const columns: Column<EquityFactorRow>[] = [
    {
      key: "sym",
      header: "Ticker",
      sortValue: (r) => r.symbol,
      render: (r) => (
        <button
          type="button"
          className="rs-link"
          onClick={(e) => {
            e.stopPropagation();
            openSecDes(r.symbol);
          }}
        >
          <strong>{r.symbol}</strong>
        </button>
      ),
    },
    { key: "name", header: "Name", sortValue: (r) => r.name, render: (r) => r.name },
    {
      key: "px",
      header: "Price",
      numeric: true,
      sortValue: (r) => r.price,
      render: (r) => (r.price !== null ? r.price.toFixed(2) : "n/a"),
    },
    {
      key: "mc",
      header: "Mkt Cap",
      numeric: true,
      sortValue: (r) => r.marketCap,
      render: (r) => fmtBillions(r.marketCap),
    },
    {
      key: "pe",
      header: "P/E",
      numeric: true,
      sortValue: (r) => r.pe,
      render: (r) => fmtMult(r.pe),
    },
    {
      key: "evs",
      header: "EV/Sales",
      numeric: true,
      sortValue: (r) => r.evSales,
      render: (r) => fmtMult(r.evSales),
    },
    {
      key: "pb",
      header: "P/B",
      numeric: true,
      sortValue: (r) => r.pb,
      render: (r) => fmtMult(r.pb),
    },
    {
      key: "fcfy",
      header: "FCF Yld",
      numeric: true,
      sortValue: (r) => r.fcfYield,
      render: (r) => <span className={pctColorClass(r.fcfYield)}>{fmtPct(r.fcfYield)}</span>,
    },
    {
      key: "gm",
      header: "Gross %",
      numeric: true,
      sortValue: (r) => r.grossMargin,
      render: (r) => fmtPct(r.grossMargin),
    },
    {
      key: "om",
      header: "Op %",
      numeric: true,
      sortValue: (r) => r.opMargin,
      render: (r) => fmtPct(r.opMargin),
    },
    {
      key: "roe",
      header: "ROE",
      numeric: true,
      sortValue: (r) => r.roe,
      render: (r) => fmtPct(r.roe),
    },
    {
      key: "revg",
      header: "Rev YoY",
      numeric: true,
      sortValue: (r) => r.revGrowth,
      render: (r) => <span className={pctColorClass(r.revGrowth)}>{fmtPct(r.revGrowth)}</span>,
    },
    {
      key: "r3m",
      header: "3M Ret",
      numeric: true,
      sortValue: (r) => r.return3m,
      render: (r) => <span className={pctColorClass(r.return3m)}>{fmtPct(r.return3m)}</span>,
    },
    {
      key: "r1y",
      header: "1Y Ret",
      numeric: true,
      sortValue: (r) => r.return1y,
      render: (r) => <span className={pctColorClass(r.return1y)}>{fmtPct(r.return1y)}</span>,
    },
    {
      key: "hi",
      header: "vs 52W Hi",
      numeric: true,
      sortValue: (r) => r.pctFrom52wHigh,
      render: (r) => <span className={pctColorClass(r.pctFrom52wHigh)}>{fmtPct(r.pctFrom52wHigh)}</span>,
    },
    {
      key: "rsi",
      header: "RSI14",
      numeric: true,
      sortValue: (r) => r.rsi14,
      render: (r) => fmtRsi(r.rsi14),
    },
    {
      key: "vol",
      header: "Vol",
      numeric: true,
      sortValue: (r) => r.volatility,
      render: (r) => fmtPct(r.volatility),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">
            Equity Screener{activeScreen ? ` — ${activeScreen.name}` : ""}
          </h2>
          <span className="rs-head__sub">
            {filtered.length} of {rows.length} equities pass {rules.length}{" "}
            {rules.length === 1 ? "rule" : "rules"} · Click any row to open SEC DES
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("FACTOR")}>Factor Rank</Button>
          <Button onClick={() => setSubpage("SAVED")}>Saved ({savedScreens.length})</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Universe presets">
          <span className="rs-group__label">Universe</span>
          <Button
            className={selection.mode === "fund" ? "rs-on" : ""}
            onClick={() => setOptions({ universe: "fund" })}
          >
            Fund Book ({fundCount})
          </Button>
          {Object.keys(PRESET_UNIVERSES).map((preset) => (
            <Button
              key={preset}
              className={selection.mode === preset ? "rs-on" : ""}
              onClick={() => setOptions({ universe: preset })}
            >
              {preset}
            </Button>
          ))}
        </div>
      </div>

      <form
        className="rs-controls"
        onSubmit={(e) => {
          e.preventDefault();
          const cleaned = parseSymbols(customInput).join(",");
          if (cleaned) setOptions({ universe: cleaned });
        }}
      >
        <TextField
          label="Custom tickers"
          value={customInput}
          onChange={setCustomInput}
          placeholder="AAPL,MSFT,NVDA,AVGO"
        />
        <Button type="submit">Load Universe</Button>
      </form>

      <div className="rs-card">
        <div className="rs-head">
          <h3 className="rs-card__title">Filter Rules (AND)</h3>
          <div className="rs-actions">
            <Button primary onClick={addRule}>Add Rule</Button>
            {rules.length > 0 && <Button onClick={() => setRules([])}>Clear Rules</Button>}
          </div>
        </div>

        {rules.length === 0 ? (
          <p className="rs-note">
            No filter rules active. Showing entire universe. Click Add Rule to filter on valuation, quality, growth, momentum, or volatility.
          </p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {rules.map((rule, idx) => {
              const meta = SCREEN_FIELDS.find((m) => m.field === rule.field);
              return (
                <div key={rule.id ?? `${rule.field}_${idx}`} className="rs-controls" style={{ margin: 0, alignItems: "center" }}>
                  <select
                    className="ui-input"
                    style={{ width: 170 }}
                    aria-label={`Rule ${idx + 1} field`}
                    value={rule.field}
                    onChange={(e) => updateRule(idx, { field: e.target.value as ScreenField })}
                  >
                    {SCREEN_FIELDS.map((m) => (
                      <option key={m.field} value={m.field}>
                        {m.group}: {m.label}
                      </option>
                    ))}
                  </select>

                  <select
                    className="ui-input"
                    style={{ width: 96 }}
                    aria-label={`Rule ${idx + 1} operator`}
                    value={rule.op}
                    onChange={(e) => updateRule(idx, { op: e.target.value as ScreenOp })}
                  >
                    {(Object.keys(SCREEN_OP_LABELS) as ScreenOp[]).map((op) => (
                      <option key={op} value={op}>
                        {SCREEN_OP_LABELS[op]}
                      </option>
                    ))}
                  </select>

                  <input
                    type="number"
                    step="any"
                    className="ui-input ui-input--num"
                    style={{ width: 110 }}
                    aria-label={`Rule ${idx + 1} value`}
                    value={Number.isFinite(rule.value) ? String(rule.value) : ""}
                    onChange={(e) => {
                      const n = e.target.value === "" ? NaN : Number(e.target.value);
                      updateRule(idx, { value: n });
                    }}
                  />

                  {rule.op === "between" && (
                    <>
                      <span className="rs-muted">to</span>
                      <input
                        type="number"
                        step="any"
                        className="ui-input ui-input--num"
                        style={{ width: 110 }}
                        aria-label={`Rule ${idx + 1} upper value`}
                        value={rule.valueTo !== null && rule.valueTo !== undefined && Number.isFinite(rule.valueTo) ? String(rule.valueTo) : ""}
                        onChange={(e) => {
                          const n = e.target.value === "" ? null : Number(e.target.value);
                          updateRule(idx, { valueTo: n });
                        }}
                      />
                    </>
                  )}

                  <Button onClick={() => removeRule(idx)}>Remove</Button>
                  {meta?.hint && <span className="rs-muted" style={{ fontSize: 11 }}>{meta.hint}</span>}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {error ? (
        <ErrorState message="Could not load equity universe." details={error} />
      ) : loading && rows.length === 0 ? (
        <LoadingRows rows={8} />
      ) : rows.length === 0 ? (
        <EmptyState>
          {selection.mode === "fund"
            ? "No active equity or ETF securities found in the fund book. Choose a preset or enter custom tickers."
            : "No equities loaded for this universe."}
        </EmptyState>
      ) : filtered.length === 0 ? (
        <EmptyState>No equities match the current filter rules. Relax or remove a rule to see results.</EmptyState>
      ) : (
        <DataTable
          label="Equity screener results"
          columns={columns}
          rows={filtered}
          rowKey={(r) => r.symbol}
          initialSort={{ key: "mc", dir: "desc" }}
          onRowClick={(r) => openSecDes(r.symbol)}
          exportCsv="eqs-screen"
        />
      )}

      <div className="rs-card">
        <div className="rs-controls">
          <TextField
            label="Save screen as"
            value={saveName}
            onChange={setSaveName}
            placeholder="e.g. Quality GARP"
            maxLength={100}
          />
          <TextField
            label="Note"
            value={saveNote}
            onChange={setSaveNote}
            placeholder="Optional description"
            maxLength={500}
          />
          <Button onClick={() => void saveScreen()}>Save Screen</Button>
        </div>
        {saveMsg && <FormMessage kind={saveMsg.kind}>{saveMsg.text}</FormMessage>}
      </div>
    </div>
  );
}
