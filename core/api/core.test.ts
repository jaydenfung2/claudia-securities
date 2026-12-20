// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";
import { rebuildPositionStatements, rebuildPositions } from "../positionsDb";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;

const EMAIL = { admin: undefined, view: "view@example.com", trade: "trade@example.com" } as const;

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
  ctx.raw.exec(`INSERT INTO users (user_id, email, username, initials, role) VALUES ('u_trade','trade@example.com','trader','TR','trade')`);
  ctx.raw.exec(`
    INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency, isin) VALUES
      ('s_msft','MSFT','XNAS','Microsoft Corporation','equity','USD','US5949181045'),
      ('s_ms',  'MS',  'XNYS','Morgan Stanley','equity','USD','US6174464486'),
      ('s_msci','MSCI','XNYS','MSCI Inc.','equity','USD',NULL),
      ('s_mss', 'MSS', 'XLON','Some Other Co','equity','GBP',NULL),
      ('s_vod', 'VOD', 'XLON','Vodafone Group Plc','equity','GBP','GB00BH4HKS39'),
      ('s_vod2','VOD', 'XNAS','Vodafone ADR','equity','USD',NULL),
      ('s_dead','DEAD','XLON','Microsoft Dead Line','equity','GBP',NULL),
      ('s_pct', 'A_B', 'XLON','Underscore Co','equity','GBP',NULL),
      ('s_abc', 'AXB', 'XLON','Wildcard Victim','equity','GBP',NULL);
    UPDATE securities SET active = 0 WHERE security_id = 's_dead';
  `);
});

async function call(
  method: string,
  path: string,
  opts: { as?: keyof typeof EMAIL; body?: unknown } = {},
) {
  const app = createApp({ jwks: keys.jwks });
  const email = EMAIL[opts.as ?? "admin"];
  const headers = new Headers({ "Cf-Access-Jwt-Assertion": await keys.sign(email ? { email } : {}) });
  if (opts.body !== undefined) headers.set("Content-Type", "application/json");
  const res = await app.fetch(
    new Request(`https://pm.example.com${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
    makeEnv(ctx.d1),
  );
  // Test helper: response bodies are inspected loosely on purpose.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, json: (await res.json()) as any };
}

const symbols = (json: { symbol: string }[]) => json.map((r) => r.symbol);

describe("auth", () => {
  it.each(["/api/securities/search?q=ms", "/api/securities/resolve/MSFT", "/api/portfolio"])("%s needs login", async (path) => {
    const res = await createApp({ jwks: keys.jwks }).fetch(new Request(`https://pm.example.com${path}`), makeEnv(ctx.d1));
    expect(res.status).toBe(401);
  });
});

describe("migration 0002", () => {
  it("creates every core table and the FTS index", () => {
    const names = (ctx.raw.prepare("SELECT name FROM sqlite_master WHERE type IN ('table')").all() as { name: string }[]).map((r) => r.name);
    for (const t of [
      "securities", "security_aliases", "securities_fts", "portfolios", "trades", "positions",
      "corporate_actions", "prices_daily", "fx_daily", "nav_history",
    ]) expect(names).toContain(t);
  });
  it("enforces constraints", () => {
    const exec = (sql: string) => () => ctx.raw.exec(sql);
    expect(exec("INSERT INTO securities (security_id,symbol,exchange,name,asset_class,currency) VALUES ('x','MSFT','XNAS','Dup','equity','USD')")).toThrow(/UNIQUE/);
    expect(exec("INSERT INTO securities (security_id,symbol,exchange,name,asset_class,currency) VALUES ('x','ZZ','XNAS','n','widget','USD')")).toThrow(/CHECK/);
    expect(exec("INSERT INTO security_aliases VALUES ('s_msft','yahoo','MSFT')")).not.toThrow();
    expect(exec("INSERT INTO security_aliases VALUES ('s_ms','yahoo','MSFT')")).toThrow(/UNIQUE/);
    ctx.raw.exec("INSERT INTO portfolios (portfolio_id, name) VALUES ('p','P')");
    expect(ctx.raw.prepare("SELECT base_currency, version FROM portfolios").get()).toMatchObject({ base_currency: "GBP", version: 1 });
    const trade = (side: string, status: string) =>
      `INSERT INTO trades (trade_id,portfolio_id,security_id,side,quantity,price,trade_date,status,created_by) VALUES ('${side}${status}','p','s_msft','${side}','1','1','2026-01-01','${status}','u_admin')`;
    expect(exec(trade("hold", "booked"))).toThrow(/CHECK/);
    expect(exec(trade("buy", "deleted"))).toThrow(/CHECK/);
    expect(exec(trade("cover", "amended"))).not.toThrow();
  });
  it("keeps the FTS index in sync on insert, update and delete", () => {
    const hits = (q: string) => (ctx.raw.prepare("SELECT security_id FROM securities_fts WHERE securities_fts MATCH ?").all(q) as unknown[]).length;
    expect(hits('"vodafone"')).toBe(2);
    ctx.raw.exec("UPDATE securities SET name = 'Voda Renamed' WHERE security_id = 's_vod'");
    expect(hits('"vodafone"')).toBe(1);
    expect(hits('"renamed"')).toBe(1);
    ctx.raw.exec("UPDATE securities SET isin = 'GB0000000001' WHERE security_id = 's_vod'");
    expect(hits('"GB0000000001"')).toBe(1);
    ctx.raw.exec("DELETE FROM securities WHERE security_id = 's_vod2'");
    expect(hits('"vodafone"')).toBe(0);
  });
});

