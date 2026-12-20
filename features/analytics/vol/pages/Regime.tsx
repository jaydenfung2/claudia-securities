import { useCallback, useEffect, useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay, formatTimestamp } from "@shared/format";
import { mean } from "@shared/math/linalg";
import { useThemeColours } from "@shared/theme";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
  type XySeries,
} from "@shared/ui";
import { fetchVolIndices, type VolIndicesSnapshot } from "../volData";
import {
  alignSeriesByDate,
  classifyVolRegime,
  percentileRank,
  volTargetMultiplier,
  type DailyPoint,
} from "../volMath";
import "../vol.css";

const RANGES = [
  { key: "6M", days: 126 },
  { key: "1Y", days: 252 },
  { key: "2Y", days: 504 },
] as const;

type RangeKey = (typeof RANGES)[number]["key"];

interface IndexSummaryRow {
  symbol: string;
  label: string;
  latest: number | null;
  change1d: number | null;
  avg20d: number | null;
  pctile1y: number | null;
  min1y: number | null;
  max1y: number | null;
}

function fmtNum(v: number | null | undefined, digits = 2, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const text = Math.abs(v).toFixed(digits);
  if (v < 0) return `−${text}`;
  return signed && v > 0 ? `+${text}` : text;
}

function buildIndexRow(symbol: string, label: string, points: readonly DailyPoint[]): IndexSummaryRow {
  const closes = points.map((p) => p.close);
  const year = closes.slice(-252);
  const latest = closes.length > 0 ? closes[closes.length - 1]! : null;
  const prev = closes.length > 1 ? closes[closes.length - 2]! : null;
  return {
    symbol,
    label,
    latest,
    change1d: latest !== null && prev !== null ? latest - prev : null,
    avg20d: closes.length >= 20 ? mean(closes.slice(-20)) : closes.length > 0 ? mean(closes) : null,
    pctile1y: latest !== null ? percentileRank(year, latest) : null,
    min1y: year.length > 0 ? Math.min(...year) : null,
    max1y: year.length > 0 ? Math.max(...year) : null,
  };
}

