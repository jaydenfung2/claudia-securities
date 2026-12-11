// @vitest-environment node
// Unit tests for scripts/directory/lib.mjs. They live under core/ because vitest only collects
// tests from shell, shared, features, core and worker (vite.config.ts is not ours to change).
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../worker/testing";
// @ts-expect-error plain .mjs with JSDoc, no declaration file
import { buildDiffSql, buildSql, mergeParsed, parseSecTickers, parseSymbolFile } from "../../scripts/directory/lib.mjs";

const NASDAQ = [
  "Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares",
  "nvda|NVIDIA Corporation - Common Stock|Q|N|N|100|N|N",
  "QQQ | Invesco QQQ Trust, Series 1 |G|N|N|100|Y|N",
  "ZZZT|NASDAQ TEST STOCK|G|Y|N|100|N|N",
  "AAA$B|Weird Preferred|G|N|N|100|N|N",
  "NONAME||G|N|N|100|N|N",
  "O'NEIL|O'Neil Co|G|N|N|100|N|N",
  "File Creation Time: 1209202620:01||||||| ",
  "",
].join("\r\n");

const OTHER = [
  "ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol",
  "IBM|International Business Machines|N|IBM|N|100|N|IBM",
  "SPY|SPDR S&P 500 ETF Trust|P|SPY|Y|100|N|SPY",
  "AAPL|Duplicate of nasdaq|Q|AAPL|N|100|N|AAPL",
  "BRK.B|Berkshire Hathaway Class B|N|BRK.B|N|100|N|BRK-B",
  "NVDA|Dup on other exchange code N|N|NVDA|N|100|N|NVDA",
  "TST|Test|N|TST|N|100|Y|TST",
  "WAR^A|Warrant|N|WAR^A|N|100|N|WAR^A",
  "BATSX|Bats name|Z|BATSX|N|100|N|BATSX",
  "File Creation Time: 1209202620:01|||||||",
].join("\r\n");

describe("parseSymbolFile", () => {
  it("parses the nasdaq file: header by name, CRLF, footer, test issues, bad symbols", () => {
    const r = parseSymbolFile(NASDAQ, { kind: "nasdaq" });
    expect(r.rows).toEqual([
      { directoryId: "XNAS:NVDA", symbol: "NVDA", exchange: "XNAS", name: "NVIDIA Corporation - Common Stock", assetClass: "equity" },
      { directoryId: "XNAS:QQQ", symbol: "QQQ", exchange: "XNAS", name: "Invesco QQQ Trust, Series 1", assetClass: "etf" },
      { directoryId: "XNAS:NONAME", symbol: "NONAME", exchange: "XNAS", name: "NONAME", assetClass: "equity" },
    ]);
    expect(r.skippedTest).toBe(1);
    expect(r.skippedBadSymbol).toBe(2); // AAA$B and O'NEIL (apostrophe is not a valid symbol character)
  });

  it("maps otherlisted exchange codes and counts unknown ones", () => {
    const r = parseSymbolFile(OTHER, { kind: "other" });
    expect(r.rows.map((x: { directoryId: string }) => x.directoryId)).toEqual([
      "XNYS:IBM", "ARCX:SPY", "XNYS:BRK.B", "XNYS:NVDA", "BATS:BATSX",
    ]);
    expect(r.rows[1]?.assetClass).toBe("etf");
    expect(r.skippedUnknownExchange).toBe(1); // AAPL with code Q
    expect(r.skippedTest).toBe(1);
    expect(r.skippedBadSymbol).toBe(1); // WAR^A
  });

  it("finds columns by name when the order changes, and tolerates LF endings", () => {
    const text = "Security Name|Symbol|Test Issue|ETF\nAcme Inc|acme|N|N\nFile Creation Time: x\n";
    const r = parseSymbolFile(text, { kind: "nasdaq" });
    expect(r.rows).toEqual([{ directoryId: "XNAS:ACME", symbol: "ACME", exchange: "XNAS", name: "Acme Inc", assetClass: "equity" }]);
  });

  it("throws when the header is missing", () => {
    expect(() => parseSymbolFile("", { kind: "nasdaq" })).toThrow();
    expect(() => parseSymbolFile("Foo|Bar\n1|2", { kind: "other" })).toThrow();
  });
});

