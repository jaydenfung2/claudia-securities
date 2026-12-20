import { useEffect, useMemo, useState } from "react";
import { formatDay } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  XyChart,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { computeRatioSeries, computeRatioStats, type DateValuePoint } from "../bondMath";
import {
  CREDIT_ETFS,
  computeHorizonStats,
  fetchCreditYahoo,
  fetchFredOas,
  type CreditEtfDef,
  type FredOasItem,
  type HorizonStats,
  type YahooChartParsed,
} from "../creditData";
import "../credit.css";

interface EtfRow extends CreditEtfDef {
  stats: HorizonStats | null;
}

function fmtPctCell(v: number | null | undefined) {
  if (v === null || v === undefined || !Number.isFinite(v)) return <span className="rs-muted">—</span>;
  return <span className={v >= 0 ? "rs-up" : "rs-down"}>{`${v >= 0 ? "+" : ""}${v.toFixed(2)}%`}</span>;
}

const SPREAD_RANGES = [
  { key: "3M", days: 63 },
  { key: "6M", days: 126 },
  { key: "1Y", days: 252 },
  { key: "2Y", days: 504 },
] as const;
type SpreadRangeKey = (typeof SPREAD_RANGES)[number]["key"];

function RatioPanel({
  title,
  points,
  tone,
  rangeDays,
  rangeLabel,
}: {
  title: string;
  points: DateValuePoint[];
  tone: "primary" | "secondary";
  rangeDays: number;
  rangeLabel: string;
}) {
  const tail = useMemo(() => points.slice(-rangeDays), [points, rangeDays]);
  const stats = useMemo(() => computeRatioStats(tail), [tail]);
  const chartPoints = useMemo(() => tail.map((p, i) => ({ x: i, y: p.value, label: formatDay(p.date) })), [tail]);
  const xTicks = useMemo(() => {
    if (tail.length < 2) return [];
    const step = Math.max(1, Math.floor((tail.length - 1) / 4));
    const ticks: { x: number; label: string }[] = [];
    for (let i = 0; i < tail.length; i += step) {
      ticks.push({ x: i, label: tail[i]!.date.slice(2, 7) });
    }
    return ticks;
  }, [tail]);

  return (
    <div className="rs-card">
      <h3 className="rs-card__title">{title}</h3>
      <div className="cr-chart-meta">
        <span>
          Last: <strong>{stats.last !== null ? stats.last.toFixed(4) : "—"}</strong>
        </span>
        <span>
          1M Δ:{" "}
          {stats.change1mPct !== null ? (
            <strong className={stats.change1mPct >= 0 ? "rs-up" : "rs-down"}>
              {`${stats.change1mPct >= 0 ? "+" : ""}${stats.change1mPct.toFixed(2)}%`}
            </strong>
          ) : (
            "—"
          )}
        </span>
        <span>
          {rangeLabel} Mean: <strong>{stats.mean !== null ? stats.mean.toFixed(4) : "—"}</strong>
        </span>
        <span>
          Z-Score: <strong>{stats.zScore !== null ? `${stats.zScore >= 0 ? "+" : ""}${stats.zScore.toFixed(2)}` : "—"}</strong>
        </span>
        <span>
          Pctl: <strong>{stats.percentile !== null ? `${stats.percentile.toFixed(0)}th` : "—"}</strong>
        </span>
      </div>
      {chartPoints.length < 2 ? (
        <EmptyState>Waiting for overlapping ETF bars.</EmptyState>
      ) : (
        <XyChart
          series={[{ label: title, points: chartPoints, tone }]}
          xTicks={xTicks}
          yFormat={(v) => v.toFixed(3)}
          xFormat={(i) => chartPoints[Math.round(i)]?.label ?? ""}
          height={210}
          ariaLabel={`${title} ratio chart`}
        />
      )}
    </div>
  );
}

