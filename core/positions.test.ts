import { describe, expect, it } from "vitest";
import { derivePositions, effectiveTrades, type Side, type TradeInput, type TradeStatus } from "./positions";

let n = 0;
function t(
  side: Side,
  quantity: string,
  price: string,
  extra: Partial<TradeInput> & { fees?: string; status?: TradeStatus } = {},
): TradeInput {
  n += 1;
  return {
    tradeId: `t${String(n).padStart(3, "0")}`,
    securityId: "S1",
    side,
    quantity,
    price,
    tradeDate: "2026-01-01",
    status: "booked",
    ...extra,
  };
}
const one = (trades: TradeInput[]) => {
  const out = derivePositions(trades);
  expect(out).toHaveLength(1);
  return out[0]!;
};

describe("long positions", () => {
  it("buy then sell everything: closed, quantity 0, realised kept, fees expensed", () => {
    const p = one([t("buy", "100", "10", { fees: "1" }), t("sell", "100", "12", { fees: "1" })]);
    expect(p).toEqual({ securityId: "S1", quantity: "0", avgCost: "0", realisedPnl: "198" });
  });

  it("averages adds and keeps the average on a partial close", () => {
    const p = one([t("buy", "100", "10"), t("buy", "100", "12"), t("sell", "50", "13")]);
    expect(p).toEqual({ securityId: "S1", quantity: "150", avgCost: "11", realisedPnl: "100" });
  });

  it("a losing close is negative", () => {
    expect(one([t("buy", "10", "20"), t("sell", "4", "15")]).realisedPnl).toBe("-20");
  });

  it("expenses an opening fee straight into realised P&L, avg cost stays pure price", () => {
    const p = one([t("buy", "10", "5", { fees: "2" })]);
    expect(p).toEqual({ securityId: "S1", quantity: "10", avgCost: "5", realisedPnl: "-2" });
  });

  it("is exact where floating point is not (0.1 + 0.2)", () => {
    const p = one([t("buy", "0.1", "1"), t("buy", "0.2", "1"), t("sell", "0.3", "2")]);
    expect(p).toEqual({ securityId: "S1", quantity: "0", avgCost: "0", realisedPnl: "0.3" });
  });

  it("full close with a non-terminating average realises exactly", () => {
    // cost 3*10 + 4*11 = 74 for 7 shares; selling 7 at 12 = 84.
    const p = one([t("buy", "3", "10"), t("buy", "4", "11"), t("sell", "7", "12")]);
    expect(p.realisedPnl).toBe("10");
    expect(p.quantity).toBe("0");
  });

  it("rounds a partial close of a non-terminating average to 8 places", () => {
    const p = one([t("buy", "3", "10"), t("buy", "4", "11"), t("sell", "1", "12")]);
    expect(p.quantity).toBe("6");
    expect(p.avgCost).toBe("10.57142857");
    expect(p.realisedPnl).toBe("1.42857143");
  });

  it("handles fractional quantities", () => {
    const p = one([t("buy", "0.5", "100.10"), t("buy", "0.25", "102"), t("sell", "0.3", "105")]);
    // cost 50.05 + 25.5 = 75.55 over 0.75; 0.3 closes 30.22; proceeds 31.5.
    expect(p).toEqual({ securityId: "S1", quantity: "0.45", avgCost: "100.73333333", realisedPnl: "1.28" });
  });

  it("keeps a position bought again after closing", () => {
    const p = one([t("buy", "10", "10"), t("sell", "10", "11"), t("buy", "5", "20")]);
    expect(p).toEqual({ securityId: "S1", quantity: "5", avgCost: "20", realisedPnl: "10" });
  });
});

describe("short positions", () => {
  it("short then partial cover then full cover", () => {
    const open = t("short", "100", "50");
    const partial = t("cover", "40", "45");
    expect(one([open, partial])).toEqual({ securityId: "S1", quantity: "-60", avgCost: "50", realisedPnl: "200" });
    const full = t("cover", "60", "55");
    expect(one([open, partial, full])).toEqual({ securityId: "S1", quantity: "0", avgCost: "0", realisedPnl: "-100" });
  });

  it("averages added shorts by proceeds", () => {
    const p = one([t("short", "10", "10"), t("short", "10", "20")]);
    expect(p).toMatchObject({ quantity: "-20", avgCost: "15", realisedPnl: "0" });
  });

  it("a sell with no long position opens a short (broker-style netting)", () => {
    expect(one([t("sell", "5", "10")])).toMatchObject({ quantity: "-5", avgCost: "10" });
  });

  it("cover fees reduce realised P&L", () => {
    const p = one([t("short", "10", "10", { fees: "1" }), t("cover", "10", "9", { fees: "1" })]);
    expect(p.realisedPnl).toBe("8");
  });
});

