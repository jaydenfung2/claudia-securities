import type {
  BacktestConfig,
  BacktestResult,
  BacktestStats,
  CurvePoint,
  MonthlyReturnRow,
  PricePoint,
  RebalFreq,
} from "./types";

const TRADING_DAYS_PER_YEAR = 252;

function emptyStats(startDate = "", endDate = ""): BacktestStats {
  return {
    startDate,
    endDate,
    numDays: 0,
    totalReturnPct: 0,
    cagrPct: 0,
    annualizedVolPct: 0,
    sharpe: 0,
    sortino: 0,
    calmar: 0,
    maxDrawdownPct: 0,
    annualizedTurnoverPct: 0,
    winRatePct: 0,
  };
}

function normalizeSeries(pts: readonly PricePoint[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const p of pts) {
    if (p.date && Number.isFinite(p.close) && p.close > 0) {
      map.set(p.date, p.close);
    }
  }
  return map;
}

function shouldRebalance(prevDate: string, currDate: string, freq: RebalFreq): boolean {
  if (freq === "none") return false;
  const py = prevDate.slice(0, 4);
  const cy = currDate.slice(0, 4);
  if (freq === "annual") return cy !== py;
  const pm = Number(prevDate.slice(5, 7));
  const cm = Number(currDate.slice(5, 7));
  if (freq === "quarterly") return cy !== py || Math.floor((cm - 1) / 3) !== Math.floor((pm - 1) / 3);
  return cy !== py || cm !== pm;
}

function mean(vals: readonly number[]): number {
  if (vals.length === 0) return 0;
  let sum = 0;
  for (const v of vals) sum += v;
  return sum / vals.length;
}

function stdSample(vals: readonly number[]): number {
  if (vals.length < 2) return 0;
  const m = mean(vals);
  let ss = 0;
  for (const v of vals) ss += (v - m) * (v - m);
  return Math.sqrt(ss / (vals.length - 1));
}

function equalWeights(n: number): number[] {
  if (n <= 0) return [];
  const w = 1 / n;
  return Array.from({ length: n }, () => w);
}

function normalizeWeights(raw: readonly number[]): number[] {
  let total = 0;
  for (const v of raw) {
    if (Number.isFinite(v) && v > 0) total += v;
  }
  if (total <= 0) return equalWeights(raw.length);
  return raw.map((v) => (Number.isFinite(v) && v > 0 ? v / total : 0));
}

function computeTargetWeights(
  idx: number,
  symbols: readonly string[],
  prices: readonly number[][],
  assetReturns: readonly number[][],
  benchReturns: readonly number[],
  config: BacktestConfig,
): number[] {
  const n = symbols.length;
  if (n === 0) return [];

  if (config.mode === "equal_weight") {
    return equalWeights(n);
  }

  if (config.mode === "static_weights") {
    const raw = symbols.map((sym) => {
      const w = config.weights?.[sym];
      return w !== undefined && Number.isFinite(w) && w > 0 ? w : 0;
    });
    return normalizeWeights(raw);
  }

  if (config.mode === "inverse_vol") {
    const win = Math.max(5, Math.floor(config.volWindow ?? 60));
    if (idx < 2) return equalWeights(n);
    const start = Math.max(0, idx - win);
    const invVols = assetReturns.map((series) => {
      const slice = series.slice(start, idx);
      const vol = stdSample(slice);
      return vol > 1e-12 ? 1 / vol : 0;
    });
    return normalizeWeights(invVols);
  }

  if (config.mode === "momentum_top_n") {
    const lb = Math.max(2, Math.floor(config.lookbackDays ?? 126));
    const topN = Math.max(1, Math.min(n, Math.floor(config.topN ?? Math.ceil(n / 2))));
    const baseIdx = Math.max(0, idx - lb);
    if (baseIdx === idx) return equalWeights(n);
    const scored = symbols.map((_, i) => {
      const pNow = prices[i]?.[idx] ?? 0;
      const pThen = prices[i]?.[baseIdx] ?? 0;
      const ret = pThen > 0 ? pNow / pThen - 1 : -Infinity;
      return { i, ret };
    });
    scored.sort((a, b) => b.ret - a.ret || a.i - b.i);
    const out = Array.from({ length: n }, () => 0);
    const w = 1 / topN;
    for (let k = 0; k < topN; k++) {
      const pick = scored[k];
      if (pick) out[pick.i] = w;
    }
    return out;
  }

  if (config.mode === "low_beta") {
    const win = Math.max(10, Math.floor(config.volWindow ?? config.lookbackDays ?? 126));
    const topN = Math.max(1, Math.min(n, Math.floor(config.topN ?? Math.ceil(n / 2))));
    if (idx < 5 || benchReturns.length === 0) return equalWeights(n);
    const start = Math.max(0, idx - win);
    const bSlice = benchReturns.slice(start, idx);
    const bMean = mean(bSlice);
    let bVar = 0;
    for (const br of bSlice) bVar += (br - bMean) * (br - bMean);
    if (bVar <= 1e-12) return equalWeights(n);

    const betas = symbols.map((_, i) => {
      const aSlice = assetReturns[i]?.slice(start, idx) ?? [];
      const aMean = mean(aSlice);
      let cov = 0;
      const len = Math.min(aSlice.length, bSlice.length);
      for (let t = 0; t < len; t++) {
        cov += ((aSlice[t] ?? 0) - aMean) * ((bSlice[t] ?? 0) - bMean);
      }
      return { i, beta: cov / bVar };
    });
    betas.sort((a, b) => a.beta - b.beta || a.i - b.i);
    const out = Array.from({ length: n }, () => 0);
    const w = 1 / topN;
    for (let k = 0; k < topN; k++) {
      const pick = betas[k];
      if (pick) out[pick.i] = w;
    }
    return out;
  }

  // ma_trend_filter: hold equal-weight slice only for assets closing above their moving average; rest sits in cash.
  const maWin = Math.max(2, Math.floor(config.maWindow ?? 200));
  const sliceLen = Math.min(idx + 1, maWin);
  const start = idx + 1 - sliceLen;
  const w = 1 / n;
  return symbols.map((_, i) => {
    const pArr = prices[i];
    if (!pArr) return 0;
    const curr = pArr[idx] ?? 0;
    if (sliceLen < 2) return w;
    let sum = 0;
    for (let t = start; t <= idx; t++) sum += pArr[t] ?? 0;
    const ma = sum / sliceLen;
    return curr >= ma ? w : 0;
  });
}