export default function Spreads() {
  const setSubpage = useSetSubpage();
  const [data, setData] = useState<Record<string, YahooChartParsed | null>>({});
  const [oas, setOas] = useState<FredOasItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [rangeKey, setRangeKey] = useState<SpreadRangeKey>("1Y");
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const rangeDays = SPREAD_RANGES.find((r) => r.key === rangeKey)?.days ?? 252;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([
      Promise.allSettled(
        CREDIT_ETFS.map(async (e) => ({ symbol: e.symbol, parsed: await fetchCreditYahoo(e.symbol, "2y") })),
      ),
      fetchFredOas(),
    ]).then(([etfRes, oasItems]) => {
      if (!alive) return;
      const map: Record<string, YahooChartParsed | null> = {};
      for (const r of etfRes) {
        if (r.status === "fulfilled") map[r.value.symbol] = r.value.parsed;
      }
      setData(map);
      setOas(oasItems);
      setUpdatedAt(new Date().toISOString());
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  const rows: EtfRow[] = useMemo(
    () =>
      CREDIT_ETFS.map((def) => {
        const parsed = data[def.symbol];
        return { ...def, stats: parsed ? computeHorizonStats(parsed.bars) : null };
      }),
    [data],
  );

  const hygLqd = useMemo(
    () => computeRatioSeries(data["HYG"]?.bars ?? [], data["LQD"]?.bars ?? []),
    [data],
  );
  const hygIef = useMemo(
    () => computeRatioSeries(data["HYG"]?.bars ?? [], data["IEF"]?.bars ?? []),
    [data],
  );

  const loadedCount = rows.filter((r) => r.stats !== null).length;

  useWindowStatus({
    source: `Credit & Rates ETFs (${loadedCount}/${rows.length})`,
    rows: rows.length,
    updatedAt,
  });

  const columns: Column<EtfRow>[] = [
    { key: "sym", header: "Ticker", sortValue: (r) => r.symbol, render: (r) => <strong>{r.symbol}</strong> },
    { key: "name", header: "Name", sortValue: (r) => r.name, render: (r) => r.name },
    { key: "bucket", header: "Bucket", sortValue: (r) => r.bucket, render: (r) => <span className="rs-tag">{r.bucket}</span> },
    {
      key: "last",
      header: "Last",
      numeric: true,
      sortValue: (r) => r.stats?.last ?? null,
      render: (r) => (r.stats ? r.stats.last.toFixed(2) : <span className="rs-muted">—</span>),
    },
    { key: "d1", header: "1D %", numeric: true, sortValue: (r) => r.stats?.ret1d ?? null, render: (r) => fmtPctCell(r.stats?.ret1d) },
    { key: "w1", header: "1W %", numeric: true, sortValue: (r) => r.stats?.ret1w ?? null, render: (r) => fmtPctCell(r.stats?.ret1w) },
    { key: "m1", header: "1M %", numeric: true, sortValue: (r) => r.stats?.ret1m ?? null, render: (r) => fmtPctCell(r.stats?.ret1m) },
    { key: "m3", header: "3M %", numeric: true, sortValue: (r) => r.stats?.ret3m ?? null, render: (r) => fmtPctCell(r.stats?.ret3m) },
    { key: "ytd", header: "YTD %", numeric: true, sortValue: (r) => r.stats?.retYtd ?? null, render: (r) => fmtPctCell(r.stats?.retYtd) },
    { key: "y1", header: "1Y %", numeric: true, sortValue: (r) => r.stats?.ret1y ?? null, render: (r) => fmtPctCell(r.stats?.ret1y) },
    {
      key: "v20",
      header: "20D Vol",
      numeric: true,
      sortValue: (r) => r.stats?.vol20d ?? null,
      render: (r) => (r.stats?.vol20d != null ? `${r.stats.vol20d.toFixed(1)}%` : <span className="rs-muted">—</span>),
    },
    {
      key: "v60",
      header: "60D Vol",
      numeric: true,
      sortValue: (r) => r.stats?.vol60d ?? null,
      render: (r) => (r.stats?.vol60d != null ? `${r.stats.vol60d.toFixed(1)}%` : <span className="rs-muted">—</span>),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Credit &amp; Rates Monitor</h2>
          <span className="rs-head__sub">Keyless ETF spread proxies (HYG, JNK, LQD, TLT, IEF, SHY, TIP) &amp; credit ratios</span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setReloadTick((n) => n + 1)}>Refresh</Button>
          <Button onClick={() => setSubpage("PATH")}>Rate Path</Button>
          <Button onClick={() => setSubpage("CALC")}>Bond Calc</Button>
        </div>
      </div>

      {oas.length > 0 && (
        <div className="rs-strip">
          {oas.map((item) => {
            const bps = item.valuePct * 100;
            const chgBps = item.prevPct !== null ? (item.valuePct - item.prevPct) * 100 : null;
            return (
              <div key={item.id} className="rs-cell">
                <span className="rs-cell__label">
                  {item.label} {item.date ? `(${formatDay(item.date)})` : ""}
                </span>
                <span className="rs-cell__value">
                  {bps.toFixed(0)} bps
                  {chgBps !== null ? (
                    <span className={chgBps <= 0 ? "rs-up" : "rs-down"} style={{ marginLeft: 6, fontSize: 11 }}>
                      {`${chgBps >= 0 ? "+" : ""}${chgBps.toFixed(0)}`}
                    </span>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {loading && loadedCount === 0 ? (
        <LoadingRows rows={7} />
      ) : (
        <>
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => r.symbol}
            label="Credit and rates ETF monitor"
            exportCsv="credit-etfs"
          />

          <div className="rs-controls" style={{ marginTop: 8 }}>
            <div className="rs-group" role="group" aria-label="Spread ratio range">
              <span className="rs-group__label">Range</span>
              {SPREAD_RANGES.map((r) => (
                <Button key={r.key} className={rangeKey === r.key ? "rs-on" : ""} onClick={() => setRangeKey(r.key)}>
                  {r.key}
                </Button>
              ))}
            </div>
          </div>

          <div className="rs-grid2">
            <RatioPanel title="HYG / LQD (HY vs IG Risk Appetite)" points={hygLqd} tone="primary" rangeDays={rangeDays} rangeLabel={rangeKey} />
            <RatioPanel title="HYG / IEF (HY vs 7-10Y Treasuries)" points={hygIef} tone="secondary" rangeDays={rangeDays} rangeLabel={rangeKey} />
          </div>
        </>
      )}
    </div>
  );
}