describe("mergeParsed", () => {
  it("keeps the first of duplicate directory ids and sums the skips", () => {
    const a = parseSymbolFile("Symbol|Security Name|Test Issue|ETF\nX|First|N|N\nT|t|Y|N", { kind: "nasdaq" });
    const b = parseSymbolFile("Symbol|Security Name|Test Issue|ETF\nX|Second|N|N\nY|Why|N|N", { kind: "nasdaq" });
    const m = mergeParsed([a, b]);
    expect(m.rows.map((r: { name: string }) => r.name)).toEqual(["First", "Why"]);
    expect(m.skippedDuplicate).toBe(1);
    expect(m.skippedTest).toBe(1);
  });
});

describe("buildSql", () => {
  const rows = [
    { directoryId: "XNAS:ACME", symbol: "ACME", exchange: "XNAS", name: "Acme's \"Best\" Co", assetClass: "equity" },
  ];

  it("escapes single quotes and ends with the deactivate statement", () => {
    const sql = buildSql(rows, "2026-12-10T00:00:00.000Z");
    expect(sql).toContain("'Acme''s \"Best\" Co'");
    expect(sql.trimEnd().split("\n").pop()).toBe(
      "UPDATE security_directory SET active = 0 WHERE source = 'nasdaqtrader' AND last_seen < '2026-12-10T00:00:00.000Z' AND active = 1;",
    );
  });

  it("is idempotent and deactivates delisted rows without deleting them", () => {
    const { raw } = createFakeD1();
    const row = (id: string, name: string) => ({ directoryId: `XNAS:${id}`, symbol: id, exchange: "XNAS", name, assetClass: "equity" });
    raw.exec(buildSql([row("AAA", "Aaa Old"), row("BBB", "Bbb"), ...rows], "2026-12-01T00:00:00.000Z"));
    raw.exec(buildSql([row("AAA", "Aaa New"), ...rows], "2026-12-08T00:00:00.000Z"));
    raw.exec(buildSql([row("AAA", "Aaa New"), ...rows], "2026-12-08T00:00:00.000Z")); // rerun, same stamp
    const all = raw.prepare("SELECT directory_id, name, active, last_seen FROM security_directory ORDER BY directory_id").all();
    expect(all).toEqual([
      { directory_id: "XNAS:AAA", name: "Aaa New", active: 1, last_seen: "2026-12-08T00:00:00.000Z" },
      { directory_id: "XNAS:ACME", name: "Acme's \"Best\" Co", active: 1, last_seen: "2026-12-08T00:00:00.000Z" },
      { directory_id: "XNAS:BBB", name: "Bbb", active: 0, last_seen: "2026-12-01T00:00:00.000Z" },
    ]);
    // BBB comes back on a later run
    raw.exec(buildSql([row("BBB", "Bbb")], "2026-12-15T00:00:00.000Z"));
    expect(raw.prepare("SELECT active FROM security_directory WHERE directory_id = 'XNAS:BBB'").get()).toEqual({ active: 1 });
  });
});

describe("parseSecTickers", () => {
  const json = {
    fields: ["cik", "name", "ticker", "exchange"],
    data: [
      [320193, "Apple Inc.", "AAPL", "Nasdaq"],
      [1067983, "BERKSHIRE HATHAWAY INC", "BRK-B", "NYSE"],
      [1067983, "BERKSHIRE HATHAWAY INC", "BRK-A", "NYSE"],
      ["bad", "Bad", "BAD", "NYSE"],
      [5, "No ticker", "", "NYSE"],
    ],
  };

  it("pads the cik to 10 digits and keys by the normalised ticker", () => {
    const m: Map<string, string> = parseSecTickers(json);
    expect(m.get("AAPL")).toBe("0000320193");
    expect(m.get("BRKB")).toBe("0001067983");
    expect(m.has("BAD")).toBe(false);
    expect(m.size).toBe(3);
  });

  it("throws on a document of the wrong shape", () => {
    expect(() => parseSecTickers({})).toThrow();
    expect(() => parseSecTickers({ fields: ["x"], data: [] })).toThrow();
  });
});

