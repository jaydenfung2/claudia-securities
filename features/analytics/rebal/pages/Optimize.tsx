import { useMemo, useState } from "react";
import { api, errorText, useApi, usePortfolio, type Position } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  FormMessage,
  NumberField,
  Select,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
  type XySeries,
} from "@shared/ui";
import {
  blackLitterman,
  buildEfficientFrontier,
  optimizeMaxSharpe,
  optimizeMinVariance,
  optimizeRiskParity,
  portfolioReturn,
  portfolioVolatility,
} from "../rebalMath";
import type { OptimizerMethod } from "../types";

const METHODS: { id: OptimizerMethod; label: string }[] = [
  { id: "min_var", label: "Min Var" },
  { id: "max_sharpe", label: "Max Sharpe" },
  { id: "risk_parity", label: "Risk Parity" },
  { id: "black_litterman", label: "Black-Litterman" },
];

const DEFAULT_SYMBOLS = ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN"];

interface AssetMeta {
  symbol: string;
  expectedReturn: number;
  vol: number;
}

interface WeightRow {
  symbol: string;
  currentPct: number;
  optimalPct: number;
  deltaPct: number;
  expectedReturnPct: number;
  volPct: number;
}

function buildDefaultCov(vols: readonly number[], corr: number): number[][] {
  const n = vols.length;
  const c = Math.max(-0.2, Math.min(0.95, corr));
  return Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? vols[i]! * vols[i]! : c * vols[i]! * vols[j]!)),
  );
}

function defaultStatsFor(symbol: string, idx: number): AssetMeta {
  const presets: Record<string, { er: number; vol: number }> = {
    AAPL: { er: 0.11, vol: 0.22 },
    MSFT: { er: 0.12, vol: 0.21 },
    NVDA: { er: 0.18, vol: 0.38 },
    GOOGL: { er: 0.115, vol: 0.25 },
    AMZN: { er: 0.13, vol: 0.28 },
    META: { er: 0.135, vol: 0.31 },
    SPY: { er: 0.09, vol: 0.16 },
    BND: { er: 0.045, vol: 0.06 },
  };
  const hit = presets[symbol];
  if (hit) return { symbol, expectedReturn: hit.er, vol: hit.vol };
  return {
    symbol,
    expectedReturn: 0.08 + (idx % 5) * 0.015,
    vol: 0.18 + (idx % 4) * 0.04,
  };
}