describe("GET /api/securities/search", () => {
  it("returns [] for an empty query", async () => {
    expect((await call("GET", "/api/securities/search?q=")).json).toEqual([]);
    expect((await call("GET", "/api/securities/search?q=%20%20")).json).toEqual([]);
    expect((await call("GET", "/api/securities/search")).json).toEqual([]);
  });

  it("returns the documented shape", async () => {
    const { status, json } = await call("GET", "/api/securities/search?q=MSFT");
    expect(status).toBe(200);
    expect(json[0]).toEqual({
      securityId: "s_msft", symbol: "MSFT", exchange: "XNAS", name: "Microsoft Corporation", assetClass: "equity", currency: "USD",
    });
  });

  it("puts symbol prefix matches first (exact, then shorter), then FTS name matches", async () => {
    const { json } = await call("GET", "/api/securities/search?q=ms");
    // Prefix: MS (exact), MSS, MSCI, MSFT. Then name matches for "ms*": none extra. 
    expect(symbols(json)).toEqual(["MS", "MSS", "MSCI", "MSFT"]);
  });

  it("falls through to name and ISIN full-text matches after the prefix matches", async () => {
    const byName = await call("GET", "/api/securities/search?q=micro");
    expect(symbols(byName.json)).toEqual(["MSFT"]); // DEAD is inactive
    const byIsin = await call("GET", "/api/securities/search?q=US5949181045");
    expect(symbols(byIsin.json)).toEqual(["MSFT"]);
    const multi = await call("GET", "/api/securities/search?q=morgan%20stan");
    expect(symbols(multi.json)).toEqual(["MS"]);
    // "vod" is a symbol prefix for both VOD lines; name hit adds nothing twice.
    const vod = await call("GET", "/api/securities/search?q=vod");
    expect(symbols(vod.json)).toEqual(["VOD", "VOD"]);
  });

  it("lists a symbol prefix hit before a name hit for the same text", async () => {
    ctx.raw.exec("INSERT INTO securities (security_id,symbol,exchange,name,asset_class,currency) VALUES ('s_x','ZZZ','XLON','Msft Tracker','etf','GBP')");
    const { json } = await call("GET", "/api/securities/search?q=msft");
    expect(symbols(json)).toEqual(["MSFT", "ZZZ"]);
  });

  it("is case-insensitive and treats LIKE wildcards literally", async () => {
    expect(symbols((await call("GET", "/api/securities/search?q=msf")).json)).toEqual(["MSFT"]);
    // "_" is a literal in the symbol match: A_B leads, AXB is only reachable through the text index.
    expect(symbols((await call("GET", "/api/securities/search?q=a_")).json)[0]).toBe("A_B");
    expect((await call("GET", "/api/securities/search?q=%25")).json).toEqual([]);
  });

  it("survives FTS syntax in the query", async () => {
    for (const q of ['"', "AND", "micro*(", "NEAR(", "a OR", "'--"]) {
      const res = await call("GET", `/api/securities/search?q=${encodeURIComponent(q)}`);
      expect(res.status).toBe(200);
    }
  });

  it("applies limit (default 10, max 25) and rejects junk", async () => {
    expect((await call("GET", "/api/securities/search?q=ms&limit=2")).json).toHaveLength(2);
    for (let i = 0; i < 30; i++) {
      ctx.raw.exec(`INSERT INTO securities (security_id,symbol,exchange,name,asset_class,currency) VALUES ('g${i}','GEN${i}','XLON','Generic ${i}','equity','GBP')`);
    }
    expect((await call("GET", "/api/securities/search?q=gen")).json).toHaveLength(10);
    expect((await call("GET", "/api/securities/search?q=gen&limit=999")).json).toHaveLength(25);
    expect((await call("GET", "/api/securities/search?q=gen&limit=abc")).status).toBe(400);
    expect((await call("GET", "/api/securities/search?q=gen&limit=0")).status).toBe(400);
  });

  it("omits inactive securities", async () => {
    expect((await call("GET", "/api/securities/search?q=dead")).json).toEqual([]);
  });
});

