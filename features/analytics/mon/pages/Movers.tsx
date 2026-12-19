import { useMemo } from "react";
import { useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  classifyMovers,
  fmtPct,
  fmtPrice,
  fmtRelVol,
  fmtVol,
  NEAR_52W_THRESHOLD_PCT,
  PRESET_LISTS,
  UNUSUAL_VOL_THRESHOLD,
} from "../monMath";
import type { MonList, MonRow } from "../types";
import { resolveActiveList, useMonData } from "../useMonData";
import "../mon.css";

function MoverTable({
  title,
  emptyText,
  rows,
  columns,
  onSelect,
  exportStem,
}: {
  title: string;
  emptyText: string;
  rows: MonRow[];
  columns: Column<MonRow>[];
  onSelect: (symbol: string) => void;
  exportStem: string;
}) {
  return (
    <div className="rs-card">
      <h3 className="rs-card__title">{title} ({rows.length})</h3>
      {rows.length === 0 ? (
        <EmptyState>{emptyText}</EmptyState>
      ) : (
        <DataTable
          label={title}
          columns={columns}
          rows={rows}
          rowKey={(r) => r.symbol}
          onRowClick={(r) => onSelect(r.symbol)}
          exportCsv={exportStem}
        />
      )}
    </div>
  );
}

export default function Movers({ ticker, options }: FeaturePageProps) {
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
  const board = useMemo(() => classifyMovers(rows), [rows]);

  useWindowStatus({
    source: `Movers ${active.name}`,
    rows: rows.length,
    updatedAt,
    stale: rows.some((r) => r.stale),
  });

  const changeCols: Column<MonRow>[] = [
    { key: "sym", header: "Ticker", sortValue: (r) => r.symbol, render: (r) => <strong>{r.symbol}</strong> },
    { key: "px", header: "Last", numeric: true, sortValue: (r) => r.price, render: (r) => fmtPrice(r.price) },
    {
      key: "c1d",
      header: "1D",
      numeric: true,
      sortValue: (r) => r.change1dPct,
      render: (r) => (
        <span className={(r.change1dPct ?? 0) > 0 ? "rs-up" : (r.change1dPct ?? 0) < 0 ? "rs-down" : "rs-muted"}>
          {fmtPct(r.change1dPct)}
        </span>
      ),
    },
    { key: "rvol", header: "Rel Vol", numeric: true, sortValue: (r) => r.relVolume, render: (r) => fmtRelVol(r.relVolume) },
  ];

  const volCols: Column<MonRow>[] = [
    { key: "sym", header: "Ticker", sortValue: (r) => r.symbol, render: (r) => <strong>{r.symbol}</strong> },
    { key: "vol", header: "Volume", numeric: true, sortValue: (r) => r.volume, render: (r) => fmtVol(r.volume) },
    { key: "avg", header: "Avg Vol", numeric: true, sortValue: (r) => r.avgVolume, render: (r) => fmtVol(r.avgVolume) },
    { key: "rvol", header: "Rel Vol", numeric: true, sortValue: (r) => r.relVolume, render: (r) => fmtRelVol(r.relVolume) },
  ];

  const highCols: Column<MonRow>[] = [
    { key: "sym", header: "Ticker", sortValue: (r) => r.symbol, render: (r) => <strong>{r.symbol}</strong> },
    { key: "px", header: "Last", numeric: true, sortValue: (r) => r.price, render: (r) => fmtPrice(r.price) },
    { key: "hi", header: "52W High", numeric: true, sortValue: (r) => r.week52High, render: (r) => fmtPrice(r.week52High) },
    {
      key: "dist",
      header: "Distance",
      numeric: true,
      sortValue: (r) => r.dist52wHighPct,
      render: (r) => <span className="rs-up">{fmtPct(r.dist52wHighPct, 1)}</span>,
    },
  ];

  const lowCols: Column<MonRow>[] = [
    { key: "sym", header: "Ticker", sortValue: (r) => r.symbol, render: (r) => <strong>{r.symbol}</strong> },
    { key: "px", header: "Last", numeric: true, sortValue: (r) => r.price, render: (r) => fmtPrice(r.price) },
    { key: "lo", header: "52W Low", numeric: true, sortValue: (r) => r.week52Low, render: (r) => fmtPrice(r.week52Low) },
    {
      key: "dist",
      header: "Distance",
      numeric: true,
      sortValue: (r) => r.dist52wLowPct,
      render: (r) => <span className="rs-down">{fmtPct(r.dist52wLowPct, 1)}</span>,
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Movers Board — {active.name}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Lists</Button>
          <Button onClick={() => setSubpage("MAP")}>Heatmap</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Watchlists">
          <span className="rs-group__label">List</span>
          {Object.keys(PRESET_LISTS).map((name) => (
            <Button
              key={name}
              className={!active.saved && active.name === name ? "rs-on" : ""}
              onClick={() => setOptions({ list: name })}
            >
              {name}
            </Button>
          ))}
          {savedLists.map((l) => (
            <Button
              key={l.listId}
              className={active.saved?.listId === l.listId ? "rs-on" : ""}
              onClick={() => setOptions({ list: l.name })}
            >
              {l.name}
            </Button>
          ))}
        </div>
      </div>

      {loading && rows.length === 0 ? (
        <LoadingRows rows={6} />
      ) : (
        <div className="mon-movers-grid">
          <MoverTable
            title="Top Gainers"
            emptyText="No positive 1D movers."
            rows={board.gainers}
            columns={changeCols}
            onSelect={setActiveTicker}
            exportStem={`mon-gainers-${active.name}`}
          />
          <MoverTable
            title="Top Losers"
            emptyText="No negative 1D movers."
            rows={board.losers}
            columns={changeCols}
            onSelect={setActiveTicker}
            exportStem={`mon-losers-${active.name}`}
          />
          <MoverTable
            title={`Unusual Volume (>= ${UNUSUAL_VOL_THRESHOLD}x)`}
            emptyText="No tickers above unusual volume threshold."
            rows={board.unusualVol}
            columns={volCols}
            onSelect={setActiveTicker}
            exportStem={`mon-volume-${active.name}`}
          />
          <MoverTable
            title={`Near 52W High (within ${NEAR_52W_THRESHOLD_PCT}%)`}
            emptyText="No tickers near 52-week highs."
            rows={board.near52wHigh}
            columns={highCols}
            onSelect={setActiveTicker}
            exportStem={`mon-52w-high-${active.name}`}
          />
          <MoverTable
            title={`Near 52W Low (within ${NEAR_52W_THRESHOLD_PCT}%)`}
            emptyText="No tickers near 52-week lows."
            rows={board.near52wLow}
            columns={lowCols}
            onSelect={setActiveTicker}
            exportStem={`mon-52w-low-${active.name}`}
          />
        </div>
      )}
    </div>
  );
}
