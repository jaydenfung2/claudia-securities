import { useMemo, useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import {
  Button,
  DataTable,
  FormMessage,
  NumberField,
  Select,
  TextField,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
} from "@shared/ui";
import type { OptionLeg, OptsStrategy } from "../types";
import { evaluateStrategy, takePendingCalcSeed } from "../cboe";

const PRESETS: Record<string, (spot: number) => OptionLeg[]> = {
  "Bull Call Spread": (s) => [
    { side: "buy", kind: "call", strike: Math.round(s), qty: 1, premium: Number((s * 0.045).toFixed(2)), iv: 0.32 },
    { side: "sell", kind: "call", strike: Math.round(s * 1.1), qty: 1, premium: Number((s * 0.018).toFixed(2)), iv: 0.3 },
  ],
  "Bear Put Spread": (s) => [
    { side: "buy", kind: "put", strike: Math.round(s * 0.98), qty: 1, premium: Number((s * 0.04).toFixed(2)), iv: 0.35 },
    { side: "sell", kind: "put", strike: Math.round(s * 0.88), qty: 1, premium: Number((s * 0.015).toFixed(2)), iv: 0.38 },
  ],
  "Long Straddle": (s) => [
    { side: "buy", kind: "call", strike: Math.round(s), qty: 1, premium: Number((s * 0.045).toFixed(2)), iv: 0.32 },
    { side: "buy", kind: "put", strike: Math.round(s), qty: 1, premium: Number((s * 0.042).toFixed(2)), iv: 0.33 },
  ],
  "Risk Reversal": (s) => [
    { side: "buy", kind: "call", strike: Math.round(s * 1.08), qty: 1, premium: Number((s * 0.022).toFixed(2)), iv: 0.3 },
    { side: "sell", kind: "put", strike: Math.round(s * 0.92), qty: 1, premium: Number((s * 0.024).toFixed(2)), iv: 0.36 },
  ],
};

const fmtUsd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-GB", { maximumFractionDigits: 0 })}`;

export default function Calc({ ticker }: FeaturePageProps) {
  const sym = (ticker ?? "SPY").toUpperCase();
  const setSubpage = useSetSubpage();

  const [initialSeed] = useState(() => takePendingCalcSeed(sym));
  const [spotStr, setSpotStr] = useState(() => (initialSeed ? String(initialSeed.spot.toFixed(2)) : "100"));
  const [dteStr, setDteStr] = useState(() => (initialSeed ? String(initialSeed.dte) : "45"));
  const [legs, setLegs] = useState<OptionLeg[]>(() => (initialSeed ? [initialSeed.leg] : PRESETS["Bull Call Spread"]!(100)));
  const [name, setName] = useState(() => (initialSeed ? initialSeed.label : `${sym} Bull Call Spread`));
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const saved = useApi<{ strategies: OptsStrategy[] }>(`/api/opts/strategies?ticker=${encodeURIComponent(sym)}`);

  const spot = Math.max(1, Number(spotStr) || 100);
  const dte = Math.max(1, Number(dteStr) || 45);
  const result = useMemo(() => evaluateStrategy(legs, spot, dte), [legs, spot, dte]);

  useWindowStatus({
    source: "Multi-leg options strategy payoff",
    rows: legs.length,
    updatedAt: null,
    stale: false,
  });

  const updateLeg = (i: number, patch: Partial<OptionLeg>) => {
    setLegs((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  };

  const save = async () => {
    setMsg(null);
    if (!name.trim() || legs.length === 0) return;
    try {
      await api.post("/api/opts/strategies", {
        ticker: sym,
        name: name.trim(),
        spot,
        expiry: `${dte}d`,
        legs,
        note: note.trim() || null,
      });
      setNote("");
      setMsg({ kind: "success", text: "Saved strategy to team book." });
      saved.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const savedCols: Column<OptsStrategy>[] = [
    { key: "n", header: "Strategy", render: (s) => <strong>{s.name}</strong> },
    { key: "legs", header: "Legs", render: (s) => s.legs.map((l) => `${l.side.toUpperCase()} ${l.qty}x ${l.strike}${l.kind[0]!.toUpperCase()}`).join(" / ") },
    { key: "spot", header: "Spot", numeric: true, render: (s) => `$${s.spot.toFixed(2)}` },
    { key: "note", header: "Note", render: (s) => s.note ?? <span className="rs-muted">—</span> },
    { key: "by", header: "Saved", render: (s) => `${s.createdBy} · ${formatDay(s.createdAt.slice(0, 10))}` },
    {
      key: "act",
      header: "",
      render: (s) => (
        <div className="rs-actions">
          <Button
            onClick={() => {
              setSpotStr(String(s.spot));
              setLegs(s.legs);
              setName(s.name);
            }}
          >
            Load
          </Button>
          <Button
            onClick={async () => {
              await api.delete(`/api/opts/strategies/${encodeURIComponent(s.strategyId)}`);
              saved.reload();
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
        <h2 className="rs-head__title">Strategy Payoff Calculator — {sym}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Chain</Button>
          <Button onClick={() => setSubpage("SKEW")}>IV &amp; Skew</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Presets">
          <span className="rs-group__label">Presets</span>
          {Object.keys(PRESETS).map((label) => (
            <Button
              key={label}
              onClick={() => {
                setLegs(PRESETS[label]!(spot));
                setName(`${sym} ${label}`);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        <NumberField label="Spot ($)" value={spotStr} onChange={setSpotStr} />
        <NumberField label="DTE" value={dteStr} onChange={setDteStr} />
      </div>

      <div className="rs-card">
        <div className="rs-head">
          <h3 className="rs-card__title">Legs (100 shares / contract)</h3>
          {legs.length < 6 && (
            <Button onClick={() => setLegs((prev) => [...prev, { side: "buy", kind: "call", strike: Math.round(spot), qty: 1, premium: 2, iv: 0.32 }])}>
              + Add Leg
            </Button>
          )}
        </div>
        {legs.map((leg, i) => (
          <div key={i} className="rs-controls">
            <Select
              label="Side"
              value={leg.side}
              onChange={(v) => updateLeg(i, { side: v as "buy" | "sell" })}
              options={[{ value: "buy", label: "BUY" }, { value: "sell", label: "SELL" }]}
            />
            <Select
              label="Type"
              value={leg.kind}
              onChange={(v) => updateLeg(i, { kind: v as "call" | "put" })}
              options={[{ value: "call", label: "CALL" }, { value: "put", label: "PUT" }]}
            />
            <NumberField label="Strike" value={String(leg.strike)} onChange={(v) => updateLeg(i, { strike: Math.max(0.5, Number(v) || 1) })} />
            <NumberField label="Qty" value={String(leg.qty)} onChange={(v) => updateLeg(i, { qty: Math.max(1, Math.round(Number(v) || 1)) })} />
            <NumberField label="Prem ($)" value={String(leg.premium)} onChange={(v) => updateLeg(i, { premium: Math.max(0, Number(v) || 0) })} />
            <NumberField label="IV" value={String(leg.iv)} onChange={(v) => updateLeg(i, { iv: Math.max(0.01, Number(v) || 0.3) })} />
            {legs.length > 1 && <Button onClick={() => setLegs((prev) => prev.filter((_, idx) => idx !== i))}>Remove</Button>}
          </div>
        ))}
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Net Debit / (Credit)</span>
          <span className="rs-cell__value">{fmtUsd(result.netDebit)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Range Min P&amp;L</span>
          <span className="rs-cell__value rs-down">{fmtUsd(result.minPnl)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Range Max P&amp;L</span>
          <span className="rs-cell__value rs-up">{fmtUsd(result.maxPnl)}</span>
        </div>
      </div>

      <XyChart
        series={[
          { label: "Expiry P&L ($)", tone: "primary", points: result.points.map((p) => ({ x: p.spot, y: p.expiryPnl })) },
          { label: "T+0 Model P&L ($)", tone: "secondary", dashed: true, points: result.points.map((p) => ({ x: p.spot, y: p.todayPnl })) },
        ]}
        zeroLine
        refX={{ x: spot, label: `Spot $${spot.toFixed(1)}` }}
        xFormat={(x) => `$${x.toFixed(0)}`}
        yFormat={fmtUsd}
        ariaLabel="Multi-leg option strategy payoff"
      />

      <div className="rs-card">
        <div className="ui-form">
          <TextField label="Strategy name" value={name} onChange={setName} maxLength={160} />
          <TextField label="Note" value={note} onChange={setNote} placeholder="Catalyst, target exit or hedge context" />
          <div className="rs-actions">
            <Button primary onClick={() => void save()}>Save strategy to team book</Button>
          </div>
          {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
        </div>
      </div>

      {(saved.data?.strategies.length ?? 0) > 0 && (
        <div className="rs-card">
          <h3 className="rs-card__title">Saved strategies for {sym}</h3>
          <DataTable label="Saved option strategies" columns={savedCols} rows={saved.data?.strategies ?? []} rowKey={(s) => s.strategyId} />
        </div>
      )}
    </div>
  );
}
