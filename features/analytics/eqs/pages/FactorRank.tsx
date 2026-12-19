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
  DEFAULT_WEIGHTS,
  FACTOR_PRESETS,
  filterEquities,
  fmtPercentile,
  fmtScore,
  PRESET_UNIVERSES,
  rankByFactors,
} from "../eqsEngine";
import type { FactorWeights, RankedEquityRow, SavedScreen } from "../types";
import { resolveUniverseSelection, useEqsData } from "../useEqsData";

const FACTOR_SLIDERS: { key: keyof FactorWeights; label: string; desc: string }[] = [
  { key: "value", label: "Value", desc: "P/E, EV/Sales, EV/EBIT, P/B, FCF Yield" },
  { key: "quality", label: "Quality", desc: "Gross/Op/FCF Margin, ROE, Net Debt/EBIT" },
  { key: "growth", label: "Growth", desc: "Rev YoY, EPS YoY" },
  { key: "momentum", label: "Momentum", desc: "1M/3M/6M/1Y Return, 52W High, RSI14" },
  { key: "lowVol", label: "Low Vol", desc: "Inverse annualised volatility" },
];

function pctBadge(pct: number | null, score: number | null) {
  if (pct === null) return <span className="rs-muted">n/a</span>;
  const cls = pct >= 67 ? "rs-up" : pct <= 33 ? "rs-down" : undefined;
  return (
    <span className={cls} title={`z-score ${fmtScore(score)}`}>
      {fmtPercentile(pct)}
    </span>
  );
}

