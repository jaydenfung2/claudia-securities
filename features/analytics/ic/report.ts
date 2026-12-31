import type { MeetingItem } from "../meet/types";
import { computeLiquidity, computePortfolioRisk, evaluateLimits } from "../risk/riskMath";
import {
  partitionRiskLimits,
  RISK_LIMIT_METRICS,
  type ActualPerformanceRisk,
  type CurrentFactorSnapshot,
  type LimitMetrics,
  type PortfolioStructureMetrics,
} from "../risk/types";
import type { RiskDataResult } from "../risk/useRiskData";

type Inputs = Pick<
  RiskDataResult,
  "positions" | "navGbp" | "returnSeries" | "adv20BySymbol" | "limits" | "unpricedCount"
> & {
  actualRisk?: ActualPerformanceRisk;
  factorSnapshot?: CurrentFactorSnapshot | null;
  structure?: PortfolioStructureMetrics;
};

export function committeeRisk(data: Inputs, incompletePrices: boolean) {
  const { positions, navGbp, returnSeries, adv20BySymbol, limits, actualRisk, factorSnapshot, structure } = data;
  const summary = computePortfolioRisk(positions, returnSeries, 95, navGbp);
  const complete = !incompletePrices && data.unpricedCount === 0 && positions.length > 0 && navGbp > 0;
  const historical = complete && summary.observations >= 2 &&
    positions.every((p) => (returnSeries[p.symbol]?.length ?? 0) >= 3);
  const liquidity = computeLiquidity(positions, adv20BySymbol, navGbp);
  const metrics: LimitMetrics = {
    max_weight_pct: complete ? summary.maxWeightPct : null,
    gross_exposure_pct: complete ? summary.grossExposurePct : null,
    var_95_pct: historical ? summary.historical1d95.varPct : null,
    max_drawdown_pct: historical ? summary.maxDrawdownPct : null,
    days_to_liquidate: data.unpricedCount === 0 && liquidity.length > 0 && liquidity.every((r) => r.daysAt10PctAdv !== null)
      ? Math.max(...liquidity.map((r) => r.daysAt10PctAdv!)) : null,
    actual_drawdown_pct: complete && actualRisk?.currentDrawdownPct !== null && actualRisk?.currentDrawdownPct !== undefined
      ? actualRisk.currentDrawdownPct : null,
    actual_max_drawdown_pct: complete && actualRisk?.maxDrawdownPct !== null && actualRisk?.maxDrawdownPct !== undefined
      ? actualRisk.maxDrawdownPct : null,
    actual_vol_pct: complete && actualRisk?.annualVolPct !== null && actualRisk?.annualVolPct !== undefined
      ? actualRisk.annualVolPct : null,
    min_sharpe: complete && actualRisk?.sharpe !== null && actualRisk?.sharpe !== undefined
      ? actualRisk.sharpe : null,
    min_alpha_pct: complete && actualRisk?.alphaAnnPct !== null && actualRisk?.alphaAnnPct !== undefined
      ? actualRisk.alphaAnnPct : null,
    net_exposure_abs_pct: complete
      ? (structure?.netExposureAbsPct ?? Math.abs(summary.netExposurePct)) : null,
    short_exposure_pct: complete
      ? (structure?.shortExposurePct ?? (navGbp > 0 ? (Math.max(0, summary.grossExposureGbp - summary.netExposureGbp) / 2 / navGbp) * 100 : 0)) : null,
    top5_concentration_pct: complete
      ? (structure?.top5ConcentrationPct ?? null) : null,
    min_cash_pct: complete
      ? (structure?.cashPct ?? null) : null,
    market_beta_abs: complete && factorSnapshot
      ? Math.abs(factorSnapshot.marketBeta) : null,
  };
  const exceptions = evaluateLimits(limits, metrics);
  const rows = limits.filter((l) => l.active).map((limit) => {
    const meta = RISK_LIMIT_METRICS[limit.metric];
    const actual = metrics[limit.metric] ?? null;
    const status = actual === null || !Number.isFinite(actual) ? "Unavailable"
      : exceptions.some((e) => e.limitId === limit.limitId)
        ? limit.severity === "warn" ? "Warning" : "Breach"
        : "Within limit";
    return { ...limit, metricName: meta.label, category: meta.category, scope: meta.scope, direction: meta.direction, unit: meta.unit, actual, status };
  });
  const { actual: actualRows, testing: testingRows } = partitionRiskLimits(rows);
  const { actual: actualExceptions, testing: testingExceptions } = partitionRiskLimits(exceptions);
  const holdings = complete ? positions.map(p => ({ name: p.symbol, value: 100 * p.marketValueGbp / navGbp }))
    .sort((a,b) => Math.abs(b.value) - Math.abs(a.value)).slice(0,5) : [];
  const { grossExposurePct: gross, netExposurePct: net } = summary;
  const exposure: Bar[] = [
    { name: "Long", value: (gross + net) / 2 },
    { name: "Short", value: (net - gross) / 2 },
    { name: "Gross", value: gross },
    { name: "Net", value: net },
    ...(structure ? [{ name: "Cash", value: structure.cashPct }] : []),
  ];
  return { summary, metrics, rows, actualRows, testingRows, complete, exceptions, actualExceptions, testingExceptions, holdings, exposure };
}

export function escalations(items: MeetingItem[]) {
  return items.filter((item) => item.status === "escalated" && !item.icResult).sort((a, b) => b.date.localeCompare(a.date));
}

export type Bar = { name: string; value: number };
export type RiskRow = ReturnType<typeof committeeRisk>["rows"][number];

export function limitValues(row: RiskRow) {
  const unit = row.unit;
  const op = row.direction === "min" ? ">=" : "<=";
  const threshold = `${op} ${row.threshold.toFixed(2)}${unit}`;
  const actual = row.actual === null ? "-" : `${row.actual.toFixed(2)}${unit}`;
  let used: number | null = null;
  if (row.actual !== null && Number.isFinite(row.actual)) {
    if (row.direction === "min") {
      // Floor limit: 100% means at/below threshold (breached or right at floor), lower is better headroom.
      if (row.actual < row.threshold) used = 100;
      else if (row.threshold > 0) used = Math.min(100, (row.threshold / row.actual) * 100);
      else used = 0;
    } else if (row.threshold > 0) {
      used = Math.min(100, (Math.abs(row.actual) * 100) / row.threshold);
    }
  }
  return {
    threshold,
    actual,
    rawThreshold: `${row.threshold}${unit}`,
    used,
  };
}
