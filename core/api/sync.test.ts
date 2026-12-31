// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;

const EMAIL = { admin: undefined, pm: "pm@example.com", view: "view@example.com", trade: "trade@example.com" } as const;

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
  ctx.raw.exec(`
    INSERT INTO users (user_id, email, username, initials, role) VALUES ('u_trade','trade@example.com','trader','TR','trade');
    INSERT INTO portfolios (portfolio_id, name) VALUES ('p1', 'Main');
    INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency) VALUES
      ('s_msft','MSFT','XNAS','Microsoft Corporation','equity','USD'),
      ('s_vod','VOD','XLON','Vodafone Group Plc','equity','GBP');
    -- Seed writes bypass the routes, so give the log a first row: cursor 0 would mean "full copy".
    INSERT INTO audit_log (user_id, feature, action, table_name, record_id) VALUES ('u_admin','seed','create','portfolios','p1');
  `);
});

async function call(method: string, path: string, opts: { as?: keyof typeof EMAIL; body?: unknown } = {}) {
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, json: (await res.json()) as any };
}

const sync = (since?: number | string, as: keyof typeof EMAIL = "admin") =>
  call("GET", `/api/sync${since === undefined ? "" : `?since=${since}`}`, { as });
const book = async (extra: Record<string, unknown> = {}) => {
  const prop = await call("POST", "/api/portfolio/p1/trades", {
    as: "pm",
    body: { securityId: "s_msft", side: "buy", quantity: "100", price: "10", tradeDate: "2024-03-08", ...extra },
  });
  if (prop.status !== 201) return prop;
  return call("POST", `/api/portfolio/p1/trades/${prop.json.trade.tradeId}/approve`, { as: "pm", body: { version: 1 } });
};
const maxAudit = () => (ctx.raw.prepare("SELECT COALESCE(MAX(audit_id),0) AS m FROM audit_log").get() as { m: number }).m;