export default function FactorRank({ options }: FeaturePageProps) {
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

  const [weights, setWeights] = useState<FactorWeights>(DEFAULT_WEIGHTS);
  const [applyScreenRules, setApplyScreenRules] = useState(true);
  const [saveName, setSaveName] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const appliedScreenRef = useRef<string | null>(null);

  useEffect(() => {
    if (activeScreen && appliedScreenRef.current !== activeScreen.screenId) {
      appliedScreenRef.current = activeScreen.screenId;
      if (activeScreen.weights) setWeights(activeScreen.weights);
      setSaveName(activeScreen.name);
    }
  }, [activeScreen]);

  const { rows, fundCount, loading, error } = useEqsData(selection);

  const candidateRows = useMemo(() => {
    if (activeScreen && applyScreenRules && activeScreen.rules.length > 0) {
      return filterEquities(rows, activeScreen.rules);
    }
    return rows;
  }, [rows, activeScreen, applyScreenRules]);

  const ranked = useMemo(() => rankByFactors(candidateRows, weights), [candidateRows, weights]);

  const totalWeight = weights.value + weights.quality + weights.growth + weights.momentum + weights.lowVol;

  useWindowStatus({
    source: "Cross-sectional factor z-scores + percentiles",
    rows: ranked.length,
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

  const saveModel = async () => {
    const trimmed = saveName.trim();
    if (!trimmed) {
      setMsg({ kind: "error", text: "Enter a name to save this factor screen." });
      return;
    }
    setMsg(null);
    try {
      if (activeScreen && activeScreen.name.toLowerCase() === trimmed.toLowerCase()) {
        await api.patch(`/api/eqs/screens/${encodeURIComponent(activeScreen.screenId)}`, {
          version: activeScreen.version,
          weights,
        });
        setMsg({ kind: "success", text: `Updated factor weights on "${activeScreen.name}".` });
      } else {
        await api.post("/api/eqs/screens", {
          name: trimmed,
          rules: activeScreen?.rules ?? [],
          weights,
          note: activeScreen?.note ?? null,
        });
        setMsg({ kind: "success", text: `Saved factor rank screen "${trimmed}".` });
      }
      screensRes.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const columns: Column<RankedEquityRow>[] = [
    {
      key: "rank",
      header: "#",
      numeric: true,
      sortValue: (r) => r.rank,
      render: (r) => <strong>{r.rank}</strong>,
    },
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
      key: "compPct",
      header: "Comp Pct",
      numeric: true,
      sortValue: (r) => r.compositePercentile,
      render: (r) => (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
          <div className="rs-bar" style={{ width: 60 }} aria-hidden="true">
            <div
              className={`rs-bar__fill ${r.compositePercentile !== null && r.compositePercentile >= 67 ? "rs-bar__fill--up" : r.compositePercentile !== null && r.compositePercentile <= 33 ? "rs-bar__fill--down" : ""}`}
              style={{ width: `${Math.max(0, Math.min(100, r.compositePercentile ?? 0))}%` }}
            />
          </div>
          <strong>{fmtPercentile(r.compositePercentile)}</strong>
        </div>
      ),
    },
    {
      key: "compZ",
      header: "Comp Z",
      numeric: true,
      sortValue: (r) => r.compositeScore,
      render: (r) => (
        <span className={r.compositeScore !== null ? (r.compositeScore > 0 ? "rs-up" : r.compositeScore < 0 ? "rs-down" : undefined) : "rs-muted"}>
          {fmtScore(r.compositeScore)}
        </span>
      ),
    },
    {
      key: "val",
      header: "Value Pct",
      numeric: true,
      sortValue: (r) => r.valuePct,
      render: (r) => pctBadge(r.valuePct, r.valueScore),
    },
    {
      key: "qual",
      header: "Quality Pct",
      numeric: true,
      sortValue: (r) => r.qualityPct,
      render: (r) => pctBadge(r.qualityPct, r.qualityScore),
    },
    {
      key: "gro",
      header: "Growth Pct",
      numeric: true,
      sortValue: (r) => r.growthPct,
      render: (r) => pctBadge(r.growthPct, r.growthScore),
    },
    {
      key: "mom",
      header: "Mom Pct",
      numeric: true,
      sortValue: (r) => r.momentumPct,
      render: (r) => pctBadge(r.momentumPct, r.momentumScore),
    },
    {
      key: "lv",
      header: "LowVol Pct",
      numeric: true,
      sortValue: (r) => r.lowVolPct,
      render: (r) => pctBadge(r.lowVolPct, r.lowVolScore),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">
            Factor Rank{activeScreen ? ` — ${activeScreen.name}` : ""}
          </h2>
          <span className="rs-head__sub">
            Cross-sectional winsorized z-scores and percentiles (0–100, higher is better)
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Screen</Button>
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

      {activeScreen && activeScreen.rules.length > 0 && (
        <div className="rs-controls">
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={applyScreenRules}
              onChange={(e) => setApplyScreenRules(e.target.checked)}
            />
            Apply {activeScreen.rules.length} filter rules from "{activeScreen.name}" before ranking
          </label>
        </div>
      )}

      <div className="rs-card">
        <div className="rs-head">
          <h3 className="rs-card__title">Factor Weights</h3>
          <div className="rs-group" role="group" aria-label="Weight presets">
            <span className="rs-group__label">Presets</span>
            {Object.entries(FACTOR_PRESETS).map(([name, w]) => (
              <Button key={name} onClick={() => setWeights({ ...w })}>
                {name}
              </Button>
            ))}
          </div>
        </div>

        <div className="rs-grid2">
          {FACTOR_SLIDERS.map(({ key, label, desc }) => {
            const share = totalWeight > 0 ? Math.round((weights[key] / totalWeight) * 100) : 0;
            return (
              <div key={key} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                  <span>
                    <strong>{label}</strong> <span className="rs-muted">· {desc}</span>
                  </span>
                  <span style={{ fontVariantNumeric: "tabular-nums" }}>
                    {weights[key]} ({share}%)
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  aria-label={`${label} weight`}
                  value={weights[key]}
                  onChange={(e) =>
                    setWeights((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                  }
                />
              </div>
            );
          })}
        </div>
      </div>

      {error ? (
        <ErrorState message="Could not load equity universe." details={error} />
      ) : loading && rows.length === 0 ? (
        <LoadingRows rows={8} />
      ) : ranked.length === 0 ? (
        <EmptyState>No equities available to rank for the current universe and filters.</EmptyState>
      ) : (
        <DataTable
          label="Factor ranked equities"
          columns={columns}
          rows={ranked}
          rowKey={(r) => r.symbol}
          initialSort={{ key: "rank", dir: "asc" }}
          onRowClick={(r) => openSecDes(r.symbol)}
          exportCsv="eqs-factor-rank"
        />
      )}

      <div className="rs-card">
        <div className="rs-controls">
          <TextField
            label="Save weights as"
            value={saveName}
            onChange={setSaveName}
            placeholder="e.g. Quality Momentum"
            maxLength={100}
          />
          <Button onClick={() => void saveModel()}>Save Factor Screen</Button>
        </div>
        {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
      </div>
    </div>
  );
}