describe("flipping through zero", () => {
  it("long to short, then short to long", () => {
    const a = t("buy", "100", "10");
    const b = t("sell", "150", "12", { fees: "3" });
    expect(one([a, b])).toEqual({ securityId: "S1", quantity: "-50", avgCost: "12", realisedPnl: "197" });
    const c = t("buy", "80", "11");
    // covers 50 short at 12 -> +50 realised; opens 30 long at 11.
    expect(one([a, b, c])).toEqual({ securityId: "S1", quantity: "30", avgCost: "11", realisedPnl: "247" });
  });

  it("an exact close does not flip", () => {
    expect(one([t("buy", "10", "1"), t("sell", "10", "1")]).quantity).toBe("0");
  });
});

describe("amended and cancelled trades", () => {
  it("ignores cancelled trades entirely, including their fees", () => {
    expect(derivePositions([t("buy", "10", "10", { status: "cancelled", fees: "9" })])).toEqual([]);
    const p = one([t("buy", "10", "10"), t("buy", "1000", "1", { status: "cancelled" })]);
    expect(p).toMatchObject({ quantity: "10", avgCost: "10" });
  });

  it("a trade superseded by a booked trade is excluded", () => {
    const old = t("buy", "100", "10", { status: "amended", tradeId: "A" });
    const fix = t("buy", "100", "11", { supersedes: "A", tradeId: "B" });
    expect(one([old, fix])).toMatchObject({ quantity: "100", avgCost: "11" });
  });

  it("excludes a superseded trade even if still marked booked", () => {
    const old = t("buy", "100", "10", { tradeId: "A" });
    const fix = t("buy", "50", "11", { supersedes: "A", tradeId: "B" });
    expect(one([old, fix])).toMatchObject({ quantity: "50", avgCost: "11" });
  });

  it("follows chains of amendments", () => {
    const a = t("buy", "100", "10", { status: "amended", tradeId: "A" });
    const b = t("buy", "100", "11", { status: "amended", supersedes: "A", tradeId: "B" });
    const c = t("buy", "100", "12", { supersedes: "B", tradeId: "C" });
    expect(one([a, b, c])).toMatchObject({ quantity: "100", avgCost: "12" });
  });

  it("a cancelled amendment hides nothing: the booked original still counts", () => {
    const orig = t("buy", "100", "10", { tradeId: "A" });
    const cancelledFix = t("buy", "100", "11", { status: "cancelled", supersedes: "A", tradeId: "B" });
    expect(one([orig, cancelledFix])).toMatchObject({ quantity: "100", avgCost: "10" });
  });

  it("an amendment can move a trade across the position (sell amended to a bigger sell)", () => {
    const buy = t("buy", "100", "10", { tradeId: "A" });
    const sell = t("sell", "40", "12", { status: "amended", tradeId: "B" });
    const sell2 = t("sell", "60", "12", { supersedes: "B", tradeId: "C" });
    expect(one([buy, sell, sell2])).toMatchObject({ quantity: "40", realisedPnl: "120" });
  });

  it("effectiveTrades returns only what counts", () => {
    const a = t("buy", "1", "1", { status: "amended", tradeId: "A" });
    const b = t("buy", "1", "1", { supersedes: "A", tradeId: "B" });
    const c = t("buy", "1", "1", { status: "cancelled", tradeId: "C" });
    expect(effectiveTrades([a, b, c]).map((x) => x.tradeId)).toEqual(["B"]);
  });
});

describe("ordering and grouping", () => {
  it("orders by trade date, then created_at, then id, regardless of input order", () => {
    const sell = t("sell", "10", "12", { tradeDate: "2026-02-01" });
    const buy = t("buy", "10", "10", { tradeDate: "2026-01-01" });
    expect(one([sell, buy])).toMatchObject({ quantity: "0", realisedPnl: "20" });

    const a = t("buy", "10", "10", { tradeDate: "2026-01-01", createdAt: "2026-01-01T09:00:00Z" });
    const b = t("sell", "10", "11", { tradeDate: "2026-01-01", createdAt: "2026-01-01T10:00:00Z" });
    expect(one([b, a])).toMatchObject({ quantity: "0", realisedPnl: "10" });
  });

  it("keeps securities apart and returns them sorted by id", () => {
    const out = derivePositions([
      t("buy", "1", "5", { securityId: "B" }),
      t("buy", "2", "6", { securityId: "A" }),
      t("sell", "1", "7", { securityId: "B" }),
    ]);
    expect(out.map((p) => [p.securityId, p.quantity])).toEqual([
      ["A", "2"],
      ["B", "0"],
    ]);
  });

  it("returns nothing for no trades", () => {
    expect(derivePositions([])).toEqual([]);
  });
});

describe("bad input", () => {
  it.each([
    ["zero quantity", t("buy", "0", "1")],
    ["negative quantity", t("buy", "-1", "1")],
    ["negative price", t("buy", "1", "-1")],
    ["negative fees", t("buy", "1", "1", { fees: "-1" })],
    ["text quantity", t("buy", "ten", "1")],
  ])("throws for %s", (_n, trade) => {
    expect(() => derivePositions([trade])).toThrow(RangeError);
  });
});
