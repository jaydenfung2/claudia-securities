import { describe, expect, it } from "vitest";
import { evaluateAlertRule, evaluateAllRules } from "../alertEngine";
import type { AlertRule } from "../types";

function makeRule(overrides: Partial<AlertRule> = {}): AlertRule {
  return {
    ruleId: "alr_1",
    symbol: "NVDA",
    kind: "price_above",
    threshold: 150,
    cooldownMins: 60,
    active: true,
    note: null,
    createdBy: "JF",
    createdAt: "2026-12-19T10:00:00.000Z",
    version: 1,
    ...overrides,
  };
}

const NOW = "2026-12-19T12:00:00.000Z";

describe("alertEngine", () => {
  it("evaluates price_above and price_below rules", () => {
    const above = makeRule({ kind: "price_above", threshold: 150 });
    expect(evaluateAlertRule(above, { price: 149.99 }, null, NOW)).toBeNull();
    expect(evaluateAlertRule(above, { price: 150.25 }, null, NOW)).toEqual({
      triggered: true,
      message: "NVDA price 150.25 reached/above 150.00",
      value: 150.25,
    });

    const below = makeRule({ kind: "price_below", threshold: 100 });
    expect(evaluateAlertRule(below, { price: 100.5 }, null, NOW)).toBeNull();
    expect(evaluateAlertRule(below, { price: 99.5 }, null, NOW)?.triggered).toBe(true);
  });

  it("evaluates pct_move_abs using previousClose", () => {
    const rule = makeRule({ kind: "pct_move_abs", threshold: 5 });
    expect(evaluateAlertRule(rule, { price: 104, previousClose: 100 }, null, NOW)).toBeNull();
    const down = evaluateAlertRule(rule, { price: 94, previousClose: 100 }, null, NOW);
    expect(down?.triggered).toBe(true);
    expect(down?.value).toBeCloseTo(-6);
    expect(down?.message).toContain("-6.00%");
  });

  it("evaluates high_52w and low_52w proximity and exact breakout", () => {
    const highExact = makeRule({ kind: "high_52w", threshold: 0 });
    expect(evaluateAlertRule(highExact, { price: 199, week52High: 200 }, null, NOW)).toBeNull();
    expect(evaluateAlertRule(highExact, { price: 200, week52High: 200 }, null, NOW)?.triggered).toBe(true);

    const highNear = makeRule({ kind: "high_52w", threshold: 2 });
    expect(evaluateAlertRule(highNear, { price: 195, week52High: 200 }, null, NOW)).toBeNull();
    expect(evaluateAlertRule(highNear, { price: 196, week52High: 200 }, null, NOW)?.triggered).toBe(true);

    const lowNear = makeRule({ kind: "low_52w", threshold: 5 });
    expect(evaluateAlertRule(lowNear, { price: 106, week52Low: 100 }, null, NOW)).toBeNull();
    expect(evaluateAlertRule(lowNear, { price: 105, week52Low: 100 }, null, NOW)?.triggered).toBe(true);
  });

  it("evaluates weight_above, drawdown_below, and new_filing", () => {
    expect(
      evaluateAlertRule(makeRule({ kind: "weight_above", threshold: 10 }), { weightPct: 12.5 }, null, NOW)?.triggered,
    ).toBe(true);
    expect(
      evaluateAlertRule(makeRule({ kind: "weight_above", threshold: 10 }), { weightPct: 9.5 }, null, NOW),
    ).toBeNull();

    expect(
      evaluateAlertRule(makeRule({ kind: "drawdown_below", threshold: -10 }), { drawdownPct: -11 }, null, NOW)
        ?.triggered,
    ).toBe(true);
    expect(
      evaluateAlertRule(makeRule({ kind: "drawdown_below", threshold: -10 }), { drawdownPct: -8 }, null, NOW),
    ).toBeNull();

    expect(
      evaluateAlertRule(makeRule({ kind: "new_filing", threshold: 1 }), { newFilingCount: 2 }, null, NOW)?.triggered,
    ).toBe(true);
    expect(
      evaluateAlertRule(makeRule({ kind: "new_filing", threshold: 1 }), { newFilingCount: 0 }, null, NOW),
    ).toBeNull();
  });

  it("enforces cooldownMins deduplication and skips inactive rules", () => {
    const rule = makeRule({ cooldownMins: 60 });
    expect(evaluateAlertRule(rule, { price: 160 }, "2026-12-19T11:30:00.000Z", NOW)).toBeNull();
    expect(evaluateAlertRule(rule, { price: 160 }, "2026-12-19T11:00:00.000Z", NOW)?.triggered).toBe(true);

    const zeroCooldown = makeRule({ cooldownMins: 0 });
    expect(evaluateAlertRule(zeroCooldown, { price: 160 }, "2026-12-19T11:59:59.000Z", NOW)?.triggered).toBe(true);

    const inactive = makeRule({ active: false });
    expect(evaluateAlertRule(inactive, { price: 160 }, null, NOW)).toBeNull();
  });

  it("evaluateAllRules matches symbols case-insensitively and portfolio rules", () => {
    const rules: AlertRule[] = [
      makeRule({ ruleId: "r1", symbol: "NVDA", kind: "price_above", threshold: 140 }),
      makeRule({ ruleId: "r2", symbol: "NVDA", kind: "price_above", threshold: 140, cooldownMins: 60 }),
      makeRule({ ruleId: "r3", symbol: null, kind: "drawdown_below", threshold: -5 }),
      makeRule({ ruleId: "r4", symbol: "MSFT", kind: "price_below", threshold: 400 }),
    ];

    const out = evaluateAllRules(
      rules,
      {
        NVDA: { symbol: "NVDA", price: 150 },
        "*": { drawdownPct: -7.5 },
        MSFT: { symbol: "MSFT", price: 420 },
      },
      { r2: "2026-12-19T11:45:00.000Z" },
      NOW,
    );

    expect(out.map((t) => t.ruleId)).toEqual(["r1", "r3"]);
  });
});