function computeStatsFromSlice(
  dates: readonly string[],
  dailyReturns: readonly number[],
  totalOneWayTurnover: number,
  riskFreeRatePct: number,
): BacktestStats {
  const startDate = dates[0] ?? "";
  const endDate = dates[dates.length - 1] ?? "";
  const numDays = dailyReturns.length;
  if (numDays === 0) return emptyStats(startDate, endDate);

  let equity = 1;
  let peak = 1;
  let maxDd = 0;
  let wins = 0;
  for (const r of dailyReturns) {
    equity *= 1 + r;
    if (equity > peak) peak = equity;
    const dd = peak > 0 ? (equity / peak - 1) * 100 : 0;
    if (dd < maxDd) maxDd = dd;
    if (r > 0) wins++;
  }

  const years = numDays / TRADING_DAYS_PER_YEAR;
  const totalReturnPct = (equity - 1) * 100;
  const cagrPct = years > 0 && equity > 0 ? (equity ** (1 / years) - 1) * 100 : -100;

  const rfDaily = riskFreeRatePct / 100 / TRADING_DAYS_PER_YEAR;
  const excess = dailyReturns.map((r) => r - rfDaily);
  const dailyMean = mean(excess);
  const dailyVol = stdSample(dailyReturns);
  const annualizedVolPct = dailyVol * Math.sqrt(TRADING_DAYS_PER_YEAR) * 100;
  const sharpe = dailyVol > 1e-12 ? (dailyMean / dailyVol) * Math.sqrt(TRADING_DAYS_PER_YEAR) : 0;

  let downSumSq = 0;
  for (const e of excess) {
    if (e < 0) downSumSq += e * e;
  }
  const downDev = Math.sqrt(downSumSq / numDays);
  const sortino = downDev > 1e-12 ? (dailyMean / downDev) * Math.sqrt(TRADING_DAYS_PER_YEAR) : 0;

  const absDd = Math.abs(maxDd);
  const calmar = absDd > 1e-9 ? cagrPct / absDd : 0;
  const annualizedTurnoverPct = years > 0 ? (totalOneWayTurnover / years) * 100 : 0;
  const winRatePct = (wins / numDays) * 100;

  return {
    startDate,
    endDate,
    numDays,
    totalReturnPct,
    cagrPct,
    annualizedVolPct,
    sharpe,
    sortino,
    calmar,
    maxDrawdownPct: maxDd,
    annualizedTurnoverPct,
    winRatePct,
  };
}

function buildDrawdownCurve(equityCurve: readonly CurvePoint[]): CurvePoint[] {
  let peak = -Infinity;
  return equityCurve.map((p) => {
    if (p.value > peak) peak = p.value;
    const dd = peak > 0 ? (p.value / peak - 1) * 100 : 0;
    return { date: p.date, value: dd };
  });
}

