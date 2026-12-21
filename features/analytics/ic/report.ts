import type { MeetingItem } from "../meet/types";
import { computeLiquidity, computePortfolioRisk, evaluateLimits } from "../risk/riskMath";
import type { LimitMetrics, RiskLimitMetric } from "../risk/types";
import type { RiskDataResult } from "../risk/useRiskData";

const metricNames: Record<RiskLimitMetric, string> = {
  max_weight_pct: "Largest absolute weight",
  var_95_pct: "1-day historical VaR (95%)",
  max_drawdown_pct: "Maximum drawdown",
  gross_exposure_pct: "Gross exposure",
  days_to_liquidate: "Liquidation at 10% ADV",
};

type Inputs = Pick<RiskDataResult, "positions" | "navGbp" | "returnSeries" | "adv20BySymbol" | "limits" | "unpricedCount">;

export function committeeRisk(data: Inputs, incompletePrices: boolean) {
  const { positions, navGbp, returnSeries, adv20BySymbol, limits } = data;
  const summary = computePortfolioRisk(positions, returnSeries, 95, navGbp);
  const complete = !incompletePrices && data.unpricedCount === 0 && positions.length > 0 && navGbp > 0;
  const historical = complete && summary.observations >= 2 &&
    positions.every((p) => (returnSeries[p.symbol]?.length ?? 0) >= 3);
  const liquidity = computeLiquidity(positions, adv20BySymbol, navGbp);
  const metrics: LimitMetrics = {
    max_weight_pct: complete ? summary.maxWeightPct : null,
    gross_exposure_pct: complete ? summary.grossExposurePct : null,
    var_95_pct: historical ? summary.historical1d.varPct : null,
    max_drawdown_pct: historical ? summary.maxDrawdownPct : null,
    days_to_liquidate: data.unpricedCount === 0 && liquidity.length > 0 && liquidity.every((r) => r.daysAt10PctAdv !== null)
      ? Math.max(...liquidity.map((r) => r.daysAt10PctAdv!)) : null,
  };
  const exceptions = evaluateLimits(limits, metrics);
  const rows = limits.filter((l) => l.active).map((limit) => {
    const actual = metrics[limit.metric];
    const status = !Number.isFinite(actual) ? "Unavailable"
      : exceptions.some((e) => e.limitId === limit.limitId)
        ? limit.severity === "warn" ? "Warning" : "Breach"
        : "Within limit";
    return { ...limit, metricName: metricNames[limit.metric], actual, status };
  });
  const holdings = complete ? positions.map(p => ({ name: p.symbol, value: 100 * p.marketValueGbp / navGbp }))
    .sort((a,b) => Math.abs(b.value) - Math.abs(a.value)).slice(0,5) : [];
  const { grossExposurePct: gross, netExposurePct: net } = summary;
  const exposure = [
    { name: "Long", value: (gross + net) / 2 }, { name: "Short", value: (net - gross) / 2 },
    { name: "Gross", value: gross }, { name: "Net", value: net },
  ];
  return { summary, rows, complete, exceptions, holdings, exposure };
}

export function escalations(items: MeetingItem[]) {
  return items.filter((item) => item.status === "escalated" && !item.icResult).sort((a, b) => b.date.localeCompare(a.date));
}

export type Bar = { name: string; value: number };
export type RiskRow = ReturnType<typeof committeeRisk>["rows"][number];

export function limitValues(row: RiskRow) {
  const unit = row.metric === "days_to_liquidate" ? "d" : "%";
  return {
    threshold: row.threshold + unit,
    actual: row.actual === null ? "-" : row.actual.toFixed(2) + unit,
    used: row.actual !== null && row.threshold > 0 ? Math.min(100, Math.abs(row.actual) * 100 / row.threshold) : null,
  };
}