describe("buildSql with ciks", () => {
  it("writes the cik on insert and update, matching BRK.B to SEC's BRK-B, and NULL when unlisted", () => {
    const { raw } = createFakeD1();
    const row = (ex: string, sym: string) => ({ directoryId: `${ex}:${sym}`, symbol: sym, exchange: ex, name: sym, assetClass: "equity" });
    const rows = [row("XNYS", "BRK.B"), row("XNAS", "AAPL"), row("ARCX", "SPY")];
    const ciks = parseSecTickers({ fields: ["cik", "name", "ticker", "exchange"], data: [[1067983, "B", "BRK-B", "NYSE"], [320193, "A", "AAPL", "Nasdaq"]] });
    raw.exec(buildSql(rows, "2026-12-01T00:00:00.000Z", ciks));
    const read = () => raw.prepare("SELECT symbol, cik FROM security_directory ORDER BY symbol").all();
    expect(read()).toEqual([
      { symbol: "AAPL", cik: "0000320193" },
      { symbol: "BRK.B", cik: "0001067983" },
      { symbol: "SPY", cik: null },
    ]);
    // Without a map, existing ciks are kept.
    raw.exec(buildSql(rows, "2026-12-02T00:00:00.000Z"));
    expect(read()[0]).toEqual({ symbol: "AAPL", cik: "0000320193" });
    // With a map that no longer lists AAPL, the cik is cleared.
    raw.exec(buildSql(rows, "2026-12-03T00:00:00.000Z", new Map()));
    expect(read()[0]).toEqual({ symbol: "AAPL", cik: null });
  });
});

