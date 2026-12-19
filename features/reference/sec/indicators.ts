export interface OhlcPoint {
  date: string;
  close: number;
  volume?: number | null;
}

export interface BollingerResult {
  upper: { date: string; value: number }[];
  middle: { date: string; value: number }[];
  lower: { date: string; value: number }[];
}

export interface MacdPoint {
  date: string;
  macd: number;
  signal: number;
  histogram: number;
}

export function ema(values: readonly number[], period: number): (number | null)[] {
  const out: (number | null)[] = Array(values.length).fill(null);
  if (period < 1 || values.length < period) return out;
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i] ?? 0;
  let prev = seed / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = (values[i] ?? prev) * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function bollingerBands(points: readonly OhlcPoint[], period = 20, mult = 2): BollingerResult {
  const upper: { date: string; value: number }[] = [];
  const middle: { date: string; value: number }[] = [];
  const lower: { date: string; value: number }[] = [];
  if (period < 2 || points.length < period) return { upper, middle, lower };

  for (let i = period - 1; i < points.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += points[j]!.close;
    const mean = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = points[j]!.close - mean;
      sq += diff * diff;
    }
    const sd = Math.sqrt(sq / period);
    const date = points[i]!.date;
    middle.push({ date, value: mean });
    upper.push({ date, value: mean + mult * sd });
    lower.push({ date, value: mean - mult * sd });
  }
  return { upper, middle, lower };
}

export function rollingVwap(points: readonly OhlcPoint[], period = 20): { date: string; value: number }[] {
  const out: { date: string; value: number }[] = [];
  if (period < 1 || points.length < period) return out;
  for (let i = period - 1; i < points.length; i++) {
    let pv = 0;
    let vol = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const p = points[j]!;
      const v = p.volume && p.volume > 0 ? p.volume : 1;
      pv += p.close * v;
      vol += v;
    }
    if (vol > 0) out.push({ date: points[i]!.date, value: pv / vol });
  }
  return out;
}

export function rsi(points: readonly OhlcPoint[], period = 14): { date: string; value: number }[] {
  const out: { date: string; value: number }[] = [];
  if (period < 1 || points.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const chg = points[i]!.close - points[i - 1]!.close;
    if (chg > 0) gainSum += chg;
    else lossSum -= chg;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  const calc = (g: number, l: number) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
  out.push({ date: points[period]!.date, value: calc(avgGain, avgLoss) });
  for (let i = period + 1; i < points.length; i++) {
    const chg = points[i]!.close - points[i - 1]!.close;
    const gain = chg > 0 ? chg : 0;
    const loss = chg < 0 ? -chg : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out.push({ date: points[i]!.date, value: calc(avgGain, avgLoss) });
  }
  return out;
}

export function macd(points: readonly OhlcPoint[], fast = 12, slow = 26, signalPeriod = 9): MacdPoint[] {
  const closes = points.map((p) => p.close);
  const fastEma = ema(closes, fast);
  const slowEma = ema(closes, slow);
  const macdSeries: { date: string; value: number }[] = [];
  for (let i = 0; i < points.length; i++) {
    const f = fastEma[i];
    const s = slowEma[i];
    if (f !== null && f !== undefined && s !== null && s !== undefined) {
      macdSeries.push({ date: points[i]!.date, value: f - s });
    }
  }
  const signalEma = ema(
    macdSeries.map((m) => m.value),
    signalPeriod,
  );
  const out: MacdPoint[] = [];
  for (let i = 0; i < macdSeries.length; i++) {
    const sig = signalEma[i];
    if (sig === null || sig === undefined) continue;
    const m = macdSeries[i]!.value;
    out.push({ date: macdSeries[i]!.date, macd: m, signal: sig, histogram: m - sig });
  }
  return out;
}

export function drawdownPct(points: readonly OhlcPoint[]): { date: string; value: number }[] {
  const out: { date: string; value: number }[] = [];
  let peak = -Infinity;
  for (const p of points) {
    if (p.close > peak) peak = p.close;
    if (peak > 0) out.push({ date: p.date, value: ((p.close - peak) / peak) * 100 });
  }
  return out;
}
