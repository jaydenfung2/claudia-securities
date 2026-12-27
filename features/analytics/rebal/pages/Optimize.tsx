import { useEffect, useMemo, useState } from "react";
import { api, errorText, useApi, usePortfolio, type HistoryResponse, type Position } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { fetchYahooChart, toYahooSymbol, usePrices } from "@shared/market";
import { mean } from "@shared/math/linalg";
import { alignReturns, covarianceMatrix } from "@features/analytics/risk/riskMath";
import type { DailyClosePoint } from "@features/analytics/risk/types";
import {
  Button,
  DataTable,
  EmptyState,
  FormMessage,
  LoadingRows,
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

const TRADING_DAYS = 252;
const MAX_ASSETS = 12;
const MIN_ALIGNED_DAYS = 20;

const METHODS: { id: OptimizerMethod; label: string }[] = [
  { id: "min_var", label: "Min Var" },
  { id: "max_sharpe", label: "Max Sharpe" },
  { id: "risk_parity", label: "Risk Parity" },
  { id: "black_litterman", label: "Black-Litterman" },
];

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

async function fetchHoldingHistory(pos: Position): Promise<DailyClosePoint[]> {
  const ex = pos.exchange.trim().toUpperCase();
  const sym = pos.symbol.trim().toUpperCase();
  if (ex && ex !== "CASH") {
    try {
      const hist = await api.get<HistoryResponse>(
        `/api/market/history/${encodeURIComponent(`${ex}:${sym}`)}`,
      );
      if (hist.bars.length >= MIN_ALIGNED_DAYS) {
        return hist.bars.map((b) => ({ date: b.date, close: b.close }));
      }
    } catch {
      // Fall through to shared cached Yahoo chart fetcher.
    }
  }
  const chart = await fetchYahooChart(toYahooSymbol(sym, ex), { range: "1y", ttlMs: 10 * 60_000 });
  return chart?.points ?? [];
}

export default function Optimize({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const { portfolio, loading: portLoading } = usePortfolio();
  const posPath = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/positions` : null;
  const posRes = useApi<Position[]>(posPath);

  const openPositions = useMemo(
    () =>
      (posRes.data ?? [])
        .filter((p) => Number(p.quantity) > 0 && p.exchange.trim().toUpperCase() !== "CASH")
        .slice(0, MAX_ASSETS),
    [posRes.data],
  );
  const secIds = useMemo(() => openPositions.map((p) => p.securityId), [openPositions]);
  const prices = usePrices(secIds);

  const [historyBySymbol, setHistoryBySymbol] = useState<Record<string, DailyClosePoint[]>>({});
  const [historyLoading, setHistoryLoading] = useState(false);

  const posKey = useMemo(
    () => openPositions.map((p) => `${p.exchange}:${p.symbol}`).sort().join("|"),
    [openPositions],
  );

  useEffect(() => {
    if (openPositions.length < 2) {
      setHistoryBySymbol({});
      setHistoryLoading(false);
      return;
    }
    let cancelled = false;
    setHistoryLoading(true);
    void (async () => {
      const entries = await Promise.all(
        openPositions.map(async (p) => [p.symbol.toUpperCase(), await fetchHoldingHistory(p)] as const),
      );
      if (cancelled) return;
      const next: Record<string, DailyClosePoint[]> = {};
      for (const [sym, pts] of entries) {
        if (pts.length >= 2) next[sym] = pts;
      }
      setHistoryBySymbol(next);
      setHistoryLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [posKey, openPositions]);

  const method: OptimizerMethod =
    METHODS.find((m) => m.id === options["method"])?.id ?? "max_sharpe";

  const [rfInput, setRfInput] = useState("4.0");
  const [maxWeightInput, setMaxWeightInput] = useState("50");
  const [viewAsset, setViewAsset] = useState("0");
  const [viewReturnInput, setViewReturnInput] = useState("15");
  const [viewConfInput, setViewConfInput] = useState("70");
  const [saveName, setSaveName] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const { assets, currentWeights, annCov, observations } = useMemo(() => {
    if (openPositions.length < 2) {
      return { assets: [] as AssetMeta[], currentWeights: [] as number[], annCov: [] as number[][], observations: 0 };
    }
    const aligned = alignReturns(historyBySymbol);
    if (aligned.symbols.length < 2 || aligned.dates.length < MIN_ALIGNED_DAYS) {
      return { assets: [] as AssetMeta[], currentWeights: [] as number[], annCov: [] as number[][], observations: aligned.dates.length };
    }
    const dailyCov = covarianceMatrix(aligned.matrix);
    const covAnnual = dailyCov.map((row) => row.map((v) => v * TRADING_DAYS));

    const mvBySym = new Map<string, number>();
    for (const p of openPositions) {
      const sym = p.symbol.toUpperCase();
      const qty = Number(p.quantity);
      const q = prices.quotes[p.securityId];
      const fx = prices.fx[p.currency];
      const rate = fx ? Number(fx.rate) : p.currency === "GBX" ? 0.01 : 1;
      const px = q ? Number(q.price) : Number(p.avgCost);
      const mv = Number.isFinite(qty) && Number.isFinite(px) && Number.isFinite(rate) && rate > 0 ? qty * px * rate : 0;
      mvBySym.set(sym, (mvBySym.get(sym) ?? 0) + Math.max(0, mv));
    }

    const rawValues = aligned.symbols.map((sym) => mvBySym.get(sym) ?? 0);
    const totalMv = rawValues.reduce((acc, v) => acc + v, 0);
    const cw = totalMv > 0 ? rawValues.map((v) => v / totalMv) : aligned.symbols.map(() => 1 / aligned.symbols.length);

    const meta: AssetMeta[] = aligned.symbols.map((sym, i) => ({
      symbol: sym,
      expectedReturn: mean(aligned.matrix[i] ?? []) * TRADING_DAYS,
      vol: Math.sqrt(Math.max(0, covAnnual[i]?.[i] ?? 0)),
    }));

    return { assets: meta, currentWeights: cw, annCov: covAnnual, observations: aligned.dates.length };
  }, [openPositions, historyBySymbol, prices.quotes, prices.fx]);

  const rf = Number.isFinite(Number(rfInput)) ? Number(rfInput) / 100 : 0.04;
  const maxWeight =
    Number.isFinite(Number(maxWeightInput)) && Number(maxWeightInput) > 0
      ? Math.min(1, Number(maxWeightInput) / 100)
      : undefined;

  const { optimalWeights, expRet, vol, sharpe, series, rows } = useMemo(() => {
    if (assets.length < 2 || annCov.length !== assets.length) {
      return {
        optimalWeights: [] as number[],
        expRet: 0,
        vol: 0,
        sharpe: 0,
        series: [] as XySeries[],
        rows: [] as WeightRow[],
      };
    }

    const mu = assets.map((a) => a.expectedReturn);
    let w: number[];
    if (method === "min_var") {
      w = optimizeMinVariance(annCov, maxWeight);
    } else if (method === "risk_parity") {
      w = optimizeRiskParity(annCov);
    } else if (method === "black_litterman") {
      const idx = Math.min(assets.length - 1, Math.max(0, Number(viewAsset) || 0));
      const vr = Number.isFinite(Number(viewReturnInput)) ? Number(viewReturnInput) / 100 : 0.12;
      const vc = Number.isFinite(Number(viewConfInput)) ? Math.min(0.99, Math.max(0.05, Number(viewConfInput) / 100)) : 0.7;
      w = blackLitterman(currentWeights, annCov, [{ assetIdx: idx, expectedReturn: vr, confidence: vc }]);
    } else {
      w = optimizeMaxSharpe(mu, annCov, rf, maxWeight);
    }

    const ret = portfolioReturn(w, mu);
    const v = portfolioVolatility(w, annCov);
    const sh = v > 1e-9 ? (ret - rf) / v : 0;
    const ef = buildEfficientFrontier(mu, annCov, 18);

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
      series: chartSeries,
      rows: tableRows,
    };
  }, [assets, annCov, currentWeights, method, maxWeight, rf, viewAsset, viewReturnInput, viewConfInput]);

  useWindowStatus({
    source:
      observations > 0
        ? `Live 1Y returns (${observations}d) · ${METHODS.find((m) => m.id === method)?.label ?? method}`
        : `Optimizer · ${METHODS.find((m) => m.id === method)?.label ?? method}`,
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
    if (assets.length < 2) {
      setMsg({ kind: "error", text: "Need at least 2 live holdings with history to save a model." });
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
        note: `Generated by REBAL OPT (${method}, ${observations}d live sample)`,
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
    { key: "er", header: "Ann Ret %", numeric: true, sortValue: (r) => r.expectedReturnPct, render: (r) => `${r.expectedReturnPct.toFixed(2)}%` },
    { key: "vol", header: "Ann Vol %", numeric: true, sortValue: (r) => r.volPct, render: (r) => `${r.volPct.toFixed(2)}%` },
  ];

  const isLoading = portLoading || posRes.loading || historyLoading;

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
        {method === "black_litterman" && assets.length > 0 && (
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

      {isLoading ? (
        <LoadingRows rows={6} />
      ) : assets.length < 2 ? (
        <EmptyState>
          {openPositions.length < 2
            ? "Insufficient live data for optimization. Book at least 2 open equity or ETF positions (TRADE) to optimize weights using live historical covariance."
            : `Need at least ${MIN_ALIGNED_DAYS} overlapping daily bars across 2+ holdings (found ${observations}).`}
        </EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Annualised Return</span>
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
              <span className="rs-cell__label">Aligned Days</span>
              <span className="rs-cell__value">{observations}</span>
            </div>
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Efficient Frontier (Live 1Y Sample Covariance)</h3>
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
        </>
      )}
    </div>
  );
}
