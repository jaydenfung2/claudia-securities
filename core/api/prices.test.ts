// @vitest-environment node
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;

const EMAIL = { admin: undefined, view: "view@example.com", trade: "trade@example.com" } as const;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T10:00:00Z"));
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
  ctx.raw.exec(`INSERT INTO users (user_id, email, username, initials, role) VALUES ('u_trade','trade@example.com','trader','TR','trade')`);
});
afterEach(() => vi.useRealTimers());

async function call(method: string, path: string, opts: { as?: keyof typeof EMAIL; body?: unknown } = {}) {
  const app = createApp({ jwks: keys.jwks });
  const email = EMAIL[opts.as ?? "admin"];
  const headers = new Headers({ "Cf-Access-Jwt-Assertion": await keys.sign(email ? { email } : {}) });
  if (opts.body !== undefined) headers.set("Content-Type", "application/json");
  const res = await app.fetch(
    new Request(`https://pm.example.com${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }),
    makeEnv(ctx.d1),
  );
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, text, json: (text ? JSON.parse(text) : null) as any };
}

function seedSecurities() {
  ctx.raw.exec(`
    INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency) VALUES
      ('s_aapl','AAPL','XNAS','Apple','equity','USD'),
      ('s_vod','VOD','XLON','Vodafone','equity','GBX');
  `);
}

describe("prices", () => {
  it("lists newest first with a limit, 404 for an unknown security", async () => {
    seedSecurities();
    ctx.raw.exec(`INSERT INTO prices_daily VALUES ('s_aapl','2026-12-01','1','manual'),('s_aapl','2026-12-03','3','twelvedata'),('s_aapl','2026-12-02','2','manual')`);
    const r = await call("GET", "/api/market/prices/s_aapl?limit=2");
    expect(r.json).toEqual([
      { date: "2026-12-03", close: "3", source: "twelvedata" },
      { date: "2026-12-02", close: "2", source: "manual" },
    ]);
    expect((await call("GET", "/api/market/prices/s_aapl?limit=0")).status).toBe(400);
    expect((await call("GET", "/api/market/prices/nope")).status).toBe(404);
  });

  it("PUT upserts a manual close with an audit row, view role is refused", async () => {
    seedSecurities();
    ctx.raw.exec(`INSERT INTO prices_daily VALUES ('s_vod','2026-12-09','70','twelvedata')`);
    const r = await call("PUT", "/api/market/prices/s_vod/2026-12-09", { as: "trade", body: { close: "72.50" } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ date: "2026-12-09", close: "72.5", source: "manual" });
    expect(ctx.raw.prepare("SELECT close, source FROM prices_daily WHERE security_id='s_vod'").all()).toEqual([{ close: "72.5", source: "manual" }]);
    const audit = ctx.raw.prepare("SELECT feature, action, table_name, record_id, before, after FROM audit_log").all() as Record<string, string>[];
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ feature: "market", action: "price", table_name: "prices_daily", record_id: "s_vod:2026-12-09" });
    expect(JSON.parse(audit[0]?.["before"] as string)).toEqual({ date: "2026-12-09", close: "70", source: "twelvedata" });
    expect(JSON.parse(audit[0]?.["after"] as string)).toEqual({ date: "2026-12-09", close: "72.5", source: "manual" });

    // today (UK) is allowed and a new row has no "before"
    const today = await call("PUT", "/api/market/prices/s_vod/2026-12-10", { as: "trade", body: { close: 73 } });
    expect(today.status).toBe(200);
    const last = ctx.raw.prepare("SELECT before FROM audit_log ORDER BY rowid DESC LIMIT 1").get() as { before: string | null };
    expect(last.before).toBeNull();

    const view = await call("PUT", "/api/market/prices/s_vod/2026-12-09", { as: "view", body: { close: "1" } });
    expect(view.status).toBe(403);
  });

  it("PUT validates date, close and security", async () => {
    seedSecurities();
    const put = (path: string, body: unknown) => call("PUT", `/api/market/prices/${path}`, { as: "trade", body });
    expect((await put("s_vod/2026-12-11", { close: "1" })).status).toBe(400); // future
    expect((await put("s_vod/2026-02-30", { close: "1" })).status).toBe(400); // not a date
    expect((await put("s_vod/12-01-2026", { close: "1" })).status).toBe(400);
    for (const close of ["0", "-1", "abc", "1e5", "", null]) {
      expect((await put("s_vod/2026-12-09", { close })).status).toBe(400);
    }
    expect((await put("s_vod/2026-12-09", { close: "1", extra: 1 })).status).toBe(400);
    expect((await put("nope/2026-12-09", { close: "1" })).status).toBe(404);
    expect(ctx.raw.prepare("SELECT COUNT(*) AS n FROM audit_log").get()).toEqual({ n: 0 });
  });
});
