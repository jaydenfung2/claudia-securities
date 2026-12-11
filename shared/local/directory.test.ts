import { describe, expect, it } from "vitest";
import { dbGetAll, kvGet, kvSet, dbPutMany } from "./db";
import { buildDirectory, mergeParsed, parseSecTickers, parseSymbolFile, refreshDirectoryIfStale, secKey, type DirectoryRow } from "./directory";
import { startLocalData } from "./index";
import { useLocalDataStore } from "./store";
import { useFreshLocalEnv } from "./setup";
import { json, ME, NASDAQ_FILE, OTHER_FILE, SEC_FILE, syncResponse } from "./testUtils";

const env = useFreshLocalEnv();

describe("parseSymbolFile", () => {
  it("parses the Nasdaq file: skips test issues, bad symbols and the footer; flags ETFs", () => {
    const r = parseSymbolFile(NASDAQ_FILE, { kind: "nasdaq" });
    expect(r.rows).toEqual([
      { directoryId: "XNAS:AAPL", symbol: "AAPL", exchange: "XNAS", name: "Apple Inc. - Common Stock", assetClass: "equity" },
      { directoryId: "XNAS:QQQ", symbol: "QQQ", exchange: "XNAS", name: "Invesco QQQ Trust, Series 1", assetClass: "etf" },
    ]);
    expect(r).toMatchObject({ skippedTest: 1, skippedBadSymbol: 1 });
  });

  it("parses the other-listed file: exchange codes to MICs, unknown codes skipped", () => {
    const r = parseSymbolFile(OTHER_FILE, { kind: "other" });
    expect(r.rows.map((x) => [x.directoryId, x.assetClass])).toEqual([
      ["XNYS:BRK.B", "equity"],
      ["ARCX:SPY", "etf"],
      ["XNYS:AAPL", "equity"],
    ]);
    expect(r.skippedUnknownExchange).toBe(1);
  });

  it("finds columns by header, tolerates a BOM, and rejects files without the right header", () => {
    expect(parseSymbolFile("﻿symbol|security name\nabc|Abc Co", { kind: "nasdaq" }).rows[0]).toMatchObject({ symbol: "ABC", name: "Abc Co" });
    expect(() => parseSymbolFile("Foo|Bar\n1|2", { kind: "nasdaq" })).toThrow(/Symbol/);
    expect(() => parseSymbolFile("", { kind: "other" })).toThrow(/empty/);
    expect(() => parseSymbolFile("ACT Symbol|Security Name\nA|B", { kind: "other" })).toThrow(/Exchange/);
  });

  it("mergeParsed keeps the first of a duplicate id", () => {
    const merged = mergeParsed([parseSymbolFile(NASDAQ_FILE, { kind: "nasdaq" }), parseSymbolFile(OTHER_FILE, { kind: "other" })]);
    expect(merged.rows.map((r) => r.directoryId)).toEqual(["XNAS:AAPL", "XNAS:QQQ", "XNYS:BRK.B", "ARCX:SPY", "XNYS:AAPL"]);
  });
});

describe("parseSecTickers", () => {
  it("maps share-class spellings to the same key and pads CIKs", () => {
    const m = parseSecTickers(JSON.parse(SEC_FILE));
    expect(secKey("BRK.B")).toBe(secKey("BRK-B"));
    expect(m.get(secKey("BRK.B"))).toBe("0001067983");
    expect(m.get("AAPL")).toBe("0000320193");
  });
  it("rejects other documents", () => {
    expect(() => parseSecTickers({ a: 1 })).toThrow();
    expect(() => parseSecTickers({ fields: ["x"], data: [] })).toThrow();
  });
});

describe("parseSymbolFile edge rules (ported from the retired importer)", () => {
  const H = "Symbol|Security Name|Test Issue|ETF";
  it("finds columns by name when the order changes, and tolerates LF endings", () => {
    const r = parseSymbolFile("Security Name|Symbol|Test Issue|ETF\nAcme Inc|acme|N|N\nFile Creation Time: x\n", { kind: "nasdaq" });
    expect(r.rows).toEqual([{ directoryId: "XNAS:ACME", symbol: "ACME", exchange: "XNAS", name: "Acme Inc", assetClass: "equity" }]);
  });

  it("rejects apostrophes, dollar signs and carets as bad symbols, and falls back to the symbol for an empty name", () => {
    const r = parseSymbolFile(`${H}\nAAA$B|Pref|N|N\nO'NEIL|Co|N|N\nWAR^A|Warrant|N|N\nNONAME||N|N`, { kind: "nasdaq" });
    expect(r.skippedBadSymbol).toBe(3);
    expect(r.rows).toEqual([{ directoryId: "XNAS:NONAME", symbol: "NONAME", exchange: "XNAS", name: "NONAME", assetClass: "equity" }]);
  });

  it("keeps dotted share classes in the other-listed file and counts test issues", () => {
    const text = "ACT Symbol|Security Name|Exchange|ETF|Test Issue\nBRK.B|Berkshire B|N|N|N\nTST|Test|N|N|Y\nBATSX|Bats|Z|N|N";
    const r = parseSymbolFile(text, { kind: "other" });
    expect(r.rows.map((x) => x.directoryId)).toEqual(["XNYS:BRK.B", "BATS:BATSX"]);
    expect(r.skippedTest).toBe(1);
  });

  it("mergeParsed sums the skips and counts duplicates", () => {
    const a = parseSymbolFile(`${H}\nX|First|N|N\nT|t|Y|N`, { kind: "nasdaq" });
    const b = parseSymbolFile(`${H}\nX|Second|N|N\nY|Why|N|N`, { kind: "nasdaq" });
    const m = mergeParsed([a, b]);
    expect(m.rows.map((r) => r.name)).toEqual(["First", "Why"]);
    expect(m.skippedDuplicate).toBe(1);
    expect(m.skippedTest).toBe(1);
  });

  it("parseSecTickers skips rows with a bad cik or no ticker", () => {
    const m = parseSecTickers({
      fields: ["cik", "name", "ticker", "exchange"],
      data: [[320193, "Apple", "AAPL", "Nasdaq"], ["bad", "Bad", "BAD", "NYSE"], [5, "No ticker", "", "NYSE"], [1067983, "B", "BRK-B", "NYSE"]],
    });
    expect(m.size).toBe(2);
    expect(m.get("BRKB")).toBe("0001067983");
  });
});

