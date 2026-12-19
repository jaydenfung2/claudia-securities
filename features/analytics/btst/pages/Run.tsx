import { useEffect, useMemo, useState } from "react";
import { api, errorText } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DateField,
  EmptyState,
  FormMessage,
  LoadingRows,
  NumberField,
  PriceChart,
  Select,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
} from "@shared/ui";
import {
  BACKTEST_MODES,
  FREQ_LABELS,
  MODE_LABELS,
  REBAL_FREQS,
  isBacktestMode,
  isRebalFreq,
  type BacktestConfig,
  type BacktestMode,
  type RebalFreq,
} from "../types";
import { fmtNum, fmtPct, useBtstState } from "../useBtstData";

function parseSymbols(raw: string): string[] {
  return [...new Set(raw.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, 30);
}

function parseWeights(raw: string, symbols: readonly string[]): Record<string, number> | undefined {
  const tokens = raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  if (tokens.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.includes(":")) {
      const [sym, val] = tok.split(":");
      const n = Number(val);
      if (sym && Number.isFinite(n) && n >= 0) out[sym.toUpperCase()] = n;
    } else {
      const n = Number(tok);
      const sym = symbols[i];
      if (sym && Number.isFinite(n) && n >= 0) out[sym] = n;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function formatWeights(weights: Record<string, number> | undefined): string {
  if (!weights) return "";
  return Object.entries(weights)
    .map(([k, v]) => `${k}:${v}`)
    .join(",");
}

export default function Run({ options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const setOptions = useSetOptions();
  const { config, result, loading, error, missingSymbols, lastRunAt, run } = useBtstState();

  const initialMode: BacktestMode = isBacktestMode(options["mode"]) ? options["mode"] : config.mode;
  const initialFreq: RebalFreq = isRebalFreq(options["freq"]) ? options["freq"] : config.freq;

  const [symbolsText, setSymbolsText] = useState(config.symbols.join(","));
  const [benchmark, setBenchmark] = useState(config.benchmark);
  const [mode, setMode] = useState<BacktestMode>(initialMode);
  const [freq, setFreq] = useState<RebalFreq>(initialFreq);
  const [commissionBps, setCommissionBps] = useState(String(config.commissionBps));
  const [slippageBps, setSlippageBps] = useState(String(config.slippageBps));
  const [lookbackDays, setLookbackDays] = useState(String(config.lookbackDays ?? 126));
  const [volWindow, setVolWindow] = useState(String(config.volWindow ?? 60));
  const [maWindow, setMaWindow] = useState(String(config.maWindow ?? 200));
  const [topN, setTopN] = useState(String(config.topN ?? 3));
  const [riskFreePct, setRiskFreePct] = useState(String(config.riskFreeRatePct ?? 0));
  const [weightsText, setWeightsText] = useState(formatWeights(config.weights));
  const [startDate, setStartDate] = useState(config.startDate ?? "");
  const [endDate, setEndDate] = useState(config.endDate ?? "");

  const [saveName, setSaveName] = useState("");
  const [saveNote, setSaveNote] = useState("");
  const [saveMsg, setSaveMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (isBacktestMode(options["mode"])) setMode(options["mode"]);
    if (isRebalFreq(options["freq"])) setFreq(options["freq"]);
  }, [options]);

  const buildConfig = (): BacktestConfig => {
    const symbols = parseSymbols(symbolsText);
    const parsedNum = (s: string, fallback: number) => {
      const n = Number(s);
      return Number.isFinite(n) ? n : fallback;
    };
    const cfg: BacktestConfig = {
      symbols,
      benchmark: benchmark.trim().toUpperCase() || "SPY",
      mode,
      freq,
      commissionBps: Math.max(0, parsedNum(commissionBps, 0)),
      slippageBps: Math.max(0, parsedNum(slippageBps, 0)),
      lookbackDays: Math.max(2, Math.floor(parsedNum(lookbackDays, 126))),
      volWindow: Math.max(5, Math.floor(parsedNum(volWindow, 60))),
      maWindow: Math.max(2, Math.floor(parsedNum(maWindow, 200))),
      topN: Math.max(1, Math.floor(parsedNum(topN, 3))),
      riskFreeRatePct: parsedNum(riskFreePct, 0),
    };
    if (mode === "static_weights") {
      const w = parseWeights(weightsText, symbols);
      if (w) cfg.weights = w;
    }
    if (startDate) cfg.startDate = startDate;
    if (endDate) cfg.endDate = endDate;
    return cfg;
  };

  useWindowStatus({
    source: `BTST ${MODE_LABELS[mode]} (${FREQ_LABELS[freq]})`,
    rows: result?.equityCurve.length ?? 0,
    updatedAt: lastRunAt,
    stale: false,
  });

  const chartSeries = useMemo(() => {
    if (!result || result.equityCurve.length === 0) return [];
    return [
      { label: `Strategy (${MODE_LABELS[config.mode]})`, points: result.equityCurve, tone: "primary" as const },
      { label: `Benchmark (${config.benchmark})`, points: result.benchmarkCurve, tone: "secondary" as const, dashed: true },
    ];
  }, [result, config.mode, config.benchmark]);

  const handleSave = async () => {
    setSaveMsg(null);
    const trimmed = saveName.trim();
    if (!trimmed) {
      setSaveMsg({ kind: "error", text: "Enter a strategy name before saving." });
      return;
    }
    const cfg = buildConfig();
    if (cfg.symbols.length === 0) {
      setSaveMsg({ kind: "error", text: "Enter at least one symbol." });
      return;
    }
    try {
      await api.post("/api/btst/strategies", {
        name: trimmed,
        config: cfg,
        note: saveNote.trim() || null,
      });
      setSaveName("");
      setSaveNote("");
      setSaveMsg({ kind: "success", text: `Saved "${trimmed}" to D1.` });
    } catch (e) {
      setSaveMsg({ kind: "error", text: errorText(e) });
    }
  };

  const s = result?.stats;
  const b = result?.benchmarkStats;

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Strategy Backtester</h2>
          <span className="rs-head__sub">Rebased to 100 · Daily closes with commission and slippage drag</span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("STATS")}>Stats &amp; Drawdown</Button>
          <Button onClick={() => setSubpage("SAVED")}>Saved Strategies</Button>
        </div>
      </div>

      <form
        className="rs-card"
        onSubmit={(e) => {
          e.preventDefault();
          const cfg = buildConfig();
          setOptions({ mode: cfg.mode, freq: cfg.freq });
          void run(cfg);
        }}
      >
        <div className="rs-grid2">
          <div className="ui-form">
            <TextField
              label="Universe tickers"
              value={symbolsText}
              onChange={setSymbolsText}
              placeholder="SPY,QQQ,IWM,TLT,GLD"
            />
            <TextField label="Benchmark" value={benchmark} onChange={setBenchmark} placeholder="SPY" />
            <Select
              label="Allocation mode"
              value={mode}
              onChange={(v) => setMode(v as BacktestMode)}
              options={BACKTEST_MODES.map((m) => ({ value: m, label: MODE_LABELS[m] }))}
            />
            <Select
              label="Rebalance freq"
              value={freq}
              onChange={(v) => setFreq(v as RebalFreq)}
              options={REBAL_FREQS.map((f) => ({ value: f, label: FREQ_LABELS[f] }))}
            />
            {mode === "static_weights" && (
              <TextField
                label="Static weights"
                value={weightsText}
                onChange={setWeightsText}
                placeholder="SPY:60,TLT:40"
                hint="Comma-separated ticker:weight pairs or positional values."
              />
            )}
          </div>
          <div className="ui-form">
            <NumberField label="Commission (bps)" value={commissionBps} onChange={setCommissionBps} />
            <NumberField label="Slippage (bps)" value={slippageBps} onChange={setSlippageBps} />
            <NumberField label="Risk-free (%)" value={riskFreePct} onChange={setRiskFreePct} allowNegative />
            {(mode === "momentum_top_n" || mode === "low_beta") && (
              <NumberField label="Top N assets" value={topN} onChange={setTopN} />
            )}
            {mode === "momentum_top_n" && (
              <NumberField label="Lookback (days)" value={lookbackDays} onChange={setLookbackDays} />
            )}
            {(mode === "inverse_vol" || mode === "low_beta") && (
              <NumberField label="Vol/Beta window" value={volWindow} onChange={setVolWindow} />
            )}
            {mode === "ma_trend_filter" && (
              <NumberField label="MA window (days)" value={maWindow} onChange={setMaWindow} />
            )}
            <DateField label="Start date" value={startDate} onChange={setStartDate} optional />
            <DateField label="End date" value={endDate} onChange={setEndDate} optional />
          </div>
        </div>
        <div className="rs-actions">
          <Button type="submit" primary disabled={loading}>
            {loading ? "Running..." : "Run Backtest"}
          </Button>
          {missingSymbols.length > 0 && (
            <span className="rs-note">Skipped missing history: {missingSymbols.join(", ")}</span>
          )}
        </div>
        {error && <FormMessage kind="error">{error}</FormMessage>}
      </form>

      {s && b && result && result.equityCurve.length >= 2 && (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">CAGR</span>
              <span className={`rs-cell__value ${s.cagrPct >= 0 ? "rs-up" : "rs-down"}`}>{fmtPct(s.cagrPct)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Ann. Vol</span>
              <span className="rs-cell__value">{fmtPct(s.annualizedVolPct, 2).replace("+", "")}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Sharpe</span>
              <span className="rs-cell__value">{fmtNum(s.sharpe)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Sortino</span>
              <span className="rs-cell__value">{fmtNum(s.sortino)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Calmar</span>
              <span className="rs-cell__value">{fmtNum(s.calmar)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Max DD</span>
              <span className="rs-cell__value rs-down">{fmtPct(s.maxDrawdownPct)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Turnover/yr</span>
              <span className="rs-cell__value">{s.annualizedTurnoverPct.toFixed(1)}%</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Win Rate</span>
              <span className="rs-cell__value">{s.winRatePct.toFixed(1)}%</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Bench CAGR</span>
              <span className="rs-cell__value">{fmtPct(b.cagrPct)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Rebalances</span>
              <span className="rs-cell__value">{result.rebalanceCount}</span>
            </div>
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">
              Equity Curve vs {config.benchmark} ({s.startDate} to {s.endDate}, {s.numDays} trading days)
            </h3>
            <PriceChart
              series={chartSeries}
              height={320}
              valueFormat={(v) => v.toFixed(1)}
              ariaLabel="Backtest equity curve compared to benchmark"
            />
          </div>
        </>
      )}

      {loading && !result && <LoadingRows rows={6} />}
      {!loading && !result && !error && (
        <EmptyState>Configure tickers and strategy parameters above, then click Run Backtest.</EmptyState>
      )}

      <div className="rs-card">
        <h3 className="rs-card__title">Save strategy preset</h3>
        <div className="rs-controls">
          <TextField label="Name" value={saveName} onChange={setSaveName} placeholder="e.g. All-Weather Monthly" maxLength={100} />
          <TextField label="Note" value={saveNote} onChange={setSaveNote} placeholder="Optional research note" maxLength={500} />
          <Button onClick={() => void handleSave()}>Save</Button>
        </div>
        {saveMsg && <FormMessage kind={saveMsg.kind}>{saveMsg.text}</FormMessage>}
      </div>
    </div>
  );
}
