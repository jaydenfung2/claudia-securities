import { describe, expect, it } from "vitest";
import type { MeetingItem } from "../../meet/types";
import type { RiskLimit } from "../../risk/types";
import { committeeRisk, escalations } from "../report";

const limit: RiskLimit = {
  limitId: "weight", name: "Single name", metric: "max_weight_pct", active: true,
  threshold: 25, severity: "breach", note: null, createdBy: "pm", createdAt: "", version: 1,
};
const inputs = {
  positions: [
    { symbol: "AAA", currency: "GBP", quantity: 50, marketValueGbp: 500 },
    { symbol: "BBB", currency: "GBP", quantity: -10, marketValueGbp: -100 },
  ],
  unpricedCount: 0,
  navGbp: 1000,
  returnSeries: {},
  adv20BySymbol: { AAA: 100, BBB: 50 },
  limits: [
    limit,
    { ...limit, limitId: "off", active: false },
    { ...limit, limitId: "var", metric: "var_95_pct" as const },
    { ...limit, limitId: "gross", metric: "gross_exposure_pct" as const, threshold: 60 },
    { ...limit, limitId: "liq", metric: "days_to_liquidate" as const, threshold: 4, severity: "warn" as const },
  ],
};

describe("committee report", () => {
  it("uses absolute weights, net shorts and active RISK thresholds", () => {
    const result = committeeRisk(inputs, false);
    expect(result.summary.netExposurePct).toBe(40);
    expect(result.rows.map((r) => [r.limitId, r.actual, r.status])).toEqual([
      ["weight", 50, "Breach"], ["var", null, "Unavailable"],
      ["gross", 60, "Within limit"], ["liq", 5, "Warning"],
    ]);
    expect(result.actualRows.map((r) => r.limitId)).toEqual(["weight", "gross"]);
    expect(result.testingRows.map((r) => r.limitId)).toEqual(["var", "liq"]);
    expect(result.actualRows.length + result.testingRows.length).toBe(result.rows.length);
  });

  it("does not clear checks on partial valuation or missing volume", () => {
    const result = committeeRisk({ ...inputs, adv20BySymbol: { AAA: 100 } }, true);
    expect(result.complete).toBe(false);
    expect(result.rows.every((row) => row.status === "Unavailable")).toBe(true);
  });

  it("excludes weekly trade approvals and sorts escalations by meeting date", () => {
    const item: MeetingItem = {
      id: "1", symbol: null, status: "escalated", date: "2026-01-01", title: "Review exposure cap",
      decision: "Board input", decidedBy: "PM", createdBy: "A", note: "", version: 2,
    };
    const newer = { ...item, id: "2", date: "2026-02-03" };
    expect(escalations([item, { ...item, id: "3", status: "approved" }, newer])).toEqual([newer, item]);
  });
});