describe("GET /api/securities/resolve/:symbol", () => {
  it("resolves case-insensitively", async () => {
    const { status, json } = await call("GET", "/api/securities/resolve/msft");
    expect(status).toBe(200);
    expect(json).toEqual([
      {
        securityId: "s_msft", symbol: "MSFT", exchange: "XNAS", name: "Microsoft Corporation", assetClass: "equity",
        currency: "USD", isin: "US5949181045", active: true, version: 1,
      },
    ]);
  });

  it("returns every exchange, ordered by exchange", async () => {
    const { json } = await call("GET", "/api/securities/resolve/VOD");
    expect(json.map((r: { exchange: string }) => r.exchange)).toEqual(["XLON", "XNAS"]);
  });

  it("lists inactive matches last so the browser's first active pick works", async () => {
    ctx.raw.exec("UPDATE securities SET active = 0 WHERE security_id = 's_vod'");
    const { json } = await call("GET", "/api/securities/resolve/VOD");
    expect(json.map((r: { exchange: string; active: boolean }) => [r.exchange, r.active])).toEqual([["XNAS", true], ["XLON", false]]);
  });

  it("accepts EXCHANGE:SYMBOL with a MIC or a common prefix", async () => {
    for (const path of ["XLON:VOD", "LSE:VOD", "lse:vod", "LON:VOD", "XLON%3AVOD"]) {
      const { status, json } = await call("GET", `/api/securities/resolve/${path}`);
      expect(status, path).toBe(200);
      expect(json.map((r: { exchange: string }) => r.exchange), path).toEqual(["XLON"]);
    }
    const nasdaq = await call("GET", "/api/securities/resolve/NASDAQ:VOD");
    expect(nasdaq.json[0]).toMatchObject({ exchange: "XNAS", currency: "USD" });
  });

  it("404s for an unknown symbol, or a right symbol on the wrong exchange", async () => {
    for (const path of ["NOPE", "NYSE:MSFT", "XLON:", ":MSFT", "ZZZZ:MSFT"]) {
      const res = await call("GET", `/api/securities/resolve/${path}`);
      expect(res.status, path).toBe(404);
      expect(res.json.error.code).toBe("not_found");
    }
  });
});