export default function Regime({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const colours = useThemeColours();

  const [data, setData] = useState<VolIndicesSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rangeKey, setRangeKey] = useState<RangeKey>("1Y");
  const [targetInput, setTargetInput] = useState<string>(() => options["target"] ?? "12");
  const [maxLevInput, setMaxLevInput] = useState<string>("2.0");
  const [proxyMode, setProxyMode] = useState<"vix" | "vix3m">("vix");

  useEffect(() => {
    const optTarget = options["target"];
    if (optTarget !== undefined && optTarget !== targetInput) {
      setTargetInput(optTarget);
    }
  }, [options["target"]]);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchVolIndices()
      .then((snap) => {
        if (cancelled) return;
        if (snap.vix.length === 0 && snap.vix3m.length === 0) {
          setError("Could not load ^VIX or ^VIX3M history from Yahoo Finance.");
        } else {
          setData(snap);
        }
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Failed to load volatility indices.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => load(), [load]);

  const aligned = useMemo(() => {
    if (!data) return { dates: [] as string[], a: [] as number[], b: [] as number[] };
    return alignSeriesByDate(data.vix, data.vix3m);
  }, [data]);

  const rangeDays = RANGES.find((r) => r.key === rangeKey)?.days ?? 252;

  const sliced = useMemo(() => {
    const start = Math.max(0, aligned.dates.length - rangeDays);
    return {
      dates: aligned.dates.slice(start),
      vix: aligned.a.slice(start),
      vix3m: aligned.b.slice(start),
    };
  }, [aligned, rangeDays]);

  const latestVix = data?.vix.at(-1)?.close ?? null;
  const prevVix = data?.vix.at(-2)?.close ?? null;
  const latestVix3m = data?.vix3m.at(-1)?.close ?? null;
  const latestVvix = data?.vvix.at(-1)?.close ?? null;
  const latestSkew = data?.skew.at(-1)?.close ?? null;

  const regime = useMemo(() => {
    if (latestVix === null || latestVix3m === null) return null;
    return classifyVolRegime(latestVix, latestVix3m);
  }, [latestVix, latestVix3m]);

  const vixPctile1y = useMemo(() => {
    if (!data || latestVix === null) return null;
    return percentileRank(data.vix.slice(-252).map((p) => p.close), latestVix);
  }, [data, latestVix]);

  const targetVol = Number(targetInput);
  const maxLev = Number(maxLevInput);
  const currentVolProxy = proxyMode === "vix" ? latestVix : latestVix3m;
  const exposureMult =
    currentVolProxy !== null && Number.isFinite(targetVol) && Number.isFinite(maxLev)
      ? volTargetMultiplier(targetVol, currentVolProxy, maxLev)
      : null;

  const xTicks = useMemo(() => {
    const n = sliced.dates.length;
    if (n === 0) return [];
    const step = Math.max(1, Math.floor((n - 1) / 4));
    const ticks: { x: number; label: string }[] = [];
    for (let i = 0; i < n; i += step) {
      ticks.push({ x: i, label: formatDay(sliced.dates[i]!) });
    }
    if (ticks.at(-1)?.x !== n - 1) {
      ticks.push({ x: n - 1, label: formatDay(sliced.dates[n - 1]!) });
    }
    return ticks;
  }, [sliced.dates]);

  const xFormat = useCallback(
    (x: number) => {
      const idx = Math.max(0, Math.min(sliced.dates.length - 1, Math.round(x)));
      const d = sliced.dates[idx];
      return d ? formatDay(d) : String(idx);
    },
    [sliced.dates],
  );

  const levelSeries: XySeries[] = useMemo(() => {
    if (sliced.dates.length === 0) return [];
    return [
      {
        label: "VIX (30D)",
        tone: "primary",
        points: sliced.vix.map((y, i) => ({ x: i, y, label: formatDay(sliced.dates[i]!) })),
      },
      {
        label: "VIX3M (93D)",
        tone: "secondary",
        dashed: true,
        points: sliced.vix3m.map((y, i) => ({ x: i, y, label: formatDay(sliced.dates[i]!) })),
      },
    ];
  }, [sliced]);

  const ratioSeries: XySeries[] = useMemo(() => {
    if (sliced.dates.length === 0) return [];
    const lastIdx = sliced.dates.length - 1;
    return [
      {
        label: "VIX / VIX3M",
        tone: regime?.tone === "down" ? "down" : "primary",
        points: sliced.vix.map((v, i) => ({
          x: i,
          y: sliced.vix3m[i]! > 0 ? v / sliced.vix3m[i]! : NaN,
          label: formatDay(sliced.dates[i]!),
        })),
      },
      {
        label: "Backwardation (1.00)",
        tone: "down",
        dashed: true,
        points: [
          { x: 0, y: 1.0 },
          { x: lastIdx, y: 1.0 },
        ],
      },
      {
        label: "Contango (0.90)",
        tone: "up",
        dashed: true,
        points: [
          { x: 0, y: 0.9 },
          { x: lastIdx, y: 0.9 },
        ],
      },
    ];
  }, [sliced, regime?.tone]);

  const summaryRows: IndexSummaryRow[] = useMemo(() => {
    if (!data) return [];
    return [
      buildIndexRow("^VIX", "Cboe 30D Implied Vol", data.vix),
      buildIndexRow("^VIX3M", "Cboe 3M Implied Vol", data.vix3m),
      buildIndexRow("^VVIX", "Vol-of-Vol (VIX)", data.vvix),
      buildIndexRow("^SKEW", "Cboe Tail Skew Index", data.skew),
    ];
  }, [data]);

  const summaryCols: Column<IndexSummaryRow>[] = useMemo(
    () => [
      { key: "symbol", header: "Index", render: (r) => <strong>{r.symbol}</strong>, sortValue: (r) => r.symbol },
      { key: "label", header: "Description", render: (r) => r.label, sortValue: (r) => r.label },
      { key: "latest", header: "Last", numeric: true, render: (r) => fmtNum(r.latest), sortValue: (r) => r.latest },
      {
        key: "change1d",
        header: "1D Chg",
        numeric: true,
        render: (r) => (
          <span className={r.change1d === null ? "rs-muted" : r.change1d > 0 ? "rs-down" : r.change1d < 0 ? "rs-up" : ""}>
            {fmtNum(r.change1d, 2, true)}
          </span>
        ),
        sortValue: (r) => r.change1d,
      },
      { key: "avg20d", header: "20D Avg", numeric: true, render: (r) => fmtNum(r.avg20d), sortValue: (r) => r.avg20d },
      {
        key: "pctile1y",
        header: "1Y Pctile",
        numeric: true,
        render: (r) => (r.pctile1y !== null ? `${r.pctile1y.toFixed(0)}th` : "—"),
        sortValue: (r) => r.pctile1y,
      },
      { key: "min1y", header: "1Y Low", numeric: true, render: (r) => fmtNum(r.min1y), sortValue: (r) => r.min1y },
      { key: "max1y", header: "1Y High", numeric: true, render: (r) => fmtNum(r.max1y), sortValue: (r) => r.max1y },
    ],
    [],
  );

  useWindowStatus({
    source: data ? `Yahoo Finance (${aligned.dates.length} aligned sessions)` : "Yahoo Finance",
    rows: summaryRows.length,
    updatedAt: data?.fetchedAt ?? null,
    stale: false,
  });

  if (loading && !data) return <LoadingRows rows={8} />;
  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data || (data.vix.length === 0 && data.vix3m.length === 0)) {
    return (
      <EmptyState>
        No volatility index data available. Retry or check Yahoo Finance connectivity.
      </EmptyState>
    );
  }

  const vixDelta = latestVix !== null && prevVix !== null ? latestVix - prevVix : null;
  const tagClass =
    regime?.tone === "up"
      ? "rs-tag rs-tag--up"
      : regime?.tone === "down"
        ? "rs-tag rs-tag--down"
        : "rs-tag rs-tag--accent";

  const handleTargetChange = (raw: string) => {
    setTargetInput(raw);
    const cleaned = raw.trim();
    const num = Number(cleaned);
    if (cleaned === "") {
      setOptions({ target: null });
    } else if (Number.isFinite(num) && num >= 0 && num <= 200) {
      setOptions({ target: cleaned });
    }
  };

  return (
    <div>
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Volatility Regime Monitor</h2>
          <span className="rs-head__sub">
            Term structure (^VIX / ^VIX3M), tail risk (^VVIX, ^SKEW), and vol-targeting exposure sizing.
            Updated {formatTimestamp(data.fetchedAt)}.
          </span>
        </div>
        <div className="rs-actions">
          <div className="rs-group">
            {RANGES.map((r) => (
              <Button
                key={r.key}
                className={rangeKey === r.key ? "rs-on" : undefined}
                onClick={() => setRangeKey(r.key)}
              >
                {r.key}
              </Button>
            ))}
          </div>
          <Button onClick={() => setSubpage("BOOK")}>Book Vol →</Button>
          <Button onClick={load}>Refresh</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">VIX</span>
          <span className="rs-cell__value">
            {fmtNum(latestVix)}{" "}
            {vixDelta !== null && (
              <span className={vixDelta > 0 ? "rs-down" : vixDelta < 0 ? "rs-up" : "rs-muted"}>
                ({fmtNum(vixDelta, 2, true)})
              </span>
            )}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">VIX3M</span>
          <span className="rs-cell__value">{fmtNum(latestVix3m)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">VIX / VIX3M</span>
          <span className="rs-cell__value">{fmtNum(regime?.ratio ?? null, 3)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Regime</span>
          <span className={tagClass}>{regime?.label ?? "—"}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">VVIX</span>
          <span className="rs-cell__value">{fmtNum(latestVvix)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">SKEW</span>
          <span className="rs-cell__value">{fmtNum(latestSkew)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">VIX 1Y Pctile</span>
          <span className="rs-cell__value">
            {vixPctile1y !== null ? `${vixPctile1y.toFixed(1)}th` : "—"}
          </span>
        </div>
      </div>

      <div className="rs-card">
        <div className="rs-head">
          <h3 className="rs-card__title">Vol-Targeting Gross Exposure Multiplier</h3>
          <span className="rs-head__sub">min(maxLev, targetVol / currentVol)</span>
        </div>
        <div className="vol-calc-grid">
          <div className="vol-calc-field">
            <label htmlFor="vol-target-input">Target Vol (%)</label>
            <input
              id="vol-target-input"
              className="vol-input"
              type="number"
              min={1}
              max={100}
              step={0.5}
              value={targetInput}
              onChange={(e) => handleTargetChange(e.target.value)}
            />
          </div>
          <div className="vol-calc-field">
            <label htmlFor="vol-maxlev-input">Max Leverage (x)</label>
            <input
              id="vol-maxlev-input"
              className="vol-input"
              type="number"
              min={0.1}
              max={5}
              step={0.1}
              value={maxLevInput}
              onChange={(e) => setMaxLevInput(e.target.value)}
            />
          </div>
          <div className="vol-calc-field">
            <label>Vol Proxy</label>
            <div className="rs-group">
              <Button
                className={proxyMode === "vix" ? "rs-on" : undefined}
                onClick={() => setProxyMode("vix")}
              >
                VIX ({fmtNum(latestVix)})
              </Button>
              <Button
                className={proxyMode === "vix3m" ? "rs-on" : undefined}
                onClick={() => setProxyMode("vix3m")}
              >
                VIX3M ({fmtNum(latestVix3m)})
              </Button>
            </div>
          </div>
          <div className="vol-calc-field">
            <label>Suggested Gross Exposure</label>
            <span className="vol-mult">
              {exposureMult !== null ? `${exposureMult.toFixed(2)}x` : "—"}
            </span>
          </div>
        </div>
        {regime && <p className="rs-note">{regime.description}</p>}
      </div>

      <div className="rs-grid2">
        <div className="rs-card">
          <div className="vol-chart-meta">
            <strong style={{ color: colours.text }}>VIX vs VIX3M ({rangeKey})</strong>
            <span>Index pts · Source: Yahoo Finance</span>
          </div>
          <XyChart
            series={levelSeries}
            height={230}
            xTicks={xTicks}
            xFormat={xFormat}
            yFormat={(v) => v.toFixed(1)}
            ariaLabel="VIX vs VIX3M history chart"
          />
        </div>
        <div className="rs-card">
          <div className="vol-chart-meta">
            <strong style={{ color: colours.text }}>VIX / VIX3M Term-Structure Ratio ({rangeKey})</strong>
            <span>Ratio (&lt;0.90 Contango, &gt;1.00 Stress) · Source: Yahoo Finance</span>
          </div>
          <XyChart
            series={ratioSeries}
            height={230}
            xTicks={xTicks}
            xFormat={xFormat}
            yFormat={(v) => v.toFixed(2)}
            ariaLabel="VIX to VIX3M term structure ratio chart"
          />
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Volatility Index Context</h3>
        <DataTable
          label="Volatility indices summary"
          columns={summaryCols}
          rows={summaryRows}
          rowKey={(r) => r.symbol}
          exportCsv="vol-indices"
        />
      </div>
    </div>
  );
}
