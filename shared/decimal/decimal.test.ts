import { describe, expect, it } from "vitest";
import { abs, add, cmp, div, formatDecimal as f, isZero, mul, neg, parseDecimal as p, round, sign, sub } from "./decimal";

describe("parse and format", () => {
  it.each([
    ["0", "0"],
    ["-0", "0"],
    ["0.000", "0"],
    ["12", "12"],
    ["+12.50", "12.5"],
    ["-0.0500", "-0.05"],
    ["100.2500", "100.25"],
    ["007.10", "7.1"],
    ["123456789012345678901234567890.123456789", "123456789012345678901234567890.123456789"],
  ])("%s -> %s", (input, out) => {
    expect(f(p(input))).toBe(out);
  });

  it.each(["", " 1", "1 ", "1e3", "1.", ".5", "--1", "abc", "1,000", "NaN", "Infinity"])("rejects %j", (bad) => {
    expect(() => p(bad)).toThrow(RangeError);
  });
});

describe("exact arithmetic", () => {
  it("adds without binary float error", () => {
    expect(f(add(p("0.1"), p("0.2")))).toBe("0.3");
    expect(f(sub(p("0.3"), p("0.1")))).toBe("0.2");
  });
  it("aligns different scales", () => {
    expect(f(add(p("1"), p("0.0001")))).toBe("1.0001");
    expect(f(sub(p("1.5"), p("2.25")))).toBe("-0.75");
  });
  it("multiplies exactly", () => {
    expect(f(mul(p("0.1"), p("0.1")))).toBe("0.01");
    expect(f(mul(p("1234567.89"), p("-0.01")))).toBe("-12345.6789");
    expect(f(mul(p("0"), p("5.5")))).toBe("0");
  });
  it("neg, abs, sign, isZero, cmp", () => {
    expect(f(neg(p("2.5")))).toBe("-2.5");
    expect(f(abs(p("-2.5")))).toBe("2.5");
    expect([sign(p("-1")), sign(p("0.00")), sign(p("3"))]).toEqual([-1, 0, 1]);
    expect(isZero(p("0.000"))).toBe(true);
    expect(cmp(p("1.10"), p("1.1"))).toBe(0);
    expect(cmp(p("1.09"), p("1.1"))).toBe(-1);
    expect(cmp(p("2"), p("1.999"))).toBe(1);
  });
});

describe("rounding and division", () => {
  it("rounds half away from zero", () => {
    expect(f(round(p("1.005"), 2))).toBe("1.01");
    expect(f(round(p("-1.005"), 2))).toBe("-1.01");
    expect(f(round(p("1.004"), 2))).toBe("1");
    expect(f(round(p("2.5"), 0))).toBe("3");
    expect(f(round(p("-2.5"), 0))).toBe("-3");
    expect(f(round(p("9.995"), 2))).toBe("10");
  });
  it("does not increase scale", () => {
    expect(round(p("1.5"), 6).scale).toBe(1);
  });
  it("divides to a stated number of places", () => {
    expect(f(div(p("1"), p("3"), 6))).toBe("0.333333");
    expect(f(div(p("2"), p("3"), 6))).toBe("0.666667");
    expect(f(div(p("-2"), p("3"), 2))).toBe("-0.67");
    expect(f(div(p("2"), p("-3"), 2))).toBe("-0.67");
    expect(f(div(p("-2"), p("-3"), 2))).toBe("0.67");
    expect(f(div(p("10"), p("4"), 0))).toBe("3");
    expect(f(div(p("1.5"), p("0.25"), 4))).toBe("6");
    expect(f(div(p("0"), p("7"), 4))).toBe("0");
  });
  it("throws on division by zero", () => {
    expect(() => div(p("1"), p("0.00"), 2)).toThrow(RangeError);
  });
});