describe("POST /api/securities", () => {
  const body = { symbol: "bp.", exchange: "xlon", name: "BP Plc", assetClass: "equity", currency: "gbp", isin: "gb0007980591" };

  it("lets an admin create one, normalising case, with one audit row", async () => {
    const { status, json } = await call("POST", "/api/securities", { body: { ...body, symbol: "bp" } });
    expect(status).toBe(201);
    expect(json).toMatchObject({ symbol: "BP", exchange: "XLON", currency: "GBP", isin: "GB0007980591", active: true, version: 1 });
    expect(json.securityId).toMatch(/^sec_/);
    const audit = ctx.raw.prepare("SELECT * FROM audit_log").all() as Record<string, string>[];
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ user_id: "u_admin", feature: "securities", action: "create", table_name: "securities", record_id: json.securityId });
    expect(JSON.parse(audit[0]!["after"]!)).toMatchObject({ symbol: "BP" });
    // searchable straight away
    expect(symbols((await call("GET", "/api/securities/search?q=bp")).json)).toEqual(["BP"]);
    expect(symbols((await call("GET", "/api/securities/search?q=gb0007980591")).json)).toEqual(["BP"]);
  });

  it("403 for view and trade, and nothing is written", async () => {
    for (const as of ["view", "trade"] as const) {
      const res = await call("POST", "/api/securities", { as, body: { ...body, symbol: "BP" } });
      expect(res.status).toBe(403);
    }
    expect(ctx.raw.prepare("SELECT count(*) AS n FROM audit_log").get()).toEqual({ n: 0 });
    expect((await call("GET", "/api/securities/resolve/BP")).status).toBe(404);
  });

  it("400 for bad input, including created_by and unknown fields", async () => {
    const bad = [
      { ...body, symbol: "" },
      { ...body, exchange: "X" },
      { ...body, assetClass: "widget" },
      { ...body, currency: "POUNDS" },
      { ...body, isin: "123" },
      { ...body, created_by: "u_view" },
      { ...body, active: false },
      { symbol: "X" },
    ];
    for (const b of bad) expect((await call("POST", "/api/securities", { body: b })).status, JSON.stringify(b)).toBe(400);
    expect(ctx.raw.prepare("SELECT count(*) AS n FROM audit_log").get()).toEqual({ n: 0 });
  });

  it("409 for a duplicate symbol on the same exchange, 201 on another exchange", async () => {
    const dup = await call("POST", "/api/securities", { body: { ...body, symbol: "MSFT", exchange: "XNAS" } });
    expect(dup.status).toBe(409);
    expect(dup.json.error.code).toBe("conflict");
    const other = await call("POST", "/api/securities", { body: { ...body, symbol: "MSFT", exchange: "XLON" } });
    expect(other.status).toBe(201);
  });
});

describe("PATCH /api/securities/:id", () => {
  it("updates, bumps the version and audits before and after", async () => {
    const { status, json } = await call("PATCH", "/api/securities/s_msft", { body: { version: 1, name: "Microsoft Corp", isin: null } });
    expect(status).toBe(200);
    expect(json).toMatchObject({ name: "Microsoft Corp", isin: null, version: 2 });
    const row = ctx.raw.prepare("SELECT * FROM audit_log").get() as Record<string, string>;
    expect(row).toMatchObject({ action: "update", record_id: "s_msft", user_id: "u_admin" });
    expect(JSON.parse(row["before"]!)).toMatchObject({ name: "Microsoft Corporation", version: 1 });
    expect(JSON.parse(row["after"]!)).toMatchObject({ name: "Microsoft Corp", version: 2 });
    expect(symbols((await call("GET", "/api/securities/search?q=corp")).json)).toContain("MSFT");
  });

  it("409 on a stale version and writes no audit row", async () => {
    await call("PATCH", "/api/securities/s_msft", { body: { version: 1, name: "First" } });
    const stale = await call("PATCH", "/api/securities/s_msft", { body: { version: 1, name: "Second" } });
    expect(stale.status).toBe(409);
    expect(stale.json.error.message).toBe("Someone else changed this. Refresh to see their version");
    expect(ctx.raw.prepare("SELECT name FROM securities WHERE security_id='s_msft'").get()).toEqual({ name: "First" });
    expect(ctx.raw.prepare("SELECT count(*) AS n FROM audit_log").get()).toEqual({ n: 1 });
  });

  it("can deactivate, which hides it from search but not resolve", async () => {
    await call("PATCH", "/api/securities/s_msft", { body: { version: 1, active: false } });
    expect((await call("GET", "/api/securities/search?q=msft")).json).toEqual([]);
    expect((await call("GET", "/api/securities/resolve/MSFT")).json[0]).toMatchObject({ active: false });
  });

  it("403 for non-admins, 404 for unknown ids, 400 for empty or forbidden changes", async () => {
    expect((await call("PATCH", "/api/securities/s_msft", { as: "trade", body: { version: 1, name: "X" } })).status).toBe(403);
    expect((await call("PATCH", "/api/securities/nope", { body: { version: 1, name: "X" } })).status).toBe(404);
    expect((await call("PATCH", "/api/securities/s_msft", { body: { version: 1 } })).status).toBe(400);
    expect((await call("PATCH", "/api/securities/s_msft", { body: { version: 1, symbol: "X" } })).status).toBe(400);
    expect((await call("PATCH", "/api/securities/s_msft", { body: { name: "X" } })).status).toBe(400);
  });
});

