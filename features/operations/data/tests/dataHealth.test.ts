import { describe, expect, it } from "vitest";
import type { FxRate, Position, Quote, SyncSecurity } from "@shared/api";
import { buildPricingRows, runDataReconciliation } from "../dataHealth";
import dataManifest from "../manifest";
import { appendCheckLog, clearCheckLogs, loadCheckLogs } from "../localCheckLog";

function sec(overrides: Partial<SyncSecurity>): SyncSecurity {
  return {
    securityId: "sec_1",
    symbol: "AZN",
    exchange: "XLON",
    name: "AstraZeneca",
    assetClass: "equity",
    currency: "GBX",
    isin: null,
    active: true,
    version: 1,
    ...overrides,
  };
}

function pos(overrides: Partial<Position>): Position {
  return {
    securityId: "sec_1",
    symbol: "AZN",
    exchange: "XLON",
    name: "AstraZeneca",
    assetClass: "equity",
    currency: "GBX",
    quantity: "100",
    avgCost: "12000",
    realisedPnl: "0",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("DATA health and reconciliation", () => {
  it("builds pricing rows with exact GBX to GBP scaling and flags mismatches", () => {
    const securities = [
      sec({ securityId: "sec_azn", symbol: "AZN", exchange: "XLON", currency: "GBX" }),
      sec({ securityId: "sec_nvda", symbol: "NVDA", exchange: "XNAS", currency: "USD", name: "NVIDIA" }),
      sec({ securityId: "sec_vuke", symbol: "VUKE", exchange: "XLON", currency: "GBP", name: "Vanguard FTSE" }),
    ];
    const positions = [
      pos({ securityId: "sec_azn", symbol: "AZN", exchange: "XLON", currency: "GBX", quantity: "100" }),
      pos({ securityId: "sec_nvda", symbol: "NVDA", exchange: "XNAS", currency: "USD", quantity: "10" }),
    ];
    const quotes: Record<string, Quote> = {
      sec_azn: { price: "13000", previousClose: "12500", currency: "GBX", asOf: "2026-12-30T16:30:00Z", source: "yahoo", marketOpen: false, stale: false },
      sec_nvda: { price: "140", previousClose: "140", currency: "USD", asOf: "2026-12-30T21:00:00Z", source: "twelvedata", marketOpen: false, stale: true },
      sec_vuke: { price: "3850", previousClose: null, currency: "GBX", asOf: "2026-12-30T16:30:00Z", source: "yahoo", marketOpen: false, stale: false },
    };
    const fx: Record<string, FxRate> = {
      USD: { rate: "0.8", asOf: "2026-12-30T21:00:00Z", source: "yahoo", stale: false },
    };

    const rows = buildPricingRows({ securities, positions, quotes, fx });
    const azn = rows.find((r) => r.symbol === "AZN")!;
    expect(azn.marketValueGbp).toBeCloseTo(13_000, 2); // 100 * 13000 * 0.01
    expect(azn.changePct).toBeCloseTo(4, 2);
    expect(azn.status).toBe("OK");
    expect(azn.isLondon).toBe(true);

    const nvda = rows.find((r) => r.symbol === "NVDA")!;
    expect(nvda.marketValueGbp).toBeCloseTo(1120, 2); // 10 * 140 * 0.8
    expect(nvda.status).toBe("Stale");

    const vuke = rows.find((r) => r.symbol === "VUKE")!;
    expect(vuke.status).toBe("Mismatch");
  });

  it("flags unpriced holdings, missing FX, XLON currency issues, duplicates, inactive holdings, and stale manual closes", () => {
    const securities = [
      sec({ securityId: "s1", symbol: "AAA", exchange: "XLON", currency: "USD" }),
      sec({ securityId: "s2", symbol: "BBB", exchange: "XNAS", currency: "USD", active: false }),
      sec({ securityId: "s3", symbol: "CCC", exchange: "XNAS", currency: "USD" }),
      sec({ securityId: "s4", symbol: "CCC", exchange: "XNAS", currency: "USD" }),
      sec({ securityId: "s5", symbol: "DDD", exchange: "XLON", currency: "GBX" }),
    ];
    const positions = [
      pos({ securityId: "s1", symbol: "AAA", exchange: "XLON", currency: "USD", quantity: "5" }),
      pos({ securityId: "s2", symbol: "BBB", exchange: "XNAS", currency: "USD", quantity: "2" }),
      pos({ securityId: "s5", symbol: "DDD", exchange: "XLON", currency: "GBX", quantity: "10" }),
    ];
    const quotes: Record<string, Quote> = {
      s5: { price: "500", previousClose: null, currency: "GBX", asOf: "2026-12-01T00:00:00Z", source: "manual", marketOpen: null, stale: false },
    };
    const report = runDataReconciliation({
      securities,
      positions,
      quotes,
      fx: {},
      refDateIso: "2026-12-30",
    });

    expect(report.issueCount).toBeGreaterThanOrEqual(3);
    expect(report.findings.some((f) => f.checkId === "unpriced_open" && f.symbol === "AAA")).toBe(true);
    expect(report.findings.some((f) => f.checkId === "missing_fx" && f.symbol === "AAA")).toBe(true);
    expect(report.findings.some((f) => f.checkId === "london_ccy" && f.symbol === "AAA")).toBe(true);
    expect(report.findings.some((f) => f.checkId === "dup_securities" && f.symbol === "CCC")).toBe(true);
    expect(report.findings.some((f) => f.checkId === "inactive_open" && f.symbol === "BBB")).toBe(true);
    expect(report.findings.some((f) => f.checkId === "stale_manual" && f.symbol === "DDD")).toBe(true);
  });

  it("registers DATA LOGS subpage and persists capped per-device check logs locally", () => {
    expect(Object.hasOwn(dataManifest.subpages, "LOGS")).toBe(true);

    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    expect(loadCheckLogs(mockStorage)).toEqual([]);
    appendCheckLog({ kind: "probe", outcome: "ok", summary: "First", details: null, durationMs: 120 }, mockStorage);
    appendCheckLog({ kind: "sync", outcome: "warn", summary: "Second", details: "Slow", durationMs: 450 }, mockStorage);

    const logs = loadCheckLogs(mockStorage);
    expect(logs).toHaveLength(2);
    expect(logs[0]?.summary).toBe("Second");
    expect(logs[1]?.summary).toBe("First");
    expect(logs[0]?.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    for (let i = 0; i < 105; i++) {
      appendCheckLog({ kind: "quotes", outcome: "ok", summary: `Run ${i}`, details: null, durationMs: 50 }, mockStorage);
    }
    const capped = loadCheckLogs(mockStorage);
    expect(capped).toHaveLength(100);
    expect(capped[0]?.summary).toBe("Run 104");

    // Malformed JSON recovers gracefully
    store.set("claudia:data-health-logs:v1", "{bad-json");
    expect(loadCheckLogs(mockStorage)).toEqual([]);

    appendCheckLog({ kind: "cache", outcome: "ok", summary: "Cleared", details: null, durationMs: 10 }, mockStorage);
    clearCheckLogs(mockStorage);
    expect(loadCheckLogs(mockStorage)).toEqual([]);
  });
});
