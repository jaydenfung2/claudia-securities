import type { AlertRule, EvalSnapshot } from "./types";

export interface AlertEvalResult {
  triggered: boolean;
  message: string;
  value: number;
}

export interface TriggeredAlert {
  ruleId: string;
  symbol: string | null;
  message: string;
  value: number;
}

function isFiniteNum(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isInCooldown(lastTriggeredIso: string | null, nowIso: string, cooldownMins: number): boolean {
  if (!lastTriggeredIso || cooldownMins <= 0) return false;
  const lastMs = Date.parse(lastTriggeredIso);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(lastMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - lastMs < cooldownMins * 60_000;
}

function fmtNum(n: number, decimals = 2): string {
  return n.toFixed(decimals);
}

function subject(rule: AlertRule, snap: EvalSnapshot): string {
  return rule.symbol ?? snap.symbol ?? "Portfolio";
}

/**
 * Evaluates a single alert rule against a snapshot with cooldown deduplication.
 * Returns null when the rule is inactive, still in cooldown, missing the required
 * snapshot metric, or when the trigger condition is not met.
 */
export function evaluateAlertRule(
  rule: AlertRule,
  snap: EvalSnapshot,
  lastTriggeredIso: string | null,
  nowIso: string,
): AlertEvalResult | null {
  if (!rule.active) return null;
  if (isInCooldown(lastTriggeredIso, nowIso, rule.cooldownMins)) return null;

  const label = subject(rule, snap);

  switch (rule.kind) {
    case "price_above": {
      if (!isFiniteNum(snap.price)) return null;
      if (snap.price >= rule.threshold) {
        return {
          triggered: true,
          message: `${label} price ${fmtNum(snap.price)} reached/above ${fmtNum(rule.threshold)}`,
          value: snap.price,
        };
      }
      return null;
    }

    case "price_below": {
      if (!isFiniteNum(snap.price)) return null;
      if (snap.price <= rule.threshold) {
        return {
          triggered: true,
          message: `${label} price ${fmtNum(snap.price)} fell to/below ${fmtNum(rule.threshold)}`,
          value: snap.price,
        };
      }
      return null;
    }

    case "pct_move_abs": {
      if (!isFiniteNum(snap.price) || !isFiniteNum(snap.previousClose) || snap.previousClose <= 0) {
        return null;
      }
      const pctMove = ((snap.price - snap.previousClose) / snap.previousClose) * 100;
      if (Math.abs(pctMove) >= rule.threshold) {
        const sign = pctMove >= 0 ? "+" : "";
        return {
          triggered: true,
          message: `${label} moved ${sign}${fmtNum(pctMove)}% (threshold ${fmtNum(rule.threshold)}%)`,
          value: pctMove,
        };
      }
      return null;
    }

    case "high_52w": {
      if (!isFiniteNum(snap.price) || !isFiniteNum(snap.week52High) || snap.week52High <= 0) {
        return null;
      }
      const floor = snap.week52High * (1 - rule.threshold / 100);
      if (snap.price >= floor) {
        const tag = rule.threshold === 0 ? "52W high" : `within ${fmtNum(rule.threshold)}% of 52W high`;
        return {
          triggered: true,
          message: `${label} price ${fmtNum(snap.price)} at ${tag} (${fmtNum(snap.week52High)})`,
          value: snap.price,
        };
      }
      return null;
    }

    case "low_52w": {
      if (!isFiniteNum(snap.price) || !isFiniteNum(snap.week52Low) || snap.week52Low <= 0) {
        return null;
      }
      const ceiling = snap.week52Low * (1 + rule.threshold / 100);
      if (snap.price <= ceiling) {
        const tag = rule.threshold === 0 ? "52W low" : `within ${fmtNum(rule.threshold)}% of 52W low`;
        return {
          triggered: true,
          message: `${label} price ${fmtNum(snap.price)} at ${tag} (${fmtNum(snap.week52Low)})`,
          value: snap.price,
        };
      }
      return null;
    }

    case "weight_above": {
      if (!isFiniteNum(snap.weightPct)) return null;
      if (snap.weightPct >= rule.threshold) {
        return {
          triggered: true,
          message: `${label} weight ${fmtNum(snap.weightPct)}% at/above ${fmtNum(rule.threshold)}%`,
          value: snap.weightPct,
        };
      }
      return null;
    }

    case "drawdown_below": {
      if (!isFiniteNum(snap.drawdownPct)) return null;
      if (snap.drawdownPct <= rule.threshold) {
        return {
          triggered: true,
          message: `${label} drawdown ${fmtNum(snap.drawdownPct)}% at/below ${fmtNum(rule.threshold)}%`,
          value: snap.drawdownPct,
        };
      }
      return null;
    }

    case "new_filing": {
      if (!isFiniteNum(snap.newFilingCount)) return null;
      const minCount = rule.threshold <= 0 ? 1 : rule.threshold;
      if (snap.newFilingCount >= minCount) {
        return {
          triggered: true,
          message: `${label} has ${snap.newFilingCount} new filing(s) (threshold ${minCount})`,
          value: snap.newFilingCount,
        };
      }
      return null;
    }
  }
}

/**
 * Evaluates all rules against keyed snapshots and returns triggered alerts.
 * Portfolio-wide rules (symbol === null) look up "*" or "PORTFOLIO" in snapsBySymbol.
 */
export function evaluateAllRules(
  rules: AlertRule[],
  snapsBySymbol: Record<string, EvalSnapshot>,
  lastByRuleId: Record<string, string>,
  nowIso: string,
): TriggeredAlert[] {
  const triggered: TriggeredAlert[] = [];

  for (const rule of rules) {
    if (!rule.active) continue;
    const snap = rule.symbol
      ? (snapsBySymbol[rule.symbol.toUpperCase()] ?? snapsBySymbol[rule.symbol])
      : (snapsBySymbol["*"] ?? snapsBySymbol["PORTFOLIO"]);
    if (!snap) continue;

    const lastIso = lastByRuleId[rule.ruleId] ?? null;
    const res = evaluateAlertRule(rule, snap, lastIso, nowIso);
    if (res && res.triggered) {
      triggered.push({
        ruleId: rule.ruleId,
        symbol: rule.symbol,
        message: res.message,
        value: res.value,
      });
    }
  }

  return triggered;
}