describe("GET /api/sync full copy", () => {
  it("returns every table in the shape of the read routes", async () => {
    const t = await book();
    expect(t.status).toBe(200);
    await call("PUT", "/api/market/prices/s_msft/2024-03-07", { as: "trade", body: { close: "9.5" } });
    const r = await sync();
    expect(r.status).toBe(200);
    expect(r.json.full).toBe(true);
    expect(r.json.cursor).toBe(maxAudit());
    expect(r.json.serverTime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(r.json.portfolios).toEqual((await call("GET", "/api/portfolio")).json);
    expect(r.json.securities).toEqual((await call("GET", "/api/securities?includeInactive=1")).json);
    expect(r.json.users.map((u: { username: string }) => u.username).sort()).toEqual(["gone", "jayden", "pmuser", "researcher", "trader", "viewer"]);
    expect(r.json.trades).toEqual([{ ...t.json.trade, portfolioId: "p1" }]);
    expect(r.json.positions).toEqual([{ ...t.json.position, portfolioId: "p1" }]);
    expect(r.json.pricesDaily).toEqual([
      { securityId: "s_msft", date: "2024-03-07", close: "9.5", source: "manual" },
      { securityId: "s_msft", date: "2024-03-08", close: "10", source: "trade" },
    ]);
  });

  it("treats missing, zero and invalid since as a full copy", async () => {
    for (const since of [undefined, 0, "abc", "-3", "1.5"]) {
      expect((await sync(since)).json.full).toBe(true);
    }
  });

  it("includes closed positions", async () => {
    const t = await book();
    await call("POST", `/api/portfolio/p1/trades/${t.json.trade.tradeId}/cancel`, { as: "pm", body: { version: t.json.trade.version } });
    const r = await sync();
    expect(r.json.trades[0].status).toBe("cancelled");
    expect(r.json.positions.every((p: { quantity: string }) => p.quantity === "0")).toBe(true);
  });
});

describe("GET /api/sync incremental", () => {
  it("returns a booked trade, its position and the new cursor", async () => {
    const before = (await sync()).json.cursor;
    const t = await book();
    const r = await sync(before);
    expect(r.json.full).toBe(false);
    expect(r.json.cursor).toBe(maxAudit());
    expect(r.json.cursor).toBeGreaterThan(before);
    expect(r.json.trades).toEqual([{ ...t.json.trade, portfolioId: "p1" }]);
    expect(r.json.positions).toEqual([{ ...t.json.position, portfolioId: "p1" }]);
    expect(r.json.securities).toEqual([]);
    expect(r.json.users).toEqual([]);
    expect(r.json.portfolios).toEqual([]);
  });

  it("reports a flat position after the only trade is cancelled", async () => {
    const t = await book();
    const cursor = (await sync()).json.cursor;
    await call("POST", `/api/portfolio/p1/trades/${t.json.trade.tradeId}/cancel`, { as: "pm", body: { version: t.json.trade.version } });
    const r = await sync(cursor);
    expect(r.json.trades.map((x: { status: string }) => x.status)).toEqual(["cancelled"]);
    expect(r.json.positions).toHaveLength(1);
    expect(r.json.positions[0]).toMatchObject({ portfolioId: "p1", securityId: "s_msft", quantity: "0" });
  });

  it("returns an edited security and an edited user", async () => {
    const cursor = (await sync()).json.cursor;
    const s = await call("PATCH", "/api/securities/s_vod", { body: { version: 1, name: "Vodafone Renamed" } });
    expect(s.status).toBe(200);
    const u = await call("PATCH", "/api/users/u_view", { body: { version: 1, initials: "vv" } });
    expect(u.status).toBe(200);
    const r = await sync(cursor);
    expect(r.json.full).toBe(false);
    expect(r.json.securities).toEqual([s.json]);
    expect(r.json.users).toHaveLength(1);
    expect(r.json.users[0]).toMatchObject({ userId: "u_view", initials: "VV", version: 2, email: "view@example.com" });
    expect(r.json.cursor).toBe(maxAudit());
  });

  it("returns changed prices", async () => {
    const cursor = (await sync()).json.cursor;
    await call("PUT", "/api/market/prices/s_vod/2024-03-07", { as: "trade", body: { close: "1.25" } });
    const r = await sync(cursor);
    expect(r.json.pricesDaily).toEqual([{ securityId: "s_vod", date: "2024-03-07", close: "1.25", source: "manual" }]);
  });

  it("returns the same cursor and empty lists when nothing changed", async () => {
    await book();
    const cursor = maxAudit();
    const r = await sync(cursor);
    expect(r.json).toMatchObject({
      cursor,
      full: false,
      portfolios: [],
      securities: [],
      trades: [],
      positions: [],
      users: [],
      pricesDaily: [],
    });
  });

  it("falls back to a full copy past 2000 changes", async () => {
    const stmt = ctx.raw.prepare(
      "INSERT INTO audit_log (user_id, feature, action, table_name, record_id) VALUES ('u_admin','x','y','layouts', ?)",
    );
    for (let i = 0; i < 2001; i++) stmt.run(`r${i}`);
    const r = await sync(1);
    expect(r.json.full).toBe(true);
    expect(r.json.cursor).toBe(maxAudit());
    const edge = await sync(maxAudit() - 2000);
    expect(edge.json.full).toBe(false);
  });

  it("falls back to a full copy when the cursor is ahead of the server", async () => {
    const r = await sync(maxAudit() + 50);
    expect(r.json.full).toBe(true);
  });
});

describe("GET /api/sync users", () => {
  it("omits email for non-admins and keeps it for admins", async () => {
    for (const since of [undefined, 0]) {
      const view = await sync(since, "view");
      expect(view.status).toBe(200);
      expect(view.json.users.length).toBe(6);
      for (const u of view.json.users) expect(u).not.toHaveProperty("email");
    }
    const cursor = maxAudit();
    await call("PATCH", "/api/users/u_trade", { body: { version: 1, initials: "tt" } });
    const inc = await sync(cursor, "trade");
    expect(inc.json.users).toHaveLength(1);
    expect(inc.json.users[0]).not.toHaveProperty("email");
    const admin = await sync();
    expect(admin.json.users.every((u: { email?: string }) => typeof u.email === "string")).toBe(true);
  });
});
