import { useMemo, useState } from "react";
import { useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  Select,
  TextField,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  filterMemos,
  fmtPx,
  fmtSignedPct,
  returnSinceSnapshotPct,
  upsideToTargetPct,
} from "../thesisMath";
import { CONVICTIONS, STANCES, type Stance, type ThesisMemo } from "../types";
import { useLivePrices } from "../useLivePrice";

function stanceTagClass(stance: Stance): string {
  if (stance === "long") return "rs-tag rs-tag--up";
  if (stance === "short") return "rs-tag rs-tag--down";
  if (stance === "watch") return "rs-tag rs-tag--accent";
  return "rs-tag";
}

function pctClass(val: number | null): string {
  if (val === null || !Number.isFinite(val) || val === 0) return "";
  return val > 0 ? "rs-up" : "rs-down";
}

export default function IcLog({ options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const setOptions = useSetOptions();
  const setActiveTicker = useSetActiveTicker();

  const stanceFilter = (options["stance"] ?? "all").toLowerCase();
  const [minConviction, setMinConviction] = useState<number>(1);
  const [symbolFilter, setSymbolFilter] = useState("");

  const res = useApi<{ memos: ThesisMemo[] }>("/api/thesis/memos");
  const allMemos = useMemo(() => res.data?.memos ?? [], [res.data?.memos]);
  const symbols = useMemo(() => allMemos.map((m) => m.symbol), [allMemos]);
  const quotes = useLivePrices(symbols);

  const filtered = useMemo(
    () =>
      filterMemos(allMemos, {
        stance: stanceFilter === "all" ? null : stanceFilter,
        symbol: symbolFilter || null,
        minConviction,
      }),
    [allMemos, stanceFilter, symbolFilter, minConviction],
  );

  const counts = useMemo(() => {
    const out = { long: 0, short: 0, watch: 0, pass: 0 };
    let sumConv = 0;
    for (const m of filtered) {
      out[m.stance] += 1;
      sumConv += m.conviction;
    }
    return { ...out, avgConv: filtered.length > 0 ? sumConv / filtered.length : null };
  }, [filtered]);

  useWindowStatus({
    source: "D1 thesis memos (IC Log)",
    rows: filtered.length,
    updatedAt: null,
    stale: false,
  });

  const cols: Column<ThesisMemo>[] = [
    {
      key: "sym",
      header: "Ticker",
      sortValue: (m) => m.symbol,
      csvValue: (m) => m.symbol,
      render: (m) => (
        <button
          type="button"
          className="rs-link"
          onClick={() => {
            setActiveTicker(m.symbol);
            setSubpage("");
          }}
        >
          <strong>{m.symbol}</strong>
        </button>
      ),
    },
    {
      key: "stance",
      header: "Stance",
      sortValue: (m) => m.stance,
      csvValue: (m) => m.stance,
      render: (m) => <span className={stanceTagClass(m.stance)}>{m.stance.toUpperCase()}</span>,
    },
    {
      key: "conv",
      header: "Conv",
      numeric: true,
      sortValue: (m) => m.conviction,
      csvValue: (m) => m.conviction,
      render: (m) => `${m.conviction}/5`,
    },
    {
      key: "snap",
      header: "Snapshot Px",
      numeric: true,
      sortValue: (m) => m.snapshot?.price ?? null,
      csvValue: (m) => m.snapshot?.price ?? "",
      render: (m) => fmtPx(m.snapshot?.price ?? null, m.snapshot?.currency),
    },
    {
      key: "live",
      header: "Live Px",
      numeric: true,
      sortValue: (m) => quotes[m.symbol]?.price ?? null,
      csvValue: (m) => quotes[m.symbol]?.price ?? "",
      render: (m) => fmtPx(quotes[m.symbol]?.price ?? null, quotes[m.symbol]?.currency ?? m.snapshot?.currency),
    },
    {
      key: "ret",
      header: "Return %",
      numeric: true,
      sortValue: (m) => returnSinceSnapshotPct(m.snapshot?.price ?? null, quotes[m.symbol]?.price ?? null, m.stance),
      csvValue: (m) => {
        const v = returnSinceSnapshotPct(m.snapshot?.price ?? null, quotes[m.symbol]?.price ?? null, m.stance);
        return v !== null ? Number(v.toFixed(2)) : "";
      },
      render: (m) => {
        const v = returnSinceSnapshotPct(m.snapshot?.price ?? null, quotes[m.symbol]?.price ?? null, m.stance);
        return <span className={pctClass(v)}>{fmtSignedPct(v)}</span>;
      },
    },
    {
      key: "tgt",
      header: "Target Px",
      numeric: true,
      sortValue: (m) => m.targetPrice,
      csvValue: (m) => m.targetPrice ?? "",
      render: (m) => fmtPx(m.targetPrice, quotes[m.symbol]?.currency ?? m.snapshot?.currency),
    },
    {
      key: "up",
      header: "Upside %",
      numeric: true,
      sortValue: (m) => upsideToTargetPct(quotes[m.symbol]?.price ?? null, m.targetPrice),
      csvValue: (m) => {
        const v = upsideToTargetPct(quotes[m.symbol]?.price ?? null, m.targetPrice);
        return v !== null ? Number(v.toFixed(2)) : "";
      },
      render: (m) => {
        const v = upsideToTargetPct(quotes[m.symbol]?.price ?? null, m.targetPrice);
        return <span className={pctClass(v)}>{fmtSignedPct(v)}</span>;
      },
    },
    {
      key: "vp",
      header: "Variant Perception",
      csvValue: (m) => m.variantPerception,
      render: (m) => m.variantPerception || <span className="rs-muted">—</span>,
    },
    {
      key: "by",
      header: "Author",
      sortValue: (m) => m.createdBy,
      csvValue: (m) => m.createdBy,
      render: (m) => m.createdBy,
    },
    {
      key: "at",
      header: "Date",
      sortValue: (m) => m.createdAt,
      csvValue: (m) => m.createdAt.slice(0, 10),
      render: (m) => formatDay(m.createdAt.slice(0, 10)),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">IC Log</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Thesis Memo</Button>
          <Button onClick={() => setSubpage("CAT")}>Catalysts</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Showing</span>
          <span className="rs-cell__value">{filtered.length}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Long</span>
          <span className="rs-cell__value rs-up">{counts.long}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Short</span>
          <span className="rs-cell__value rs-down">{counts.short}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Watch</span>
          <span className="rs-cell__value">{counts.watch}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Pass</span>
          <span className="rs-cell__value">{counts.pass}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Avg Conviction</span>
          <span className="rs-cell__value">{counts.avgConv !== null ? counts.avgConv.toFixed(1) : "—"}</span>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Filter by stance">
          <span className="rs-group__label">Stance</span>
          {["all", ...STANCES].map((s) => (
            <Button
              key={s}
              className={stanceFilter === s ? "rs-on" : ""}
              onClick={() => setOptions({ stance: s === "all" ? null : s })}
            >
              {s.toUpperCase()}
            </Button>
          ))}
        </div>
        <Select
          label="Min conviction"
          value={String(minConviction)}
          onChange={(v) => setMinConviction(Number(v))}
          options={CONVICTIONS.map((c) => ({ value: String(c), label: `${c}+ / 5` }))}
        />
        <TextField label="Symbol" value={symbolFilter} onChange={setSymbolFilter} placeholder="Exact ticker" maxLength={20} />
      </div>

      {res.loading && !res.data ? (
        <LoadingRows rows={6} />
      ) : res.error && !res.data ? (
        <ErrorState message="Could not load IC log." details={res.error.message} onRetry={res.reload} />
      ) : filtered.length === 0 ? (
        <EmptyState>No memos match the selected IC filters.</EmptyState>
      ) : (
        <DataTable
          label="IC log"
          columns={cols}
          rows={filtered}
          rowKey={(m) => m.memoId}
          exportCsv="thesis-ic-log"
          initialSort={{ key: "conv", dir: "desc" }}
          onRowClick={(m) => {
            setActiveTicker(m.symbol);
            setSubpage("");
          }}
        />
      )}
    </div>
  );
}
