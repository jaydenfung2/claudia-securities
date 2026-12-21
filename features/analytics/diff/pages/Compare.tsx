import { useState } from "react";
import { useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatTimestamp } from "@shared/format";
import { Button, EmptyState, ErrorState, LoadingRows, Select, useOpenCommand, useWindowStatus } from "@shared/ui";
import { fmtSignedPct } from "../../thesis/thesisMath";
import type { ThesisMemo } from "../../thesis/types";
import { useLivePrices } from "../../thesis/useLivePrice";
import { displayPrice, memoGroups, valuation } from "../../vals/valuation";

const fields: [string, (memo: ThesisMemo) => string][] = [
  ["Target", (m) => displayPrice(m.targetPrice, m.snapshot?.currency)],
  ["Stance", (m) => m.stance.toUpperCase()],
  ["Conviction", (m) => m.conviction + "/5"],
  ["Snapshot", (m) => displayPrice(m.snapshot?.price, m.snapshot?.currency)],
  ["Base case", (m) => m.baseCase],
  ["Bull case", (m) => m.bullCase],
  ["Bear case", (m) => m.bearCase],
  ["Variant perception", (m) => m.variantPerception],
  ["Key risks", (m) => m.keyRisks],
  ["Kill criteria", (m) => m.killCriteria],
];

function Comparison({ memos }: { memos: ThesisMemo[] }) {
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const [onlyChanges, setOnlyChanges] = useState(false);
  const selected = memos.find((m) => m.memoId === right) ?? memos[0]!;
  const others = memos.filter((m) => m.memoId !== selected.memoId);
  const baseline = others.find((m) => m.memoId === left) ?? others[0];
  const quote = useLivePrices([selected.symbol])[selected.symbol];
  const { move } = valuation(selected, quote);
  const values = fields.map(([name, read]) => ({
    name, base: baseline && read(baseline), current: read(selected),
  })).filter((f) => !baseline || !onlyChanges || f.base !== f.current);
  const option = (m: ThesisMemo) => ({
    label: `${formatTimestamp(m.createdAt)} · ${m.createdBy} · v${m.version}`, value: m.memoId,
  });
  return <>
    <div className="rs-controls">
      {baseline && <Select label="Baseline" options={others.map(option)} value={baseline.memoId} onChange={setLeft} />}
      <Select label="Selected memo" options={memos.map(option)} value={selected.memoId} onChange={setRight} />
      {baseline && <label><input type="checkbox" checked={onlyChanges} onChange={(e) => setOnlyChanges(e.target.checked)} /> Changes only</label>}
    </div>
    <div className="rs-strip">
      <div className="rs-cell">
        <span className="rs-cell__label">Selected snapshot</span>
        <span className="rs-cell__value">{selected.snapshot ? formatTimestamp(selected.snapshot.capturedAt) : "—"}</span>
      </div>
      <div className="rs-cell">
        <span className="rs-cell__label">Last price</span>
        <span className="rs-cell__value">{displayPrice(quote?.price, quote?.currency)}</span>
      </div>
      <div className="rs-cell">
        <span className="rs-cell__label">Price move since snapshot</span>
        <span className="rs-cell__value">{fmtSignedPct(move)}</span>
      </div>
    </div>
    {!baseline && <p className="rs-note">Create another memo in THESIS to compare two views.</p>}
    {values.length ? <div style={{ overflowX: "auto" }}>
      <table className="rs-matrix" aria-label="Memo differences" style={{ minWidth: 400, tableLayout: "fixed" }}>
        <thead><tr><th style={{ width: 120 }}>Field</th>{baseline && <th>Baseline</th>}<th>Selected</th></tr></thead>
        <tbody>{values.map(({ name, base, current }) =>
          <tr key={name}>
            <td>{name}</td>
            {baseline && <td style={cell}>{base || "—"}</td>}
            <td style={cell} className={baseline && current !== base ? "rs-hi" : ""}>{current || "—"}</td>
          </tr>)}</tbody>
      </table>
    </div> : <EmptyState>No differences in the compared fields.</EmptyState>}
  </>;
}

const cell = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", textAlign: "left", verticalAlign: "top" } as const;

export default function Compare({ ticker }: FeaturePageProps) {
  const open = useOpenCommand();
  const [choice, setChoice] = useState("");
  const res = useApi<{ memos: ThesisMemo[] }>("/api/thesis/memos");
  const groups = memoGroups(res.data?.memos ?? []);
  const symbols = [...groups.keys()].sort();
  const symbol = ticker || (groups.has(choice) ? choice : symbols[0] || "");
  const memos = groups.get(symbol);
  useWindowStatus({ source: "Thesis memos", rows: memos?.length ?? 0, updatedAt: res.updatedAt, stale: !!res.error });

  return <div className="page">
    <div className="rs-head">
      <h2 className="rs-head__title">Thesis comparison {ticker}</h2>
      <div className="rs-actions">
        {!ticker && symbols.length > 0 && <Select label="Ticker" value={symbol} onChange={setChoice}
          options={symbols.map((s) => ({ value: s, label: s }))} />}
        <Button onClick={() => open("THESIS", { ticker: symbol || null })}>Thesis</Button>
        <Button onClick={res.reload}>Refresh memos</Button>
      </div>
    </div>
    <p className="rs-note">Compare separate saved memos by creation date. Earlier edits to the same memo are unavailable.</p>
    {res.error ? <ErrorState message="Could not load memos." details={res.error.message} onRetry={res.reload} />
      : !res.data ? <LoadingRows rows={4} />
      : !memos ? <EmptyState>No saved thesis memos. Create one in THESIS to track a snapshot.</EmptyState>
      : <Comparison key={symbol} memos={memos} />}
  </div>;
}