function buildMonthlyReturns(equityCurve: readonly CurvePoint[]): MonthlyReturnRow[] {
  if (equityCurve.length < 2) return [];
  const monthEndEquity = new Map<string, number>();
  for (const p of equityCurve) {
    monthEndEquity.set(p.date.slice(0, 7), p.value);
  }
  const ymKeys = [...monthEndEquity.keys()].sort();
  if (ymKeys.length === 0) return [];

  const firstPoint = equityCurve[0];
  let prevEq = firstPoint ? firstPoint.value : 100;
  const byYear = new Map<number, (number | null)[]>();

  for (const ym of ymKeys) {
    const eq = monthEndEquity.get(ym) ?? prevEq;
    const year = Number(ym.slice(0, 4));
    const monthIdx = Number(ym.slice(5, 7)) - 1;
    let arr = byYear.get(year);
    if (!arr) {
      arr = Array.from({ length: 12 }, () => null);
      byYear.set(year, arr);
    }
    if (prevEq > 0 && monthIdx >= 0 && monthIdx < 12) {
      arr[monthIdx] = (eq / prevEq - 1) * 100;
    }
    prevEq = eq;
  }

  return [...byYear.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([year, months]) => {
      let comp = 1;
      let hasAny = false;
      for (const m of months) {
        if (m !== null) {
          comp *= 1 + m / 100;
          hasAny = true;
        }
      }
      return {
        year,
        months,
        ytd: hasAny ? (comp - 1) * 100 : null,
      };
    });
}

