import { describe, expect, it } from "vitest";
import { evaluateStrategy, expiryMetrics, pairStraddleRows, parseCboeChain, parseNasdaqChain, parseOccSymbol, solveImpliedVol } from "../cboe";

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

  it("parses Nasdaq option-chain JSON and solves Black-Scholes IV & Greeks", () => {
    const chain = parseNasdaqChain(
      "NVDA",
      {
        data: {
          lastTrade: "LAST TRADE: $120.00 (AS OF DEC 15, 2026)",
          filterlist: {
            fromdate: {
              filter: [
                { label: "January 2027", value: "2027-01-15|2027-01-15" },
                { label: "All", value: "all" },
              ],
            },
          },
          table: {
            rows: [
              { expirygroup: "January 15, 2027" },
              {
                strike: "120.00",
                c_Bid: "6.40",
                c_Ask: "6.80",
                c_Last: "6.60",
                c_Volume: "1200",
                c_Openinterest: "5400",
                p_Bid: "5.90",
                p_Ask: "6.30",
                p_Last: "6.10",
                p_Volume: "900",
                p_Openinterest: "4100",
              },
            ],
          },
        },
      },
      Date.parse("2026-12-16T00:00:00Z"),
    );
    expect(chain.spot).toBeCloseTo(120);
    expect(chain.expiries).toEqual(["2027-01-15"]);
    expect(chain.monthFilters).toHaveLength(1);
    expect(chain.contracts).toHaveLength(2);
    const call = chain.contracts.find((c) => c.kind === "call")!;
    expect(call.iv).not.toBeNull();
    expect(call.iv!).toBeGreaterThan(0.2);
    expect(call.iv!).toBeLessThan(1.0);
    expect(call.delta).toBeGreaterThan(0.45);
    expect(call.delta).toBeLessThan(0.65);

    const iv = solveImpliedVol("call", 6.6, 120, 120, 30 / 365, 0.045);
    expect(iv).not.toBeNull();
    expect(iv!).toBeGreaterThan(0.35);
  });

  it("pairs calls and puts by strike into sorted straddle rows", () => {
    const chain = parseCboeChain("NVDA", {
      data: {
        current_price: 150,
        options: [
          { option: "NVDA270115P00155000", bid: 8.1, ask: 8.4, iv: 0.45 },
          { option: "NVDA270115C00150000", bid: 5.0, ask: 5.2, iv: 0.48 },
          { option: "NVDA270115P00150000", bid: 4.8, ask: 5.0, iv: 0.5 },
        ],
      },
    });
    const rows = pairStraddleRows(chain.contracts);
    expect(rows.map((r) => r.strike)).toEqual([150, 155]);
    expect(rows[0]!.call?.kind).toBe("call");
    expect(rows[0]!.put?.kind).toBe("put");
    expect(rows[1]!.call).toBeNull();
    expect(rows[1]!.put?.strike).toBe(155);
  });
});