describe("portfolio API", () => {
  async function bookExample() {
    ctx.raw.exec(`
      INSERT INTO portfolios (portfolio_id, name, base_currency) VALUES ('p1', 'Main fund', 'GBP'), ('p2', 'Other', 'USD');
      INSERT INTO trades (trade_id, portfolio_id, security_id, side, quantity, price, fees, trade_date, status, supersedes, created_by, created_at) VALUES
        ('t1','p1','s_msft','buy','100','400','1','2026-01-01','booked',NULL,'u_admin','2026-01-01T10:00:00.000Z'),
        ('t2','p1','s_msft','sell','40','410','1','2026-01-02','booked',NULL,'u_trade','2026-01-02T10:00:00.000Z'),
        ('t3','p1','s_vod','buy','10','1','0','2026-01-02','booked',NULL,'u_admin','2026-01-02T11:00:00.000Z'),
        ('t4','p1','s_vod','sell','10','2','0','2026-01-03','booked',NULL,'u_admin','2026-01-03T10:00:00.000Z'),
        ('t5','p1','s_ms','buy','5','100','0','2026-01-03','cancelled',NULL,'u_admin','2026-01-03T11:00:00.000Z');
    `);
    await rebuildPositions(ctx.d1, "p1");
  }

  it("lists portfolios", async () => {
    ctx.raw.exec("INSERT INTO portfolios (portfolio_id, name, strategy) VALUES ('p1', 'Main fund', 'Long/short')");
    const { status, json } = await call("GET", "/api/portfolio", { as: "view" });
    expect(status).toBe(200);
    expect(json).toEqual([
      {
        portfolioId: "p1",
        name: "Main fund",
        baseCurrency: "GBP",
        strategy: "Long/short",
        startingCapital: "10000",
        inceptionDate: null,
        benchmarkSymbol: "SPY",
        createdAt: expect.any(String),
        version: 1,
      },
    ]);
  });

  it("positions: joined shape, closed hidden by default, ?all=1 includes them", async () => {
    await bookExample();
    const open = await call("GET", "/api/portfolio/p1/positions", { as: "view" });
    expect(open.status).toBe(200);
    expect(open.json).toEqual([
      {
        securityId: "s_msft", symbol: "MSFT", exchange: "XNAS", name: "Microsoft Corporation", assetClass: "equity", currency: "USD",
        quantity: "60", avgCost: "400", realisedPnl: "398", updatedAt: expect.any(String),
      },
    ]);
    const all = await call("GET", "/api/portfolio/p1/positions?all=1");
    expect(all.json.map((p: { symbol: string; quantity: string; realisedPnl: string }) => [p.symbol, p.quantity, p.realisedPnl])).toEqual([
      ["MSFT", "60", "398"],
      ["VOD", "0", "10"],
    ]);
    expect((await call("GET", "/api/portfolio/p2/positions")).json).toEqual([]);
    expect((await call("GET", "/api/portfolio/nope/positions")).status).toBe(404);
  });

  it("trades: newest first, every status, paged with before", async () => {
    await bookExample();
    const first = await call("GET", "/api/portfolio/p1/trades?limit=2");
    expect(first.json.map((t: { tradeId: string }) => t.tradeId)).toEqual(["t5", "t4"]);
    expect(first.json[0]).toMatchObject({
      tradeId: "t5", symbol: "MS", status: "cancelled", side: "buy", quantity: "5", price: "100", createdBy: "jayden", proposedBy: "jayden", version: 1,
    });
    const next = await call("GET", "/api/portfolio/p1/trades?limit=2&before=t4");
    expect(next.json.map((t: { tradeId: string }) => t.tradeId)).toEqual(["t3", "t2"]);
    expect(next.json[1]).toMatchObject({ createdBy: "trader", proposedBy: "trader" });
    const last = await call("GET", "/api/portfolio/p1/trades?before=t2");
    expect(last.json.map((t: { tradeId: string }) => t.tradeId)).toEqual(["t1"]);
    expect((await call("GET", "/api/portfolio/p1/trades?before=zzz")).status).toBe(400);
    expect((await call("GET", "/api/portfolio/p2/trades?before=t1")).status).toBe(400);
    expect((await call("GET", "/api/portfolio/nope/trades")).status).toBe(404);
  });

  it("POST /api/portfolio: admin only, defaults to GBP, audited, unique names", async () => {
    const ok = await call("POST", "/api/portfolio", { body: { name: " Alpha ", strategy: "Test" } });
    expect(ok.status).toBe(201);
    expect(ok.json).toMatchObject({ name: "Alpha", baseCurrency: "GBP", strategy: "Test", version: 1 });
    expect(ctx.raw.prepare("SELECT action, table_name, record_id FROM audit_log").get()).toEqual({
      action: "create", table_name: "portfolios", record_id: ok.json.portfolioId,
    });
    expect((await call("POST", "/api/portfolio", { body: { name: "Alpha" } })).status).toBe(409);
    expect((await call("POST", "/api/portfolio", { as: "trade", body: { name: "Beta" } })).status).toBe(403);
    expect((await call("POST", "/api/portfolio", { body: { name: "" } })).status).toBe(400);
    expect((await call("POST", "/api/portfolio", { body: { name: "Beta", baseCurrency: "usd", created_by: "x" } })).status).toBe(400);
    const usd = await call("POST", "/api/portfolio", { body: { name: "Beta", baseCurrency: "usd" } });
    expect(usd.json.baseCurrency).toBe("USD");
  });
});