export function runBacktest(
  priceSeriesBySymbol: Record<string, PricePoint[]>,
  benchSeries: PricePoint[],
  config: BacktestConfig,
): BacktestResult {
  const requested = [...new Set(config.symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  const symbolMaps = requested
    .map((sym) => ({ sym, map: normalizeSeries(priceSeriesBySymbol[sym] ?? []) }))
    .filter((entry) => entry.map.size >= 2);

  if (symbolMaps.length === 0) {
    const empty = emptyStats();
    return {
      equityCurve: [],
      benchmarkCurve: [],
      drawdownCurve: [],
      monthlyReturns: [],
      stats: empty,
      benchmarkStats: empty,
      inSample: empty,
      outOfSample: empty,
      rebalanceCount: 0,
      finalWeights: {},
      symbolsUsed: [],
    };
  }

  // Intersect dates across active symbols so every step has valid closes.
  const baseDates = [...symbolMaps[0]!.map.keys()].sort();
  const commonDates = baseDates.filter((d) => {
    if (config.startDate && d < config.startDate) return false;
    if (config.endDate && d > config.endDate) return false;
    return symbolMaps.every((entry) => entry.map.has(d));
  });

  if (commonDates.length < 2) {
    const empty = emptyStats();
    return {
      equityCurve: [],
      benchmarkCurve: [],
      drawdownCurve: [],
      monthlyReturns: [],
      stats: empty,
      benchmarkStats: empty,
      inSample: empty,
      outOfSample: empty,
      rebalanceCount: 0,
      finalWeights: {},
      symbolsUsed: symbolMaps.map((s) => s.sym),
    };
  }

  const symbolsUsed = symbolMaps.map((s) => s.sym);
  const n = symbolsUsed.length;
  const prices: number[][] = symbolMaps.map((entry) => commonDates.map((d) => entry.map.get(d)!));

  // Build benchmark close series aligned to commonDates with carry-forward fallback.
  const benchMap = normalizeSeries(benchSeries);
  const benchPrices: number[] = [];
  if (benchMap.size > 0) {
    const benchKeys = [...benchMap.keys()].sort();
    let bPtr = 0;
    let lastKnown = benchMap.get(benchKeys[0]!) ?? 100;
    for (const d of commonDates) {
      while (bPtr < benchKeys.length && (benchKeys[bPtr] ?? "") <= d) {
        const v = benchMap.get(benchKeys[bPtr]!);
        if (v !== undefined) lastKnown = v;
        bPtr++;
      }
      benchPrices.push(lastKnown);
    }
  } else {
    // Fallback benchmark: equal-weight buy-and-hold of the first symbol or basket average.
    for (let t = 0; t < commonDates.length; t++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += prices[i]![t]! / prices[i]![0]!;
      benchPrices.push((sum / n) * 100);
    }
  }

  // Daily returns arrays of length T - 1 (aligned so index k is return from day k to day k + 1).
  const numRet = commonDates.length - 1;
  const assetReturns: number[][] = prices.map((arr) => {
    const r: number[] = [];
    for (let t = 0; t < numRet; t++) {
      r.push(arr[t + 1]! / arr[t]! - 1);
    }
    return r;
  });
  const benchReturns: number[] = [];
  for (let t = 0; t < numRet; t++) {
    benchReturns.push(benchPrices[t + 1]! / benchPrices[t]! - 1);
  }

  const costRate = Math.max(0, (config.commissionBps + config.slippageBps) / 10_000);
  const rfPct = config.riskFreeRatePct ?? 0;

  let weights = computeTargetWeights(0, symbolsUsed, prices, assetReturns, benchReturns, config);
  let equity = 100;
  let benchEquity = 100;
  let rebalanceCount = 1;
  let totalOneWayTurnover = 0;
  const dailyTurnover: number[] = [];

  // Apply initial entry cost (from 100% cash into initial weights).
  const entryTraded = weights.reduce((acc, w) => acc + Math.abs(w), 0);
  equity *= Math.max(0, 1 - entryTraded * costRate);

  const equityCurve: CurvePoint[] = [{ date: commonDates[0]!, value: 100 }];
  const benchmarkCurve: CurvePoint[] = [{ date: commonDates[0]!, value: 100 }];
  const portReturns: number[] = [];

  // Rebase equityCurve[0] to exact 100 while preserving entry cost drag on step 1.
  const entryScale = equity / 100;
  equity = 100;

  for (let t = 0; t < numRet; t++) {
    const prevDate = commonDates[t]!;
    const currDate = commonDates[t + 1]!;

    // Realize asset returns over [t, t+1].
    let grossRet = 0;
    const grown: number[] = [];
    let investedAfter = 0;
    for (let i = 0; i < n; i++) {
      const ar = assetReturns[i]![t]!;
      const w = weights[i]!;
      grossRet += w * ar;
      const g = w * (1 + ar);
      grown.push(g);
      investedAfter += g;
    }
    const cashAfter = Math.max(0, 1 - weights.reduce((a, b) => a + b, 0));
    const portValueAfter = investedAfter + cashAfter;
    const drifted = portValueAfter > 0 ? grown.map((g) => g / portValueAfter) : equalWeights(n);

    let stepCost = 0;
    let stepOneWay = 0;
    if (shouldRebalance(prevDate, currDate, config.freq)) {
      const target = computeTargetWeights(t + 1, symbolsUsed, prices, assetReturns, benchReturns, config);
      let traded = 0;
      for (let i = 0; i < n; i++) {
        traded += Math.abs(target[i]! - drifted[i]!);
      }
      stepCost = traded * costRate;
      stepOneWay = traded * 0.5;
      totalOneWayTurnover += stepOneWay;
      weights = target;
      rebalanceCount++;
    } else {
      weights = drifted;
    }
    dailyTurnover.push(stepOneWay);

    const netFactor = t === 0 ? entryScale * (1 + grossRet) * Math.max(0, 1 - stepCost) : (1 + grossRet) * Math.max(0, 1 - stepCost);
    const netRet = netFactor - 1;
    portReturns.push(netRet);
    equity *= netFactor;
    benchEquity *= 1 + benchReturns[t]!;

    equityCurve.push({ date: currDate, value: equity });
    benchmarkCurve.push({ date: currDate, value: benchEquity });
  }

  const drawdownCurve = buildDrawdownCurve(equityCurve);
  const monthlyReturns = buildMonthlyReturns(equityCurve);

  const stats = computeStatsFromSlice(commonDates, portReturns, totalOneWayTurnover, rfPct);
  const benchmarkStats = computeStatsFromSlice(commonDates, benchReturns, 0, rfPct);

  // 70/30 In-Sample vs Out-of-Sample split.
  const splitIdx = Math.max(1, Math.min(numRet, Math.floor(numRet * 0.7)));
  const isTurnover = dailyTurnover.slice(0, splitIdx).reduce((a, b) => a + b, 0);
  const oosTurnover = dailyTurnover.slice(splitIdx).reduce((a, b) => a + b, 0);

  const inSample = computeStatsFromSlice(commonDates.slice(0, splitIdx + 1), portReturns.slice(0, splitIdx), isTurnover, rfPct);
  const outOfSample = computeStatsFromSlice(commonDates.slice(splitIdx), portReturns.slice(splitIdx), oosTurnover, rfPct);

  const finalWeights: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    finalWeights[symbolsUsed[i]!] = weights[i]!;
  }

  return {
    equityCurve,
    benchmarkCurve,
    drawdownCurve,
    monthlyReturns,
    stats,
    benchmarkStats,
    inSample,
    outOfSample,
    rebalanceCount,
    finalWeights,
    symbolsUsed,
  };
}
