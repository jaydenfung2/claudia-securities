import { useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDate } from "@shared/format";
import { Button, DataTable, EmptyState, ErrorState, LoadingRows, useOpenCommand, useWindowStatus, type Column } from "@shared/ui";
import { fmtSignedPct } from "../../thesis/thesisMath";
import type { ThesisMemo } from "../../thesis/types";
import { useLivePrices } from "../../thesis/useLivePrice";
import { displayPrice, memoGroups, valuation } from "../valuation";

export default function Valuations({ ticker }: FeaturePageProps) {
  const open = useOpenCommand();
  const res = useApi<{ memos: ThesisMemo[] }>("/api/thesis/memos");
  const groups = memoGroups(res.data?.memos ?? []);
  const symbols = [...groups.keys()].filter((s) => !ticker || ticker === s);
  const quotes = useLivePrices(symbols);
  const rows = symbols.map((s) => valuation(groups.get(s)![0]!, quotes[s]));
  useWindowStatus({ source: "Thesis targets and market prices", rows: rows.length, updatedAt: res.updatedAt, stale: !!res.error });

  const columns: Column<ReturnType<typeof valuation>>[] = [
    { key: "symbol", header: "Ticker", sortValue: (r) => r.memo.symbol, render: ({ memo }) =>
      <button className="rs-link" type="button" onClick={() => open("THESIS", { ticker: memo.symbol })}>{memo.symbol}</button> },
    { key: "stance", header: "Stance", sortValue: (r) => r.memo.stance, render: (r) => r.memo.stance.toUpperCase() },
    { key: "conviction", header: "Conviction", numeric: true, sortValue: (r) => r.memo.conviction, render: (r) => r.memo.conviction + "/5" },
    { key: "price", header: "Last price", numeric: true, sortValue: (r) => r.quote?.price ?? null,
      render: (r) => displayPrice(r.quote?.price, r.quote?.currency) },
    { key: "target", header: "Target", numeric: true, sortValue: (r) => r.memo.targetPrice,
      render: (r) => displayPrice(r.memo.targetPrice, r.memo.snapshot?.currency) },
    { key: "gap", header: "To target", numeric: true, sortValue: (r) => r.gap, render: (r) => fmtSignedPct(r.gap) },
    { key: "move", header: "Since snapshot", numeric: true, sortValue: (r) => r.move, render: (r) => fmtSignedPct(r.move) },
    { key: "date", header: "Created", sortValue: (r) => r.memo.createdAt, render: (r) => formatDate(r.memo.createdAt) },
    { key: "author", header: "Author", sortValue: (r) => r.memo.createdBy, render: (r) => r.memo.createdBy },
    { key: "diff", header: "History", render: (r) =>
      <button className="rs-link" type="button" onClick={() => open("DIFF", { ticker: r.memo.symbol })}>Compare</button> },
  ];

  return <div className="page">
    <div className="rs-head">
      <h2 className="rs-head__title">Internal valuations {ticker}</h2>
      <div className="rs-actions">
        <Button onClick={() => open("THESIS", { ticker })}>Thesis</Button>
        <Button onClick={res.reload}>Refresh memos</Button>
      </div>
    </div>
    <p className="rs-note">Most recently created memo per ticker. Percentages show price moves regardless of stance. Missing prices or unverified currencies leave gaps blank.</p>
    {res.error ? <ErrorState message="Could not load valuations." details={res.error.message} onRetry={res.reload} />
      : !res.data ? <LoadingRows rows={5} />
      : !rows.length ? <EmptyState>Create a thesis memo to track an internal target here.</EmptyState>
      : <DataTable label="Internal valuations" columns={columns} rows={rows} rowKey={(r) => r.memo.memoId}
          filterable initialSort={{ key: "gap", dir: "desc" }} />}
  </div>;
}
