import { useCallback, useEffect, useState } from "react";
import { api, errorText, type HistoryResponse, type Listing } from "@shared/api";
import { runBacktest } from "./btstEngine";
import { DEFAULT_CONFIG, type BacktestConfig, type BacktestResult, type PricePoint } from "./types";

export interface BtstSnapshot {
  config: BacktestConfig;
  result: BacktestResult | null;
  loading: boolean;
  error: string | null;
  missingSymbols: string[];
  lastRunAt: string | null;
}

let snapshot: BtstSnapshot = {
  config: DEFAULT_CONFIG,
  result: null,
  loading: false,
  error: null,
  missingSymbols: [],
  lastRunAt: null,
};

const listeners = new Set<() => void>();

function emit(patch: Partial<BtstSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const fn of listeners) fn();
}

export function setBtstConfig(next: BacktestConfig): void {
  emit({ config: next });
}

async function fetchSymbolHistory(symbol: string): Promise<PricePoint[]> {
  const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(symbol)}`);
  const first = listings[0];
  if (!first) return [];
  const hist = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(first.listingId)}`);
  return hist.bars
    .filter((b) => Number.isFinite(b.close) && b.close > 0)
    .map((b) => ({ date: b.date, close: b.close }));
}

let runSeq = 0;

export async function executeBacktest(config: BacktestConfig): Promise<void> {
  const mine = ++runSeq;
  const symbols = [...new Set(config.symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  const benchmark = config.benchmark.trim().toUpperCase();
  if (symbols.length === 0) {
    emit({ config, result: null, loading: false, error: "Enter at least one ticker symbol.", missingSymbols: [] });
    return;
  }

  emit({ config: { ...config, symbols, benchmark }, loading: true, error: null, missingSymbols: [] });

  try {
    const fetchList = [...new Set([...symbols, ...(benchmark ? [benchmark] : [])])];
    const settled = await Promise.all(
      fetchList.map(async (sym) => {
        try {
          const pts = await fetchSymbolHistory(sym);
          return [sym, pts] as const;
        } catch {
          return [sym, [] as PricePoint[]] as const;
        }
      }),
    );
    if (mine !== runSeq) return;

    const bySymbol: Record<string, PricePoint[]> = {};
    const missingSymbols: string[] = [];
    for (const [sym, pts] of settled) {
      bySymbol[sym] = pts;
      if (symbols.includes(sym) && pts.length < 2) missingSymbols.push(sym);
    }

    const benchSeries = benchmark ? (bySymbol[benchmark] ?? []) : [];
    const result = runBacktest(bySymbol, benchSeries, { ...config, symbols, benchmark });

    if (result.equityCurve.length < 2) {
      emit({
        result,
        loading: false,
        missingSymbols,
        error: "Insufficient overlapping daily price history. Check tickers or Twelve Data configuration.",
        lastRunAt: new Date().toISOString(),
      });
      return;
    }

    emit({
      result,
      loading: false,
      missingSymbols,
      error: null,
      lastRunAt: new Date().toISOString(),
    });
  } catch (e) {
    if (mine !== runSeq) return;
    emit({ loading: false, error: errorText(e) });
  }
}

export function useBtstState() {
  const [state, setState] = useState<BtstSnapshot>(snapshot);

  useEffect(() => {
    const listener = () => setState(snapshot);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const run = useCallback((cfg: BacktestConfig) => executeBacktest(cfg), []);
  const updateConfig = useCallback((cfg: BacktestConfig) => setBtstConfig(cfg), []);

  return { ...state, run, updateConfig };
}

export function fmtPct(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return "0.00%";
  return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

export function fmtNum(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return "0.00";
  return v.toFixed(digits);
}
