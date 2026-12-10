// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createFakeD1 } from "../../worker/testing";
import { derivePositions } from "../positions";
import { loadTrades } from "../positionsDb";

const seed = readFileSync(resolve(import.meta.dirname, "demo-seed.sql"), "utf8");

describe("core/seed/demo-seed.sql", () => {
  it("applies twice without error or duplicates (idempotent)", () => {
    const { raw } = createFakeD1();
    raw.exec(seed);
    const counts = () => raw.prepare("SELECT (SELECT count(*) FROM securities) s, (SELECT count(*) FROM trades) t, (SELECT count(*) FROM positions) p, (SELECT count(*) FROM securities_fts) f").get();
    const first = counts();
    raw.exec(seed);
    expect(counts()).toEqual(first);
    expect(first).toEqual({ s: 6, t: 12, p: 6, f: 6 });
  });

  it("stores positions that match what core/positions.ts derives from the seed trades", async () => {
    const { d1, raw } = createFakeD1();
    raw.exec(seed);
    const stored = raw
      .prepare("SELECT security_id AS securityId, quantity, avg_cost AS avgCost, realised_pnl AS realisedPnl FROM positions ORDER BY security_id")
      .all();
    expect(stored).toEqual(derivePositions(await loadTrades(d1, "pf_seed_main")));
  });

  it("says it is local test data only", () => {
    expect(seed).toMatch(/LOCAL TEST DATA ONLY/);
    expect(seed).not.toMatch(/INSERT INTO/);
  });
});
