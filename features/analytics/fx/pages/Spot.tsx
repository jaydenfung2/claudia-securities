import { useMemo } from "react";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  buildCrossMatrix,
  computePairStats,
  FX_SPOT_UNIVERSE,
  G10_CURRENCIES,
  pairDecimals,
  type FxPairDef,
  type PairStats,
} from "../fxMath";
import { useFxHistories } from "../useFxHistories";
import "../fx.css";

interface SpotRow extends FxPairDef {
  stats: PairStats | null;
  stale: boolean;
}

const SYMBOLS = FX_SPOT_UNIVERSE.map((p) => p.pair);

function fmtPctCell(v: number | null | undefined) {
  if (v === null || v === undefined || !Number.isFinite(v)) return <span className="rs-muted">—</span>;
  const sign = v >= 0 ? "+" : "";
  return <span className={v >= 0 ? "rs-up" : "rs-down"}>{`${sign}${v.toFixed(2)}%`}</span>;
}

export default function Spot() {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const hist = useFxHistories(SYMBOLS);

  const rows: SpotRow[] = useMemo(
    () =>
      FX_SPOT_UNIVERSE.map((def) => {
        const s = hist.series[def.pair];
        return {
          ...def,
          stats: s ? computePairStats(s.bars) : null,
          stale: s?.stale ?? false,
        };
      }),
    [hist.series],
  );

  const spots = useMemo(() => {
    const out: Record<string, number> = {};
    for (const r of rows) {
      if (!r.isIndex && r.stats && r.stats.last > 0) out[r.pair] = r.stats.last;
    }
    return out;
  }, [rows]);

  const matrix = useMemo(() => buildCrossMatrix(G10_CURRENCIES, spots), [spots]);
  const loadedCount = rows.filter((r) => r.stats !== null).length;

  useWindowStatus({
    source: `FX Spot Board (${loadedCount}/${rows.length} pairs)`,
    rows: rows.length,
    updatedAt: hist.oldestFetchedAt,
    stale: hist.anyStale,
  });

  const openPair = (pair: string) => {
    setOptions({ pair });
    setSubpage("HIST");
  };

  const columns: Column<SpotRow>[] = [
    {
      key: "pair",
      header: "Pair",
      sortValue: (r) => r.pair,
      render: (r) => (
        <button type="button" className="rs-link" onClick={() => openPair(r.pair)}>
          <strong>{r.label}</strong>
          {r.stale ? <span className="fx-badge fx-badge--stale">stale</span> : null}
        </button>
      ),
    },
    { key: "region", header: "Group", sortValue: (r) => r.region, render: (r) => <span className="rs-tag">{r.region}</span> },
    {
      key: "spot",
      header: "Spot",
      numeric: true,
      sortValue: (r) => r.stats?.last ?? null,
      render: (r) => (r.stats ? r.stats.last.toFixed(r.decimals) : <span className="rs-muted">—</span>),
    },
    { key: "d1", header: "1D %", numeric: true, sortValue: (r) => r.stats?.ret1d ?? null, render: (r) => fmtPctCell(r.stats?.ret1d) },
    { key: "w1", header: "1W %", numeric: true, sortValue: (r) => r.stats?.ret1w ?? null, render: (r) => fmtPctCell(r.stats?.ret1w) },
    { key: "m1", header: "1M %", numeric: true, sortValue: (r) => r.stats?.ret1m ?? null, render: (r) => fmtPctCell(r.stats?.ret1m) },
    { key: "m3", header: "3M %", numeric: true, sortValue: (r) => r.stats?.ret3m ?? null, render: (r) => fmtPctCell(r.stats?.ret3m) },
    { key: "ytd", header: "YTD %", numeric: true, sortValue: (r) => r.stats?.retYtd ?? null, render: (r) => fmtPctCell(r.stats?.retYtd) },
    { key: "y1", header: "1Y %", numeric: true, sortValue: (r) => r.stats?.ret1y ?? null, render: (r) => fmtPctCell(r.stats?.ret1y) },
    {
      key: "vol20",
      header: "20D Vol",
      numeric: true,
      sortValue: (r) => r.stats?.vol20 ?? null,
      render: (r) => (r.stats?.vol20 != null ? `${r.stats.vol20.toFixed(2)}%` : <span className="rs-muted">—</span>),
    },
    {
      key: "range52",
      header: "52W Range",
      numeric: true,
      render: (r) =>
        r.stats?.low52w != null && r.stats?.high52w != null
          ? `${r.stats.low52w.toFixed(r.decimals)}–${r.stats.high52w.toFixed(r.decimals)}`
          : <span className="rs-muted">—</span>,
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">FX Spot Board</h2>
          <span className="rs-head__sub">G10, EM &amp; DXY spot monitor with triangulated cross matrix</span>
        </div>
        <div className="rs-actions">
          <Button onClick={hist.reload} disabled={hist.loading}>Refresh</Button>
          <Button onClick={() => setSubpage("HIST")}>History</Button>
          <Button onClick={() => setSubpage("RATES")}>Rates &amp; Carry</Button>
          <Button onClick={() => setSubpage("EXP")}>Exposure</Button>
        </div>
      </div>

      {hist.loading && loadedCount === 0 ? (
        <LoadingRows rows={10} />
      ) : loadedCount === 0 ? (
        <EmptyState>No FX spot history available. Check your network connection or market data key in Settings.</EmptyState>
      ) : (
        <>
          <DataTable
            label="G10 and EM FX spot board"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.pair}
            exportCsv="fx-spot-board"
          />

          <div className="fx-chart-box">
            <div className="fx-chart-head">
              <h3 className="fx-chart-title">G10 Cross-Rate Triangulation Matrix (1 Row CCY = X Col CCY)</h3>
              <span className="fx-chart-source">Click any cell to open pair history</span>
            </div>
            <div className="fx-matrix-wrap">
              <table className="rs-matrix" aria-label="G10 cross-rate triangulation matrix">
                <thead>
                  <tr>
                    <th>Base \ Quote</th>
                    {G10_CURRENCIES.map((q) => (
                      <th key={q}>{q}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {G10_CURRENCIES.map((b) => (
                    <tr key={b}>
                      <td>{b}</td>
                      {G10_CURRENCIES.map((q) => {
                        if (b === q) return <td key={q} className="rs-diag">1.0000</td>;
                        const val = matrix[b]?.[q] ?? null;
                        if (val === null) return <td key={q} className="rs-muted">—</td>;
                        const pair = `${b}${q}`;
                        const dec = pairDecimals(pair);
                        return (
                          <td key={q}>
                            <button
                              type="button"
                              className="fx-matrix-btn"
                              title={`Open ${b}/${q} history`}
                              onClick={() => openPair(pair)}
                            >
                              {val.toFixed(dec)}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
