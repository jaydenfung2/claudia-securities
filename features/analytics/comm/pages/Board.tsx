import { useEffect, useMemo, useState } from "react";
import type { Bar } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  XyChart,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
  type XySeries,
  type XyTone,
} from "@shared/ui";
import {
  COMMODITY_GROUPS,
  COMMODITY_UNIVERSE,
  computeCommodityStats,
  fetchCommoditySeries,
  rebaseSeriesTo100,
  type CommodityDef,
  type CommodityStats,
} from "../commData";
import "../comm.css";

interface CommRow extends CommodityDef {
  stats: CommodityStats | null;
}

const RANGES = ["3M", "6M", "1Y", "2Y"] as const;
const TONES: readonly XyTone[] = ["primary", "secondary", "muted", "up"];
const DEFAULT_SELECTED = ["CL=F", "GC=F", "HG=F", "NG=F"];

function fmtPctCell(v: number | null | undefined) {
  if (v === null || v === undefined || !Number.isFinite(v)) return <span className="rs-muted">—</span>;
  return <span className={v >= 0 ? "rs-up" : "rs-down"}>{`${v >= 0 ? "+" : ""}${v.toFixed(2)}%`}</span>;
}

export default function Board({ options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const setOptions = useSetOptions();
  const rawRange = (options["range"] ?? "1Y").toUpperCase();
  const range = (RANGES as readonly string[]).includes(rawRange) ? rawRange : "1Y";

  const [barsBySymbol, setBarsBySymbol] = useState<Record<string, Bar[]>>({});
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>(DEFAULT_SELECTED);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.allSettled(
      COMMODITY_UNIVERSE.map(async (c) => ({ symbol: c.symbol, parsed: await fetchCommoditySeries(c.symbol, "2y") })),
    ).then((results) => {
      if (!alive) return;
      const map: Record<string, Bar[]> = {};
      for (const r of results) {
        if (r.status === "fulfilled" && r.value.parsed) map[r.value.symbol] = r.value.parsed.bars;
      }
      setBarsBySymbol(map);
      setUpdatedAt(new Date().toISOString());
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  const rows: CommRow[] = useMemo(
    () =>
      COMMODITY_UNIVERSE.map((def) => ({
        ...def,
        stats: barsBySymbol[def.symbol] ? computeCommodityStats(barsBySymbol[def.symbol]!) : null,
      })),
    [barsBySymbol],
  );

  const rebased = useMemo(() => rebaseSeriesTo100(barsBySymbol, selected, range), [barsBySymbol, selected, range]);

  const chartSeries: XySeries[] = useMemo(() => {
    const out: XySeries[] = [];
    selected.forEach((sym, idx) => {
      const pts = rebased.series[sym];
      const def = COMMODITY_UNIVERSE.find((c) => c.symbol === sym);
      if (!pts || pts.length < 2) return;
      out.push({
        label: def ? `${def.label} (${sym})` : sym,
        points: pts.map((p) => ({ ...p, label: formatDay(p.label) })),
        tone: TONES[idx % TONES.length]!,
      });
    });
    return out;
  }, [rebased, selected]);

  const xTicks = useMemo(() => {
    const d = rebased.dates;
    if (d.length < 2) return [];
    const step = Math.max(1, Math.floor((d.length - 1) / 5));
    const ticks: { x: number; label: string }[] = [];
    for (let i = 0; i < d.length; i += step) {
      ticks.push({ x: i, label: d[i]!.slice(2, 7) });
    }
    return ticks;
  }, [rebased.dates]);

  const toggleSymbol = (sym: string) => {
    setSelected((prev) => {
      if (prev.includes(sym)) return prev.length > 1 ? prev.filter((s) => s !== sym) : prev;
      if (prev.length >= 4) return [...prev.slice(1), sym];
      return [...prev, sym];
    });
  };

  const loadedCount = rows.filter((r) => r.stats !== null).length;

  useWindowStatus({
    source: `Commodities Board (${loadedCount}/${rows.length})`,
    rows: rows.length,
    updatedAt,
  });

  const columns: Column<CommRow>[] = [
    {
      key: "sym",
      header: "Contract",
      sortValue: (r) => r.label,
      render: (r) => (
        <button type="button" className="rs-link" onClick={() => toggleSymbol(r.symbol)}>
          <strong>{r.label}</strong> <span className="rs-muted">({r.symbol})</span>
        </button>
      ),
    },
    { key: "name", header: "Name", sortValue: (r) => r.name, render: (r) => r.name },
    { key: "unit", header: "Unit", render: (r) => <span className="rs-muted">{r.unit}</span> },
    {
      key: "last",
      header: "Last",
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
    {
      key: "w52",
      header: "52W Range",
      sortValue: (r) => r.stats?.week52Pos ?? null,
      render: (r) =>
        r.stats ? (
          <div className="cm-range" title={`52W Low ${r.stats.week52Low.toFixed(r.decimals)} — High ${r.stats.week52High.toFixed(r.decimals)}`}>
            <span>{r.stats.week52Low.toFixed(r.decimals > 2 ? 2 : r.decimals)}</span>
            <div className="cm-range__track">
              {r.stats.week52Pos !== null && (
                <div className="cm-range__marker" style={{ left: `${(r.stats.week52Pos * 100).toFixed(1)}%` }} />
              )}
            </div>
            <span>{r.stats.week52High.toFixed(r.decimals > 2 ? 2 : r.decimals)}</span>
          </div>
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Commodities Board</h2>
          <span className="rs-head__sub">Energy, Metals &amp; Agriculture futures via Yahoo Finance with 52W ranges &amp; rebased comparison</span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setReloadTick((n) => n + 1)}>Refresh</Button>
          <Button onClick={() => setSubpage("RATIOS")}>Ratios</Button>
          <Button onClick={() => setSubpage("BETA")}>Beta</Button>
        </div>
      </div>

      {loading && loadedCount === 0 ? (
        <LoadingRows rows={10} />
      ) : (
        <>
          <div className="rs-card">
            <div className="rs-head" style={{ marginBottom: 4 }}>
              <h3 className="rs-card__title" style={{ margin: 0 }}>Rebased Performance (Base = 100)</h3>
              <div className="rs-group">
                <span className="rs-group__label">Range:</span>
                {RANGES.map((r) => (
                  <Button key={r} className={range === r ? "rs-on" : ""} onClick={() => setOptions({ range: r })}>
                    {r}
                  </Button>
                ))}
              </div>
            </div>
            <div className="rs-controls" style={{ marginTop: 4 }}>
              <div className="rs-group">
                <span className="rs-group__label">Overlay (max 4):</span>
                {COMMODITY_UNIVERSE.map((c) => (
                  <Button key={c.symbol} className={selected.includes(c.symbol) ? "rs-on" : ""} onClick={() => toggleSymbol(c.symbol)}>
                    {c.label}
                  </Button>
                ))}
              </div>
            </div>
            {chartSeries.length === 0 ? (
              <EmptyState>No series data to plot.</EmptyState>
            ) : (
              <XyChart
                series={chartSeries}
                xTicks={xTicks}
                yFormat={(v) => v.toFixed(1)}
                xFormat={(i) => {
                  const d = rebased.dates[Math.round(i)];
                  return d ? formatDay(d) : "";
                }}
                height={230}
                ariaLabel="Rebased multi-commodity performance chart"
              />
            )}
          </div>

          {COMMODITY_GROUPS.map((group) => (
            <div key={group}>
              <h3 className="cm-group-head">{group}</h3>
              <DataTable
                columns={columns}
                rows={rows.filter((r) => r.group === group)}
                rowKey={(r) => r.symbol}
                label={`${group} futures`}
                exportCsv={`comm-${group.toLowerCase()}`}
              />
            </div>
          ))}
        </>
      )}
    </div>
  );
}
