// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../worker/testing";

describe("migration 0008 (retire server market data)", () => {
  it("drops the ticker directory and provider usage, and keeps fund securities search", () => {
    const { raw } = createFakeD1();
    const names = (raw.prepare("SELECT name FROM sqlite_master").all() as { name: string }[]).map((r) => r.name);
    expect(names.filter((n) => /security_directory|provider_usage/.test(n))).toEqual([]);
    expect(names).toContain("securities_fts");
    expect(names).toContain("prices_daily");
  });
});
