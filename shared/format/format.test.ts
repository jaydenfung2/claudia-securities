import { describe, expect, it } from "vitest";
import {
  formatDate,
  formatDay,
  todayUk,
  formatMoney,
  formatMoneyShort,
  formatPct,
  formatPrice,
  formatQty,
  formatTime,
  formatTimestamp,
} from "./format";

describe("formatMoney", () => {
  it("formats positives, strings and negatives", () => {
    expect(formatMoney(1250300, "GBP")).toBe("1,250,300.00 GBP");
    expect(formatMoney("1250300.5", "GBP")).toBe("1,250,300.50 GBP");
    expect(formatMoney("-3400", "GBP")).toBe("−3,400.00 GBP");
    expect(formatMoney(0, "USD")).toBe("0.00 USD");
  });
  it("does not show minus for values rounding to zero", () => {
    expect(formatMoney(-0.001, "GBP")).toBe("0.00 GBP");
  });
});

describe("formatMoneyShort", () => {
  it("uses k, m, bn", () => {
    expect(formatMoneyShort(1250300, "GBP")).toBe("1.25m GBP");
    expect(formatMoneyShort("12500", "GBP")).toBe("12.50k GBP");
    expect(formatMoneyShort(3400000000, "USD")).toBe("3.40bn USD");
    expect(formatMoneyShort(950, "GBP")).toBe("950.00 GBP");
    expect(formatMoneyShort(-1250300, "GBP")).toBe("−1.25m GBP");
    expect(formatMoneyShort(999999, "GBP")).toBe("1.00m GBP");
  });
});

describe("formatPct", () => {
  it("formats with two decimals", () => {
    expect(formatPct(1.2654)).toBe("1.27%");
    expect(formatPct("1.27", { signed: true })).toBe("+1.27%");
    expect(formatPct(-1.27, { signed: true })).toBe("−1.27%");
    expect(formatPct(-1.27)).toBe("−1.27%");
    expect(formatPct(0, { signed: true })).toBe("+0.00%");
  });
});

describe("formatQty", () => {
  it("shows decimals only when fractional", () => {
    expect(formatQty(12000)).toBe("12,000");
    expect(formatQty("12000.5")).toBe("12,000.5");
    expect(formatQty(-5)).toBe("−5");
  });
});

describe("formatPrice", () => {
  it("uses fixed decimals", () => {
    expect(formatPrice(101.5, 3)).toBe("101.500");
    expect(formatPrice("1234.5678", 2)).toBe("1,234.57");
    expect(formatPrice(5, 0)).toBe("5");
  });
});

describe("dates (Europe/London)", () => {
  it("December is GMT", () => {
    expect(formatDate("2026-12-10T14:05:12Z")).toBe("10 Dec 2026");
    expect(formatTime("2026-12-10T14:05:12Z")).toBe("14:05 UK");
    expect(formatTimestamp("2026-12-10T14:05:12Z")).toBe("10 Dec 2026 14:05:12 UK");
  });
  it("July is BST", () => {
    expect(formatTime("2026-07-01T13:05:00Z")).toBe("14:05 UK");
    expect(formatTimestamp("2026-07-01T13:05:09Z")).toBe("1 Jul 2026 14:05:09 UK");
  });
  it("date changes across midnight", () => {
    expect(formatDate("2026-07-01T23:30:00Z")).toBe("2 Jul 2026");
    expect(formatTime("2026-07-01T23:30:00Z")).toBe("00:30 UK");
  });
  it("September is abbreviated to three letters", () => {
    expect(formatDate("2026-09-15T12:00:00Z")).toBe("15 Sep 2026");
  });
});

describe("todayUk and formatDay", () => {
  it("gives the UK calendar date, across the midnight BST shift", () => {
    expect(todayUk(new Date("2026-12-10T23:30:00Z"))).toBe("2026-12-10");
    expect(todayUk(new Date("2026-07-10T23:30:00Z"))).toBe("2026-07-11");
  });
  it("formats a plain date", () => {
    expect(formatDay("2026-12-10")).toBe("10 Dec 2026");
    expect(formatDay("2026-09-01")).toBe("1 Sep 2026");
    expect(formatDay("garbage")).toBe("garbage");
  });
});