describe("rebuildPositions", () => {
  beforeEach(() => {
    ctx.raw.exec(`
      INSERT INTO portfolios (portfolio_id, name) VALUES ('p1', 'Main fund');
      INSERT INTO trades (trade_id, portfolio_id, security_id, side, quantity, price, trade_date, status, created_by) VALUES
        ('t1','p1','s_msft','buy','10','10','2026-01-01','booked','u_admin');
    `);
  });
  const rows = () => ctx.raw.prepare("SELECT security_id, quantity, avg_cost, realised_pnl FROM positions ORDER BY security_id").all();

  it("rewrites the portfolio's rows and is repeatable", async () => {
    ctx.raw.exec("INSERT INTO positions (portfolio_id, security_id, quantity, avg_cost, realised_pnl) VALUES ('p1','s_vod','99','1','0')");
    const statements = await rebuildPositions(ctx.d1, "p1");
    expect(statements).toHaveLength(2); // delete + one insert
    expect(rows()).toEqual([{ security_id: "s_msft", quantity: "10", avg_cost: "10", realised_pnl: "0" }]);
    await rebuildPositions(ctx.d1, "p1");
    expect(rows()).toHaveLength(1);
  });

  it("does not touch other portfolios", async () => {
    ctx.raw.exec(`INSERT INTO portfolios (portfolio_id, name) VALUES ('p2','Other');
      INSERT INTO positions (portfolio_id, security_id, quantity, avg_cost, realised_pnl) VALUES ('p2','s_vod','5','1','0')`);
    await rebuildPositions(ctx.d1, "p1");
    expect(ctx.raw.prepare("SELECT count(*) AS n FROM positions WHERE portfolio_id='p2'").get()).toEqual({ n: 1 });
  });

  it("builds statements that fold in a not-yet-stored trade, for one batch with the booking", async () => {
    const statements = await rebuildPositionStatements(ctx.d1, "p1", [
      { tradeId: "t2", securityId: "s_msft", side: "sell", quantity: "4", price: "12", tradeDate: "2026-01-02", status: "booked" },
    ]);
    const insert = ctx.d1
      .prepare(`INSERT INTO trades (trade_id,portfolio_id,security_id,side,quantity,price,trade_date,status,created_by) VALUES ('t2','p1','s_msft','sell','4','12','2026-01-02','booked','u_admin')`);
    await ctx.d1.batch([insert, ...statements]);
    expect(rows()).toEqual([{ security_id: "s_msft", quantity: "6", avg_cost: "10", realised_pnl: "8" }]);
  });

  it("keeps closed positions with their realised P&L", async () => {
    ctx.raw.exec("INSERT INTO trades (trade_id,portfolio_id,security_id,side,quantity,price,trade_date,status,created_by) VALUES ('t2','p1','s_msft','sell','10','11','2026-01-02','booked','u_admin')");
    await rebuildPositions(ctx.d1, "p1");
    expect(rows()).toEqual([{ security_id: "s_msft", quantity: "0", avg_cost: "0", realised_pnl: "10" }]);
  });
});
