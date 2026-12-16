import { describe, expect, it } from "vitest";
import { evaluateStrategy, expiryMetrics, parseCboeChain, parseOccSymbol } from "../cboe";

describe("OPTS Cboe parser & strategy math", () => {
  it("parses OCC symbols and computes expiry metrics", () => {
    expect(parseOccSymbol("NVDA261218C00150000")).toEqual({ expiry: "2026-12-18", kind: "call", strike: 150 });
    expect(parseOccSymbol("SPY270115P00550500")).toEqual({ expiry: "2027-01-15", kind: "put", strike: 550.5 });

    const chain = parseCboeChain("NVDA", {
      timestamp: "2026-12-16 15:00:00",
      data: {
        current_price: 150,
        options: [
          { option: "NVDA261218C00150000", bid: 4.8, ask: 5.2, volume: 1000, open_interest: 5000, iv: 0.48, delta: 0.52 },
          { option: "NVDA261218P00150000", bid: 4.6, ask: 5.0, volume: 800, open_interest: 4000, iv: 0.5, delta: -0.48 },
        ],
      },
    });
    expect(chain.expiries).toEqual(["2026-12-18"]);
    const m = expiryMetrics(chain, "2026-12-18", Date.parse("2026-12-10T00:00:00Z"));
    expect(m.atmStrike).toBe(150);
    expect(m.atmIv).toBeCloseTo(0.49);
    expect(m.putCallVol).toBeCloseTo(0.8);
    expect(m.maxPain).toBe(150);
  });

  it("evaluates multi-leg bull call spread payoff", () => {
    const out = evaluateStrategy(
      [
        { side: "buy", kind: "call", strike: 100, qty: 1, premium: 5, iv: 0.3 },
        { side: "sell", kind: "call", strike: 110, qty: 1, premium: 2, iv: 0.3 },
      ],
      100,
      30,
    );
    expect(out.netDebit).toBeCloseTo(300);
    expect(out.minPnl).toBeCloseTo(-300);
    expect(out.maxPnl).toBeCloseTo(700);
  });
});
