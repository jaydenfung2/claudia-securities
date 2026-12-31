// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";
import { addBusinessDays, ukToday } from "./trades";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;

const EMAIL = {
  admin: undefined,
  pm: "pm@example.com",
  research: "research@example.com",
  view: "view@example.com",
  trade: "trade@example.com",
} as const;
const PF = "/api/portfolio/p1";

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
  ctx.raw.exec(`
    INSERT INTO users (user_id, email, username, initials, role) VALUES ('u_trade','trade@example.com','trader','TR','trade');
    INSERT INTO portfolios (portfolio_id, name) VALUES ('p1', 'Main');
    INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency) VALUES
      ('s_msft','MSFT','XNAS','Microsoft Corporation','equity','USD'),
      ('s_vod','VOD','XLON','Vodafone Group Plc','equity','GBP'),
      ('s_dead','DEAD','XLON','Dead Line','equity','GBP');
    UPDATE securities SET active = 0 WHERE security_id = 's_dead';
  `);
});

async function call(method: string, path: string, opts: { as?: keyof typeof EMAIL; body?: unknown } = {}) {
  const app = createApp({ jwks: keys.jwks });
  const email = EMAIL[opts.as ?? "pm"];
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, json: (await res.json()) as any };
}

const buy = (extra: Record<string, unknown> = {}) => ({
  securityId: "s_msft", side: "buy", quantity: "100", price: "10", tradeDate: "2024-03-08", ...extra,
});
const propose = (extra: Record<string, unknown> = {}, as: keyof typeof EMAIL = "pm") =>
  call("POST", `${PF}/trades`, { as, body: buy(extra) });
