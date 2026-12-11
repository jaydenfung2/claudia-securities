// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { createFakeD1 } from "../../worker/testing";
import { markRateLimited, remainingCredits, resetMinuteWindow, secondsUntilMinuteRoom, spendCredits } from "./budget";
import { openFreshSeconds } from "./cache";
import { lastUsCloseBoundary } from "./usClose";

const limits = { dailyLimit: 100, minuteLimit: 8 };
const now = new Date("2026-12-10T10:00:00Z");
let ctx: ReturnType<typeof createFakeD1>;
beforeEach(() => {
  ctx = createFakeD1();
  resetMinuteWindow();
});
const use = (n: number) => ctx.raw.exec(`INSERT INTO provider_usage (provider, day, credits) VALUES ('twelvedata','2026-12-10',${n})`);

describe("credit lanes", () => {
  it("caps quotes at 70% and pages at 95% of the same total", async () => {
    use(69);
    expect(await remainingCredits(ctx.d1, limits, now, "quotes")).toBe(1);
    expect(await remainingCredits(ctx.d1, limits, now, "pages")).toBe(8); // minute limit
    ctx.raw.exec(`UPDATE provider_usage SET credits = 70`);
    expect(await remainingCredits(ctx.d1, limits, now, "quotes")).toBe(0);
    expect(await remainingCredits(ctx.d1, limits, now)).toBe(8); // default is pages
    ctx.raw.exec(`UPDATE provider_usage SET credits = 93`);
    expect(await remainingCredits(ctx.d1, limits, now, "pages")).toBe(2);
    ctx.raw.exec(`UPDATE provider_usage SET credits = 95`);
    expect(await remainingCredits(ctx.d1, limits, now, "pages")).toBe(0);
  });

  it("spendCredits honours the lane", async () => {
    use(70);
    await expect(spendCredits(ctx.d1, limits, now, 1, async () => ({ value: 1, credits: 1 }), "quotes")).rejects.toThrow();
    expect(await spendCredits(ctx.d1, limits, now, 1, async () => ({ value: 7, credits: 1 }), "pages")).toBe(7);
  });
});

describe("secondsUntilMinuteRoom", () => {
  it("is 0 with room, else the wait until enough spends leave the window", async () => {
    expect(secondsUntilMinuteRoom(limits, now, 1)).toBe(0);
    await spendCredits(ctx.d1, limits, now, 5, async () => ({ value: 0, credits: 5 }));
    const later = new Date(now.getTime() + 20_000);
    await spendCredits(ctx.d1, limits, later, 3, async () => ({ value: 0, credits: 3 }));
    expect(secondsUntilMinuteRoom(limits, later, 3)).toBe(40); // the first 5 leave at +60 s
    expect(secondsUntilMinuteRoom(limits, later, 1)).toBe(40);
    expect(secondsUntilMinuteRoom(limits, new Date(now.getTime() + 59_500), 1)).toBe(1);
  });

  it("covers a 429-filled window", () => {
    markRateLimited(limits, now);
    expect(secondsUntilMinuteRoom(limits, new Date(now.getTime() + 10_000), 1)).toBe(50);
  });
});

describe("openFreshSeconds", () => {
  it("spreads 70% of the daily limit over the session", () => {
    // 390 min * 60 * 100 symbols * 10 / (7 * 800) = 4178 -> clamped to 30 minutes
    expect(openFreshSeconds(100, 800)).toBe(1800);
    expect(openFreshSeconds(20, 800)).toBe(Math.ceil((390 * 60 * 200) / (7 * 800))); // 836
    expect(openFreshSeconds(1, 100000)).toBe(60);
  });
});

describe("lastUsCloseBoundary", () => {
  const at = (iso: string) => lastUsCloseBoundary(new Date(iso)).toISOString();
  it("uses 21:30Z in winter and 20:30Z in summer", () => {
    expect(at("2026-12-10T22:00:00Z")).toBe("2026-12-10T21:30:00.000Z");
    expect(at("2026-12-10T21:29:00Z")).toBe("2026-12-09T21:30:00.000Z");
    expect(at("2026-07-15T21:00:00Z")).toBe("2026-07-15T20:30:00.000Z");
    expect(at("2026-07-15T20:29:00Z")).toBe("2026-07-14T20:30:00.000Z");
  });
  it("rolls weekends back to Friday and Monday morning to Friday", () => {
    expect(at("2026-12-12T12:00:00Z")).toBe("2026-12-11T21:30:00.000Z"); // Saturday
    expect(at("2026-12-13T23:00:00Z")).toBe("2026-12-11T21:30:00.000Z"); // Sunday
    expect(at("2026-12-14T10:00:00Z")).toBe("2026-12-11T21:30:00.000Z"); // Monday morning
  });
  it("handles the DST changeover week", () => {
    // US clocks went forward on Sunday 8 March 2026: Friday 6 March is still EST, Monday 9 March EDT.
    expect(at("2026-03-08T12:00:00Z")).toBe("2026-03-06T21:30:00.000Z");
    expect(at("2026-03-10T00:00:00Z")).toBe("2026-03-09T20:30:00.000Z");
  });
});