describe("buildDirectory", () => {
  const serve = () => {
    env.platform().onExternal = (source, path) => {
      if (source === "nasdaqtrader" && path === "/dynamic/SymDir/nasdaqlisted.txt") return { status: 200, body: NASDAQ_FILE, contentType: "text/plain" };
      if (source === "nasdaqtrader" && path === "/dynamic/SymDir/otherlisted.txt") return { status: 200, body: OTHER_FILE, contentType: "text/plain" };
      if (source === "sec-www") return { status: 200, body: SEC_FILE, contentType: "application/json" };
      return { status: 404, body: "", contentType: null };
    };
  };

  it("fetches the files through the platform, joins CIKs and replaces the store", async () => {
    serve();
    await startLocalData(ME);
    await dbPutMany("directory", [{ directoryId: "OLD:ROW", symbol: "ROW", exchange: "OLD", name: "stale", assetClass: "equity", currency: "USD", active: true, cik: null }]);
    const v = useLocalDataStore.getState().version;
    expect(await buildDirectory({ minRows: 1 })).toBe(5);
    const rows = await dbGetAll<DirectoryRow>("directory");
    expect(rows.map((r) => r.directoryId).sort()).toEqual(["ARCX:SPY", "XNAS:AAPL", "XNAS:QQQ", "XNYS:AAPL", "XNYS:BRK.B"]);
    expect(rows.find((r) => r.directoryId === "XNYS:BRK.B")).toMatchObject({ cik: "0001067983", currency: "USD", active: true });
    expect(rows.find((r) => r.directoryId === "XNAS:QQQ")?.cik).toBeNull();
    expect(typeof (await kvGet("lastDirectoryAt"))).toBe("string");
    expect(useLocalDataStore.getState().version).toBeGreaterThan(v);
    expect(env.platform().externalCalls.map((c) => c.source).sort()).toContain("sec-www");
  });

  it("works without SEC's list (CIKs stay empty)", async () => {
    env.platform().onExternal = (source, path) =>
      source === "nasdaqtrader" ? { status: 200, body: path.includes("nasdaq") && !path.includes("other") ? NASDAQ_FILE : OTHER_FILE, contentType: null } : { status: 500, body: "", contentType: null };
    await startLocalData(ME);
    await buildDirectory({ minRows: 1 });
    expect((await dbGetAll<DirectoryRow>("directory")).every((r) => r.cik === null)).toBe(true);
  });

  it("keeps the old directory when a download fails or looks too small", async () => {
    await startLocalData(ME);
    await dbPutMany("directory", [{ directoryId: "XNAS:KEEP", symbol: "KEEP", exchange: "XNAS", name: "k", assetClass: "equity", currency: "USD", active: true, cik: null }]);
    await expect(buildDirectory()).rejects.toThrow(); // 404s
    serve();
    await expect(buildDirectory()).rejects.toThrow(/only 5 tickers/);
    expect((await dbGetAll("directory")).length).toBe(1);
  });

  it("refreshDirectoryIfStale rebuilds when empty or older than 7 days, not otherwise, and never throws", async () => {
    serve();
    await startLocalData(ME);
    await refreshDirectoryIfStale({ minRows: 1 }); // empty -> builds
    const calls = () => env.platform().externalCalls.length;
    const n = calls();
    expect(n).toBeGreaterThan(0);
    await refreshDirectoryIfStale({ minRows: 1 }); // fresh -> nothing
    expect(calls()).toBe(n);
    await kvSet("lastDirectoryAt", new Date(Date.now() - 8 * 86_400_000).toISOString());
    await refreshDirectoryIfStale({ minRows: 1 });
    expect(calls()).toBeGreaterThan(n);
    env.platform().onExternal = () => {
      throw new Error("down");
    };
    await kvSet("lastDirectoryAt", "2000-01-01T00:00:00.000Z");
    await expect(refreshDirectoryIfStale({ minRows: 1 })).resolves.toBeUndefined();
    expect((await dbGetAll("directory")).length).toBe(5);
  });

  it("startLocalData builds the directory in the background when it is empty", async () => {
    serve();
    env.platform().onServer = () => json(syncResponse());
    await startLocalData(ME);
    // MIN_ROWS (3000) is not met by the fixture, so nothing is stored, but the files were requested.
    await new Promise((r) => setTimeout(r, 30));
    expect(env.platform().externalCalls.some((c) => c.source === "nasdaqtrader")).toBe(true);
  });
});