const book = async (extra: Record<string, unknown> = {}) => {
  const prop = await propose(extra, "pm");
  if (prop.status !== 201) return prop;
  return call("POST", `${PF}/trades/${prop.json.trade.tradeId}/approve`, { as: "pm", body: { version: 1 } });
};
const count = (table: string) => (ctx.raw.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const rows = (sql: string) => ctx.raw.prepare(sql).all();

describe("business days", () => {
  it("skips Saturday and Sunday only", () => {
    expect(addBusinessDays("2024-03-08", 2)).toBe("2024-03-12"); // Fri -> Tue
    expect(addBusinessDays("2024-03-06", 2)).toBe("2024-03-08"); // Wed -> Fri
    expect(addBusinessDays("2024-03-09", 2)).toBe("2024-03-12"); // Sat -> Tue
  });
});

describe("GET /api/securities", () => {
  it("lists active securities by symbol, exchange, with the full shape", async () => {
    const { status, json } = await call("GET", "/api/securities", { as: "view" });
    expect(status).toBe(200);
    expect(json.map((s: { symbol: string }) => s.symbol)).toEqual(["MSFT", "VOD"]);
    expect(json[0]).toEqual({
      securityId: "s_msft", symbol: "MSFT", exchange: "XNAS", name: "Microsoft Corporation", assetClass: "equity",
      currency: "USD", isin: null, active: true, version: 1,
    });
  });
  it("includes inactive on request and pages", async () => {
    const all = await call("GET", "/api/securities?includeInactive=1");
    expect(all.json.map((s: { symbol: string }) => s.symbol)).toEqual(["DEAD", "MSFT", "VOD"]);
    expect(all.json[0].active).toBe(false);
    const page = await call("GET", "/api/securities?includeInactive=1&limit=1&offset=1");
    expect(page.json.map((s: { symbol: string }) => s.symbol)).toEqual(["MSFT"]);
    expect((await call("GET", "/api/securities?limit=0")).status).toBe(400);
    expect((await call("GET", "/api/securities?offset=-1")).status).toBe(400);
  });
});

describe("POST /api/portfolio/:id/trades", () => {
  it("proposes trades for pm and admin without auto-signing off, then books on manual approve", async () => {
    const pmProp = await propose({ quantity: 100.5, price: "10.500", fees: "1.0", note: " first " }, "pm");
    expect(pmProp.status).toBe(201);
    expect(pmProp.json.trade).toMatchObject({
      securityId: "s_msft", symbol: "MSFT", side: "buy", quantity: "100.5", price: "10.5", fees: "1",
      tradeDate: "2024-03-08", settleDate: "2024-03-12", status: "proposed", supersedes: null, note: "first",
      createdBy: "pmuser", proposedBy: "pmuser", approvedBy: null, approvedAt: null, version: 1,
    });
    expect((await call("GET", `${PF}/positions`, { as: "view" })).json).toEqual([]);
    expect(rows("SELECT user_id, feature, action, table_name, record_id FROM audit_log")).toEqual([
      { user_id: "u_pm", feature: "trade", action: "propose", table_name: "trades", record_id: pmProp.json.trade.tradeId },
    ]);

    const adminProp = await propose({ quantity: "5", price: "10" }, "admin");
    expect(adminProp.status).toBe(201);
    expect(adminProp.json.trade).toMatchObject({
      status: "proposed",
      approvedBy: null,
      approvedAt: null,
      version: 1,
    });

    const approved = await call("POST", `${PF}/trades/${pmProp.json.trade.tradeId}/approve`, { as: "pm", body: { version: 1 } });
    expect(approved.status).toBe(200);
    expect(approved.json.trade).toMatchObject({
      securityId: "s_msft", symbol: "MSFT", side: "buy", quantity: "100.5", price: "10.5", fees: "1",
      tradeDate: "2024-03-08", settleDate: "2024-03-12", status: "booked", supersedes: null, note: "first",
      createdBy: "pmuser", proposedBy: "pmuser", approvedBy: "pmuser", version: 2,
    });
    expect(approved.json.position).toMatchObject({ securityId: "s_msft", symbol: "MSFT", quantity: "100.5", avgCost: "10.5", realisedPnl: "-1" });
    const list = await call("GET", `${PF}/positions`, { as: "view" });
    expect(list.json).toHaveLength(1);
    expect(list.json[0]).toEqual(approved.json.position);
    const trades = await call("GET", `${PF}/trades`, { as: "view" });
    expect(trades.json.find((t: { tradeId: string }) => t.tradeId === pmProp.json.trade.tradeId)).toEqual(approved.json.trade);
  });

  it("defaults fees to 0 and honours an explicit settle date", async () => {
    const r = await propose({ settleDate: "2024-03-08" });
    expect(r.json.trade).toMatchObject({ fees: "0", settleDate: "2024-03-08" });
    expect((await propose({ settleDate: "2024-03-07" })).status).toBe(400);
  });

  it("is forbidden for the view role", async () => {
    const r = await call("POST", `${PF}/trades`, { as: "view", body: buy() });
    expect(r.status).toBe(403);
    expect(r.json.error.message).toMatch(/Needs trade/);
    expect(count("trades")).toBe(0);
  });

  it("rejects a future trade date, accepts today", async () => {
    const tomorrow = new Date(Date.now() + 36 * 3600_000).toISOString().slice(0, 10);
    expect(tomorrow > ukToday()).toBe(true);
    const r = await propose({ tradeDate: tomorrow });
    expect(r.status).toBe(400);
    expect((await propose({ tradeDate: ukToday() })).status).toBe(201);
  });

  it("defaults settlement to T+2 business days over a weekend", async () => {
    expect((await propose({ tradeDate: "2024-03-08" })).json.trade.settleDate).toBe("2024-03-12");
  });

  it("rejects unknown and inactive securities", async () => {
    expect((await propose({ securityId: "nope" })).status).toBe(404);
    expect((await propose({ securityId: "s_dead" })).status).toBe(400);
    expect(count("trades")).toBe(0);
  });

  it("404s for an unknown portfolio", async () => {
    expect((await call("POST", "/api/portfolio/nope/trades", { body: buy() })).status).toBe(404);
  });

  it("rejects created_by, unknown fields and bad numbers", async () => {
    expect((await propose({ createdBy: "u_admin" })).status).toBe(400);
    expect((await propose({ created_by: "u_admin" })).status).toBe(400);
    expect((await propose({ bogus: 1 })).status).toBe(400);
    for (const bad of [{ quantity: "0" }, { quantity: "-1" }, { quantity: "abc" }, { quantity: 1e-9 }, { price: "-1" }, { fees: "-0.1" }, { side: "hold" }, { tradeDate: "2024-02-30" }]) {
      expect((await propose(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await propose({ price: "0" })).status).toBe(201);
    expect(count("trades")).toBe(1);
  });
});

describe("amend", () => {
  it("creates a superseding trade and positions reflect only the new one", async () => {
    const first = (await book()).json.trade;
    const r = await call("POST", `${PF}/trades/${first.tradeId}/amend`, { body: buy({ version: first.version, quantity: "40", price: "12" }) });
    expect(r.status).toBe(201);
    expect(r.json.trade).toMatchObject({ supersedes: first.tradeId, status: "booked", quantity: "40", version: 1 });
    expect(r.json.position).toMatchObject({ quantity: "40", avgCost: "12" });
    const all = (await call("GET", `${PF}/trades`)).json;
    expect(all.find((t: { tradeId: string }) => t.tradeId === first.tradeId)).toMatchObject({ status: "amended", version: first.version + 1 });
    expect((await call("GET", `${PF}/positions`)).json).toHaveLength(1);
    const audit = rows("SELECT action, record_id FROM audit_log ORDER BY audit_id");
    expect(audit).toEqual([
      { action: "propose", record_id: first.tradeId },
      { action: "approve", record_id: first.tradeId },
      { action: "update", record_id: first.tradeId },
      { action: "create", record_id: r.json.trade.tradeId },
    ]);
  });

  it("can move a trade to another security", async () => {
    const first = (await book()).json.trade;
    const r = await call("POST", `${PF}/trades/${first.tradeId}/amend`, { body: buy({ version: first.version, securityId: "s_vod" }) });
    expect(r.json.position).toMatchObject({ symbol: "VOD", quantity: "100" });
    expect((await call("GET", `${PF}/positions`)).json.map((p: { symbol: string }) => p.symbol)).toEqual(["VOD"]);
  });

  it("returns 409 on a stale version and writes nothing", async () => {
    const first = (await book()).json.trade;
    const snapshot = () => JSON.stringify([rows("SELECT * FROM trades"), rows("SELECT * FROM positions"), rows("SELECT * FROM audit_log")]);
    const before = snapshot();
    const r = await call("POST", `${PF}/trades/${first.tradeId}/amend`, { body: buy({ version: 7, quantity: "1" }) });
    expect(r.status).toBe(409);
    expect(snapshot()).toBe(before);
  });

  it("a second amend with the same version loses (first save wins)", async () => {
    const first = (await book()).json.trade;
    const a = await call("POST", `${PF}/trades/${first.tradeId}/amend`, { body: buy({ version: first.version, quantity: "5" }) });
    const b = await call("POST", `${PF}/trades/${first.tradeId}/amend`, { body: buy({ version: first.version, quantity: "6" }) });
    expect([a.status, b.status]).toEqual([201, 409]);
    expect(count("trades")).toBe(2);
    expect((await call("GET", `${PF}/positions`)).json[0].quantity).toBe("5");
  });

  it("fails the whole batch when another writer wins between read and write", async () => {
    // Simulate a race: the version changes after the handler's read but before the batch runs.
    const first = (await book()).json.trade;
    const realBatch = ctx.d1.batch.bind(ctx.d1);
    let raced = false;
    ctx.d1.batch = (async (stmts: D1PreparedStatement[]) => {
      if (!raced) {
        raced = true;
        ctx.raw.exec(`UPDATE trades SET status = 'cancelled', version = version + 1 WHERE trade_id = '${first.tradeId}'`);
      }
      return realBatch(stmts);
    }) as typeof ctx.d1.batch;
    const r = await call("POST", `${PF}/trades/${first.tradeId}/amend`, { body: buy({ version: first.version }) });
    expect(r.status).toBe(409);
    expect(count("trades")).toBe(1);
    expect(count("audit_log")).toBe(2);
  });

  it("is forbidden for view, 404 for an unknown trade, 409 for an amended or cancelled one", async () => {
    const first = (await book()).json.trade;
    expect((await call("POST", `${PF}/trades/${first.tradeId}/amend`, { as: "view", body: buy({ version: first.version }) })).status).toBe(403);
    expect((await call("POST", `${PF}/trades/nope/amend`, { body: buy({ version: 1 }) })).status).toBe(404);
    await call("POST", `${PF}/trades/${first.tradeId}/amend`, { body: buy({ version: first.version }) });
    // old trade is now amended (version 3)
    const again = await call("POST", `${PF}/trades/${first.tradeId}/amend`, { body: buy({ version: first.version + 1 }) });
    expect(again.status).toBe(409);
    expect(again.json.error.message).toMatch(/already amended/);
  });
});

describe("cancel", () => {
  it("removes the effect from positions and audits", async () => {
    await book({ quantity: "10" });
    const second = (await book({ quantity: "5", price: "20" })).json.trade;
    const r = await call("POST", `${PF}/trades/${second.tradeId}/cancel`, { body: { version: second.version } });
    expect(r.status).toBe(200);
    expect(r.json.trade).toMatchObject({ tradeId: second.tradeId, status: "cancelled", version: second.version + 1 });
    expect(r.json.position).toMatchObject({ quantity: "10", avgCost: "10" });
    expect(rows("SELECT action FROM audit_log ORDER BY audit_id").map((a) => (a as { action: string }).action)).toEqual([
      "propose", "approve", "propose", "approve", "cancel",
    ]);
  });

  it("returns a flat position when the only trade is cancelled", async () => {
    const t = (await book()).json.trade;
    const r = await call("POST", `${PF}/trades/${t.tradeId}/cancel`, { body: { version: t.version } });
    expect(r.json.position).toMatchObject({ securityId: "s_msft", quantity: "0", avgCost: "0", realisedPnl: "0" });
    expect((await call("GET", `${PF}/positions?all=1`)).json).toEqual([]);
  });

  it("rejects stale versions (nothing written), repeat cancels, and cancelled or amended trades", async () => {
    const t = (await book()).json.trade;
    const stale = await call("POST", `${PF}/trades/${t.tradeId}/cancel`, { body: { version: 3 } });
    expect(stale.status).toBe(409);
    expect(count("audit_log")).toBe(2);
    expect((await call("POST", `${PF}/trades/${t.tradeId}/cancel`, { as: "view", body: { version: t.version } })).status).toBe(403);
    expect((await call("POST", `${PF}/trades/${t.tradeId}/cancel`, { body: { version: t.version } })).status).toBe(200);
    const again = await call("POST", `${PF}/trades/${t.tradeId}/cancel`, { body: { version: t.version + 1 } });
    expect(again.status).toBe(409);
    expect((await call("POST", `${PF}/trades/${t.tradeId}/amend`, { body: buy({ version: t.version + 1 }) })).status).toBe(409);

    const t2 = (await book()).json.trade;
    await call("POST", `${PF}/trades/${t2.tradeId}/amend`, { body: buy({ version: t2.version }) });
    expect((await call("POST", `${PF}/trades/${t2.tradeId}/cancel`, { body: { version: t2.version + 1 } })).status).toBe(409);
    expect((await call("POST", `${PF}/trades/${t2.tradeId}/cancel`, { body: { version: t2.version + 1, extra: 1 } })).status).toBe(400);
  });
});

describe("GET /api/portfolio/:id/trades filters", () => {
  it("filters by securityId, date and status and still pages", async () => {
    const a = (await book({ tradeDate: "2024-03-08" })).json.trade;
    await book({ securityId: "s_vod", tradeDate: "2024-03-07" });
    await book({ tradeDate: "2024-03-07", quantity: "3" });
    await call("POST", `${PF}/trades/${a.tradeId}/cancel`, { body: { version: a.version } });
    const ids = async (q: string) => (await call("GET", `${PF}/trades?${q}`)).json.map((t: { symbol: string; tradeDate: string; status: string }) => `${t.symbol}/${t.tradeDate}/${t.status}`);
    expect(await ids("securityId=s_vod")).toEqual(["VOD/2024-03-07/booked"]);
    expect(await ids("date=2024-03-07")).toHaveLength(2);
    expect(await ids("status=cancelled")).toEqual(["MSFT/2024-03-08/cancelled"]);
    expect(await ids("securityId=s_msft&date=2024-03-07&status=booked")).toEqual(["MSFT/2024-03-07/booked"]);
    const p1 = (await call("GET", `${PF}/trades?securityId=s_msft&limit=1`)).json;
    const p2 = (await call("GET", `${PF}/trades?securityId=s_msft&limit=1&before=${p1[0].tradeId}`)).json;
    expect([p1[0].tradeDate, p2[0].tradeDate]).toEqual(["2024-03-08", "2024-03-07"]);
    expect((await call("GET", `${PF}/trades?date=junk`)).status).toBe(400);
    expect((await call("GET", `${PF}/trades?status=junk`)).status).toBe(400);
  });
});

describe("POST /api/securities/promote", () => {
  const body = { symbol: "aapl", exchange: "xnas", name: "Apple Inc", assetClass: "equity", currency: "usd" };
  it("creates a security (201) with an audit row, then returns it unchanged (200)", async () => {
    const a = await call("POST", "/api/securities/promote", { as: "trade", body });
    expect(a.status).toBe(201);
    expect(a.json).toMatchObject({ symbol: "AAPL", exchange: "XNAS", currency: "USD", isin: null, active: true, version: 1 });
    expect(rows("SELECT * FROM audit_log WHERE table_name = 'securities' AND record_id = '" + a.json.securityId + "'")).toHaveLength(1);
    const b = await call("POST", "/api/securities/promote", { as: "trade", body: { ...body, name: "Other" } });
    expect(b.status).toBe(200);
    expect(b.json).toEqual(a.json);
    expect(count("securities")).toBe(4);
  });
  it("returns an existing inactive row as is", async () => {
    const r = await call("POST", "/api/securities/promote", {
      as: "trade", body: { ...body, symbol: "DEAD", exchange: "XLON" },
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ securityId: "s_dead", active: false });
  });
  it("needs trade role and a valid body", async () => {
    expect((await call("POST", "/api/securities/promote", { as: "view", body })).status).toBe(403);
    expect((await call("POST", "/api/securities/promote", { as: "trade", body: { ...body, extra: 1 } })).status).toBe(400);
    expect((await call("POST", "/api/securities/promote", { as: "trade", body: { ...body, currency: "US" } })).status).toBe(400);
  });
});

describe("portfolio settings PATCH and trade FX settlement", () => {
  it("updates startingCapital, inceptionDate and benchmarkSymbol with optimistic locking (pm only)", async () => {
    const list0 = await call("GET", "/api/portfolio", { as: "view" });
    expect(list0.json[0]).toMatchObject({ startingCapital: "10000", benchmarkSymbol: "SPY", version: 1 });
    const traderForbidden = await call("PATCH", PF, { as: "trade", body: { version: 1, startingCapital: "5000" } });
    expect(traderForbidden.status).toBe(403);
    const patched = await call("PATCH", PF, {
      as: "pm",
      body: { version: 1, startingCapital: "25000", inceptionDate: "2026-10-26", benchmarkSymbol: "qqq" },
    });
    expect(patched.status).toBe(200);
    expect(patched.json).toMatchObject({ startingCapital: "25000", inceptionDate: "2026-10-26", benchmarkSymbol: "QQQ", version: 2 });
    const stale = await call("PATCH", PF, { as: "pm", body: { version: 1, startingCapital: "5000" } });
    expect(stale.status).toBe(409);
    const forbidden = await call("PATCH", PF, { as: "view", body: { version: 2, startingCapital: "5000" } });
    expect(forbidden.status).toBe(403);
  });

  it("logs trade price and FX rate into prices_daily/fx_daily and creates/reverses linked CASH:USD legs atomically", async () => {
    const r = await book({
      quantity: "2",
      price: "100",
      fees: "5",
      fxRate: "0.78",
      settlementCurrency: "USD",
      fxPolicy: "overdraft",
      sizingMode: "gbp_notional",
      execPriceSource: "yahoo",
    });
    expect(r.status).toBe(200);
    expect(r.json.trade).toMatchObject({
      fxRate: "0.78",
      settlementCurrency: "USD",
      sizingMode: "gbp_notional",
      execPriceSource: "yahoo",
    });
    const positions = (await call("GET", `${PF}/positions`)).json;
    const cashUsd = positions.find((p: { exchange: string; symbol: string }) => p.exchange === "CASH" && p.symbol === "USD");
    expect(cashUsd).toMatchObject({ quantity: "-205", avgCost: "0.78" });
    const pxRows = rows("SELECT close, source FROM prices_daily WHERE security_id = 's_msft' AND date = '2024-03-08'");
    expect(pxRows).toEqual([{ close: "100", source: "yahoo" }]);
    const fxRows = rows("SELECT pair, rate FROM fx_daily WHERE pair = 'USDGBP' AND date = '2024-03-08'");
    expect(fxRows).toEqual([{ pair: "USDGBP", rate: "0.78" }]);

    // Cancelling the equity trade reverses the linked CASH:USD leg atomically.
    const cancelRes = await call("POST", `${PF}/trades/${r.json.trade.tradeId}/cancel`, { body: { version: r.json.trade.version } });
    expect(cancelRes.status).toBe(200);
    const afterCancel = (await call("GET", `${PF}/positions`)).json;
    expect(afterCancel).toEqual([]);
  });

  it("replaces the linked CASH:USD leg on amend", async () => {
    const first = (await book({ quantity: "2", price: "100", fxRate: "0.78", settlementCurrency: "USD", fxPolicy: "overdraft" })).json.trade;
    const amendRes = await call("POST", `${PF}/trades/${first.tradeId}/amend`, {
      body: buy({ version: first.version, quantity: "3", price: "110", fxRate: "0.80", settlementCurrency: "USD", fxPolicy: "overdraft" }),
    });
    expect(amendRes.status).toBe(201);
    const positions = (await call("GET", `${PF}/positions`)).json;
    const cashUsd = positions.find((p: { exchange: string; symbol: string }) => p.exchange === "CASH" && p.symbol === "USD");
    expect(cashUsd).toMatchObject({ quantity: "-330", avgCost: "0.8" });
  });
});

describe("trade proposal and PM sign-off workflow", () => {
  it("trade role proposes without moving positions, PM approves and books linked FX leg with usernames", async () => {
    const prop = await call("POST", `${PF}/trades`, {
      as: "trade",
      body: buy({ quantity: "2", price: "100", fees: "5", fxRate: "0.78", settlementCurrency: "USD", fxPolicy: "topup" }),
    });
    expect(prop.status).toBe(201);
    expect(prop.json.trade).toMatchObject({
      status: "proposed",
      proposedBy: "trader",
      approvedBy: null,
      rejectedBy: null,
      version: 1,
    });
    expect((await call("GET", `${PF}/positions`)).json).toEqual([]);
    expect(count("prices_daily")).toBe(0);

    // Trader cannot approve, reject, amend, or cancel a booked trade.
    expect((await call("POST", `${PF}/trades/${prop.json.trade.tradeId}/approve`, { as: "trade", body: { version: 1 } })).status).toBe(403);
    expect((await call("POST", `${PF}/trades/${prop.json.trade.tradeId}/reject`, { as: "trade", body: { version: 1 } })).status).toBe(403);

    // PM approves -> books trade, creates linked CASH:USD leg, rebuilds positions, logs fills.
    const appRes = await call("POST", `${PF}/trades/${prop.json.trade.tradeId}/approve`, { as: "pm", body: { version: 1 } });
    expect(appRes.status).toBe(200);
    expect(appRes.json.trade).toMatchObject({
      status: "booked",
      proposedBy: "trader",
      approvedBy: "pmuser",
      version: 2,
    });
    expect(typeof appRes.json.trade.approvedAt).toBe("string");
    const positions = (await call("GET", `${PF}/positions`)).json;
    expect(positions.find((p: { symbol: string }) => p.symbol === "MSFT")).toMatchObject({ quantity: "2", avgCost: "100", realisedPnl: "-5" });
    expect(rows("SELECT quantity FROM trades WHERE fx_policy = 'funding'")).toEqual([{ quantity: "205" }]);
    expect(count("prices_daily")).toBe(1);

    // Trader cannot amend or cancel a booked trade.
    expect((await call("POST", `${PF}/trades/${prop.json.trade.tradeId}/amend`, { as: "trade", body: buy({ version: 2 }) })).status).toBe(403);
    expect((await call("POST", `${PF}/trades/${prop.json.trade.tradeId}/cancel`, { as: "trade", body: { version: 2 } })).status).toBe(403);
  });

  it("PM can reject a proposal with a reason without affecting positions", async () => {
    const prop = (await call("POST", `${PF}/trades`, { as: "trade", body: buy() })).json.trade;
    const rej = await call("POST", `${PF}/trades/${prop.tradeId}/reject`, { as: "pm", body: { version: 1, reason: "Position size too large" } });
    expect(rej.status).toBe(200);
    expect(rej.json.trade).toMatchObject({
      status: "rejected",
      proposedBy: "trader",
      approvedBy: null,
      rejectedBy: "pmuser",
      rejectionReason: "Position size too large",
      version: 2,
    });
    expect((await call("GET", `${PF}/positions`)).json).toEqual([]);
  });

  it("trader can withdraw their own proposed trade", async () => {
    const prop = (await call("POST", `${PF}/trades`, { as: "trade", body: buy() })).json.trade;
    const w = await call("POST", `${PF}/trades/${prop.tradeId}/cancel`, { as: "trade", body: { version: 1 } });
    expect(w.status).toBe(200);
    expect(w.json.trade).toMatchObject({ status: "cancelled", proposedBy: "trader", version: 2 });
    expect((await call("GET", `${PF}/positions`)).json).toEqual([]);
  });
});

describe("FX funding controls", () => {
  const order = { quantity: "0.045274", price: "141.22", fxRate: "0.78181", settlementCurrency: "USD" };
  it("blocks an unfunded debit and trader overrides, including at approval", async () => {
    const pmProp = await propose(order, "pm");
    expect(pmProp.status).toBe(201);
    expect(pmProp.json.trade.status).toBe("proposed");
    expect((await call("POST", `${PF}/trades/${pmProp.json.trade.tradeId}/approve`, { body: { version: 1 } })).status).toBe(400);
    expect(rows("SELECT status FROM trades")).toEqual([{ status: "proposed" }]);

    expect((await call("POST", PF + "/trades", { as: "trade", body: buy({ ...order, fxPolicy: "overdraft" }) })).status).toBe(403);
    const prop = await call("POST", PF + "/trades", { as: "trade", body: buy(order) });
    expect((await call("POST", PF + "/trades/" + prop.json.trade.tradeId + "/approve", { body: { version: 1 } })).status).toBe(400);
    expect(rows("SELECT status FROM trades")).toEqual([{ status: "proposed" }, { status: "proposed" }]);
  });
  it("preserves a pre-existing deficit and prevents independent edits of automatic legs", async () => {
    await book({ ...order, fxPolicy: "overdraft" });
    const r = await book({ ...order, fxPolicy: "topup" });
    expect(r.status).toBe(200);
    expect(rows("SELECT quantity FROM positions WHERE security_id = 'sec_cash_usd'")).toEqual([{ quantity: "-6.39359428" }]);
    const funding = rows("SELECT trade_id FROM trades WHERE fx_policy = 'funding'")[0]!;
    const path = PF + "/trades/" + funding.trade_id;
    expect((await call("POST", path + "/cancel", { body: { version: 1 } })).status).toBe(400);
    expect((await call("POST", path + "/amend", { body: buy({ version: 1 }) })).status).toBe(400);
  });

  it("funds just the missing amount and reverses both legs together", async () => {
    ctx.raw.exec("INSERT INTO securities (security_id,symbol,exchange,name,asset_class,currency) VALUES ('usd','USD','CASH','USD Cash','cash','GBP')");
    const deposit = await book({ securityId: "usd", quantity: "1", price: "0.78" });
    expect((await book({ securityId: "usd", side: "sell", quantity: "2" })).status).toBe(400);
    const r = await book({ ...order, fxPolicy: "topup" });
    expect(r.status).toBe(200);
    expect(rows("SELECT quantity FROM trades WHERE fx_policy = 'funding'")).toEqual([{ quantity: "5.39359428" }]);
    const cancel = (id: string, version: number) => call("POST", PF + "/trades/" + id + "/cancel", { body: { version } });
    expect((await cancel(deposit.json.trade.tradeId, deposit.json.trade.version)).status).toBe(400);
    const amend = await call("POST", PF + "/trades/" + r.json.trade.tradeId + "/amend", { body: buy({ ...order, fxPolicy: "topup", version: r.json.trade.version, fees: "1" }) });
    expect(amend.status).toBe(201);
    expect(rows("SELECT quantity FROM trades WHERE fx_policy = 'funding' AND status = 'booked'")).toEqual([{ quantity: "6.39359428" }]);
    expect((await cancel(amend.json.trade.tradeId, amend.json.trade.version)).status).toBe(200);
    expect(rows("SELECT quantity FROM positions WHERE security_id = 'usd'")).toEqual([{ quantity: "1" }]);
  });
});