export default function Optimize({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const { portfolio } = usePortfolio();
  const posPath = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/positions` : null;
  const posRes = useApi<Position[]>(posPath);

  const method: OptimizerMethod =
    METHODS.find((m) => m.id === options["method"])?.id ?? "max_sharpe";

  const [rfInput, setRfInput] = useState("4.0");
  const [maxWeightInput, setMaxWeightInput] = useState("50");
  const [corrInput, setCorrInput] = useState("0.35");
  const [viewAsset, setViewAsset] = useState("0");
  const [viewReturnInput, setViewReturnInput] = useState("15");
  const [viewConfInput, setViewConfInput] = useState("70");
  const [saveName, setSaveName] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const { assets, currentWeights } = useMemo(() => {
    const open = (posRes.data ?? []).filter((p) => Number(p.quantity) > 0);
    if (open.length >= 2) {
      const list = open.slice(0, 12);
      const values = list.map((p) => Math.max(0, Number(p.quantity) * Number(p.avgCost)));
      const total = values.reduce((acc, v) => acc + v, 0);
      const cw = total > 0 ? values.map((v) => v / total) : list.map(() => 1 / list.length);
      return {
        assets: list.map((p, i) => defaultStatsFor(p.symbol.toUpperCase(), i)),
        currentWeights: cw,
      };
    }
    return {
      assets: DEFAULT_SYMBOLS.map((sym, i) => defaultStatsFor(sym, i)),
      currentWeights: DEFAULT_SYMBOLS.map(() => 1 / DEFAULT_SYMBOLS.length),
    };
  }, [posRes.data]);

  const rf = Number.isFinite(Number(rfInput)) ? Number(rfInput) / 100 : 0.04;
  const maxWeight =
    Number.isFinite(Number(maxWeightInput)) && Number(maxWeightInput) > 0
      ? Math.min(1, Number(maxWeightInput) / 100)
      : undefined;
  const corr = Number.isFinite(Number(corrInput)) ? Number(corrInput) : 0.35;

  const { optimalWeights, expRet, vol, sharpe, frontier, series, rows } = useMemo(() => {
    const mu = assets.map((a) => a.expectedReturn);
    const cov = buildDefaultCov(
      assets.map((a) => a.vol),
      corr,
    );

    let w: number[];
    if (method === "min_var") {
      w = optimizeMinVariance(cov, maxWeight);
    } else if (method === "risk_parity") {
      w = optimizeRiskParity(cov);
    } else if (method === "black_litterman") {
      const idx = Math.min(assets.length - 1, Math.max(0, Number(viewAsset) || 0));
      const vr = Number.isFinite(Number(viewReturnInput)) ? Number(viewReturnInput) / 100 : 0.12;
      const vc = Number.isFinite(Number(viewConfInput)) ? Math.min(0.99, Math.max(0.05, Number(viewConfInput) / 100)) : 0.7;
      w = blackLitterman(currentWeights, cov, [{ assetIdx: idx, expectedReturn: vr, confidence: vc }]);
    } else {
      w = optimizeMaxSharpe(mu, cov, rf, maxWeight);
    }

    const ret = portfolioReturn(w, mu);
    const v = portfolioVolatility(w, cov);
    const sh = v > 1e-9 ? (ret - rf) / v : 0;
    const ef = buildEfficientFrontier(mu, cov, 18);

    const chartSeries: XySeries[] = [
      {
        label: "Efficient Frontier",
        tone: "primary",
        dots: true,
        points: ef.map((pt) => ({
          x: pt.volatility * 100,
          y: pt.targetReturn * 100,
          label: `Sharpe ${pt.sharpe.toFixed(2)}`,
        })),
      },
      {
        label: METHODS.find((m) => m.id === method)?.label ?? "Optimal",
        tone: "up",
        dots: true,
        points: [{ x: v * 100, y: ret * 100, label: "Selected" }],
      },
    ];

    const tableRows: WeightRow[] = assets.map((a, i) => {
      const curPct = (currentWeights[i] ?? 0) * 100;
      const optPct = (w[i] ?? 0) * 100;
      return {
        symbol: a.symbol,
        currentPct: curPct,
        optimalPct: optPct,
        deltaPct: optPct - curPct,
        expectedReturnPct: a.expectedReturn * 100,
        volPct: a.vol * 100,
      };
    });

    return {
      optimalWeights: w,
      expRet: ret,
      vol: v,
      sharpe: sh,
      frontier: ef,
      series: chartSeries,
      rows: tableRows,
    };
  }, [assets, currentWeights, corr, method, maxWeight, rf, viewAsset, viewReturnInput, viewConfInput]);

  useWindowStatus({
    source: `Optimizer · ${METHODS.find((m) => m.id === method)?.label ?? method}`,
    rows: rows.length,
    updatedAt: posRes.updatedAt,
    stale: false,
  });

  const saveModel = async () => {
    setMsg(null);
    const name = saveName.trim();
    if (!name) {
      setMsg({ kind: "error", text: "Enter a name for the saved model." });
      return;
    }
    const weights: Record<string, number> = {};
    let sum = 0;
    assets.forEach((a, i) => {
      const rounded = Math.round((optimalWeights[i] ?? 0) * 10000) / 100;
      if (rounded > 0) {
        weights[a.symbol] = rounded;
        sum += rounded;
      }
    });
    if (sum > 100) {
      const firstKey = Object.keys(weights)[0];
      if (firstKey) weights[firstKey] = Math.max(0, Number((weights[firstKey]! - (sum - 100)).toFixed(2)));
    }
    try {
      await api.post("/api/rebal/models", {
        name,
        weights,
        cashTargetPct: 0,
        note: `Generated by REBAL OPT (${method})`,
      });
      setSaveName("");
      setMsg({ kind: "success", text: `Saved optimal weights as "${name}".` });
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const cols: Column<WeightRow>[] = [
    { key: "symbol", header: "Ticker", sortValue: (r) => r.symbol, render: (r) => <strong>{r.symbol}</strong> },
    { key: "cur", header: "Current %", numeric: true, sortValue: (r) => r.currentPct, render: (r) => `${r.currentPct.toFixed(2)}%` },
    { key: "opt", header: "Optimal %", numeric: true, sortValue: (r) => r.optimalPct, render: (r) => `${r.optimalPct.toFixed(2)}%` },
    {
      key: "delta",
      header: "Delta %",
      numeric: true,
      sortValue: (r) => r.deltaPct,
      render: (r) => (
        <span className={r.deltaPct > 0.05 ? "rs-up" : r.deltaPct < -0.05 ? "rs-down" : "rs-muted"}>
          {`${r.deltaPct > 0 ? "+" : r.deltaPct < 0 ? "−" : ""}${Math.abs(r.deltaPct).toFixed(2)}%`}
        </span>
      ),
    },
    { key: "er", header: "Exp Ret %", numeric: true, sortValue: (r) => r.expectedReturnPct, render: (r) => `${r.expectedReturnPct.toFixed(2)}%` },
    { key: "vol", header: "Vol %", numeric: true, sortValue: (r) => r.volPct, render: (r) => `${r.volPct.toFixed(2)}%` },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Portfolio Optimizer</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Drift</Button>
          <Button onClick={() => setSubpage("TAX")}>Tax Lots</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Optimization method">
          <span className="rs-group__label">Method</span>
          {METHODS.map((m) => (
            <Button
              key={m.id}
              className={method === m.id ? "rs-on" : ""}
              onClick={() => setOptions({ method: m.id })}
            >
              {m.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="rs-controls">
        <NumberField label="Risk-free %" value={rfInput} onChange={setRfInput} />
        <NumberField label="Max weight %" value={maxWeightInput} onChange={setMaxWeightInput} />
        <NumberField label="Pairwise corr" value={corrInput} onChange={setCorrInput} allowNegative />
        {method === "black_litterman" && (
          <>
            <Select
              label="BL view asset"
              value={viewAsset}
              onChange={setViewAsset}
              options={assets.map((a, i) => ({ value: String(i), label: a.symbol }))}
            />
            <NumberField label="View return %" value={viewReturnInput} onChange={setViewReturnInput} allowNegative />
            <NumberField label="Confidence %" value={viewConfInput} onChange={setViewConfInput} />
          </>
        )}
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Expected Return</span>
          <span className="rs-cell__value">{(expRet * 100).toFixed(2)}%</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Volatility</span>
          <span className="rs-cell__value">{(vol * 100).toFixed(2)}%</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Sharpe Ratio</span>
          <span className="rs-cell__value">{sharpe.toFixed(2)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Frontier Points</span>
          <span className="rs-cell__value">{frontier.length}</span>
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Efficient Frontier (Return vs Volatility)</h3>
        <XyChart
          series={series}
          height={250}
          xFormat={(x) => `${x.toFixed(1)}%`}
          yFormat={(y) => `${y.toFixed(1)}%`}
          ariaLabel="Efficient frontier chart"
        />
      </div>

      <DataTable
        label="Optimal portfolio weights"
        columns={cols}
        rows={rows}
        rowKey={(r) => r.symbol}
        initialSort={{ key: "opt", dir: "desc" }}
        exportCsv="rebal-optimizer"
      />

      <div className="rs-card">
        <div className="rs-controls">
          <TextField label="Save optimal weights as model" value={saveName} onChange={setSaveName} placeholder="e.g. Max Sharpe Q1" maxLength={100} />
          <Button primary onClick={() => void saveModel()}>Save model</Button>
        </div>
        {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
      </div>
    </div>
  );
}