describe("buildDiffSql", () => {
  type R = { directoryId: string; symbol: string; exchange: string; name: string; assetClass: string };
  const row = (sym: string, name = sym, assetClass = "equity"): R => ({ directoryId: `XNAS:${sym}`, symbol: sym, exchange: "XNAS", name, assetClass });
  const secMap = (pairs: [number, string][]): Map<string, string> =>
    parseSecTickers({ fields: ["cik", "name", "ticker", "exchange"], data: pairs.map(([c, t]) => [c, t, t, "Nasdaq"]) });

  function setup(rows: R[], ciks?: Map<string, string>) {
    const { raw } = createFakeD1();
    raw.exec(buildSql(rows, "2026-12-01T00:00:00.000Z", ciks));
    const existing = () =>
      raw.prepare("SELECT directory_id, name, asset_class, active, cik FROM security_directory WHERE source = 'nasdaqtrader'").all();
    const apply = (rows2: R[], ts: string, ciks2?: Map<string, string>) => {
      const d = buildDiffSql(rows2, existing(), ts, ciks2);
      if (d.sql) raw.exec(d.sql);
      return d;
    };
    const fts = (q: string) => raw.prepare("SELECT directory_id FROM security_directory_fts WHERE security_directory_fts MATCH ?").all(q);
    return { raw, existing, apply, fts };
  }

  it("writes nothing for an unchanged rerun", () => {
    const rows = [row("AAA", "Alpha"), row("BBB", "Beta")];
    const { apply } = setup(rows);
    const d = apply(rows, "2026-12-08T00:00:00.000Z");
    expect(d.sql).toBe("");
    expect(d.counts).toEqual({ inserted: 0, updated: 0, deactivated: 0, unchanged: 2 });
  });

  it("applying full buildSql then buildDiffSql on the same data yields zero statements, with ciks too", () => {
    const rows = [row("AAA"), row("BBB"), row("CCC")];
    const ciks = secMap([[1, "AAA"], [2, "BBB"]]);
    const { apply } = setup(rows, ciks);
    const d = apply(rows, "2026-12-08T00:00:00.000Z", ciks);
    expect(d.sql).toBe("");
    expect(d.counts.unchanged).toBe(3);
  });

  it("renames with a single UPDATE and the FTS index follows", () => {
    const { apply, fts, raw } = setup([row("AAA", "Oldname Corp"), row("BBB", "Beta")]);
    const d = apply([row("AAA", "Newname Corp"), row("BBB", "Beta")], "2026-12-08T00:00:00.000Z");
    expect(d.counts).toEqual({ inserted: 0, updated: 1, deactivated: 0, unchanged: 1 });
    expect(d.sql.trim().split("\n").filter((l: string) => l.startsWith("UPDATE"))).toHaveLength(1);
    expect(fts("Newname")).toHaveLength(1);
    expect(fts("Oldname")).toHaveLength(0);
    expect(raw.prepare("SELECT last_seen FROM security_directory WHERE directory_id = 'XNAS:BBB'").get()).toEqual({ last_seen: "2026-12-01T00:00:00.000Z" });
  });

  it("inserts new tickers that are searchable", () => {
    const { apply, fts, existing } = setup([row("AAA")]);
    const d = apply([row("AAA"), row("NEWCO", "Freshly Listed Inc")], "2026-12-08T00:00:00.000Z");
    expect(d.counts).toEqual({ inserted: 1, updated: 0, deactivated: 0, unchanged: 1 });
    expect(existing()).toHaveLength(2);
    expect(fts("Freshly")).toEqual([{ directory_id: "XNAS:NEWCO" }]);
  });

  it("deactivates missing tickers and reactivates reappearing ones", () => {
    const { apply, raw } = setup([row("AAA"), row("BBB")]);
    const active = () => raw.prepare("SELECT directory_id, active FROM security_directory ORDER BY directory_id").all();
    const d1 = apply([row("AAA")], "2026-12-08T00:00:00.000Z");
    expect(d1.counts).toEqual({ inserted: 0, updated: 0, deactivated: 1, unchanged: 1 });
    expect(active()).toEqual([{ directory_id: "XNAS:AAA", active: 1 }, { directory_id: "XNAS:BBB", active: 0 }]);
    // Already inactive and still missing: no statement.
    expect(apply([row("AAA")], "2026-12-09T00:00:00.000Z").sql).toBe("");
    const d2 = apply([row("AAA"), row("BBB")], "2026-12-15T00:00:00.000Z");
    expect(d2.counts).toEqual({ inserted: 0, updated: 1, deactivated: 0, unchanged: 1 });
    expect(active()).toEqual([{ directory_id: "XNAS:AAA", active: 1 }, { directory_id: "XNAS:BBB", active: 1 }]);
    expect(raw.prepare("SELECT last_seen FROM security_directory WHERE directory_id = 'XNAS:BBB'").get()).toEqual({ last_seen: "2026-12-15T00:00:00.000Z" });
  });

  it("adds or changes cik only when ciks is given, and treats NULL and unlisted as equal", () => {
    const rows = [row("AAA"), row("BBB")];
    const { apply, raw } = setup(rows);
    const ciks = () => raw.prepare("SELECT symbol, cik FROM security_directory ORDER BY symbol").all();
    expect(apply(rows, "2026-12-02T00:00:00.000Z").sql).toBe(""); // no map: untouched
    const d1 = apply(rows, "2026-12-03T00:00:00.000Z", secMap([[1, "AAA"]]));
    expect(d1.counts.updated).toBe(1);
    expect(ciks()).toEqual([{ symbol: "AAA", cik: "0000000001" }, { symbol: "BBB", cik: null }]);
    expect(apply(rows, "2026-12-04T00:00:00.000Z").sql).toBe(""); // no map again: kept
    expect(apply(rows, "2026-12-05T00:00:00.000Z", secMap([[1, "AAA"]])).sql).toBe(""); // NULL == unlisted
    const d2 = apply(rows, "2026-12-06T00:00:00.000Z", secMap([[7, "AAA"]]));
    expect(d2.counts.updated).toBe(1);
    expect(ciks()[0]).toEqual({ symbol: "AAA", cik: "0000000007" });
  });

  it("chunks deactivations into IN lists of at most 500", () => {
    const many = Array.from({ length: 1201 }, (_, i) => row(`T${i}`));
    const { apply, raw } = setup([row("KEEP"), ...many]);
    const d = apply([row("KEEP")], "2026-12-08T00:00:00.000Z");
    expect(d.counts.deactivated).toBe(1201);
    const stmts = d.sql.split("\n").filter((l: string) => l.startsWith("UPDATE"));
    expect(stmts).toHaveLength(3);
    for (const s of stmts) expect(s.match(/'XNAS:/g)?.length ?? 0).toBeLessThanOrEqual(500);
    expect(raw.prepare("SELECT count(*) AS n FROM security_directory WHERE active = 1").get()).toEqual({ n: 1 });
  });
});
