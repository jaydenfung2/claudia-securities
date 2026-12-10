// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;

const EMAIL = { admin: undefined, view: "view@example.com", trade: "trade@example.com" } as const;

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
  ctx.raw.exec(`INSERT INTO users (user_id, email, username, initials, role) VALUES ('u_trade','trade@example.com','trader','TR','trade')`);
  ctx.raw.exec(`
    INSERT INTO security_directory (directory_id, symbol, exchange, name, asset_class, source, last_seen) VALUES
      ('XNAS:NV',   'NV',   'XNAS', 'Nv Holdings',               'equity', 'nasdaqtrader', '2026-12-01T00:00:00Z'),
      ('XNAS:NVDA', 'NVDA', 'XNAS', 'NVIDIA Corporation',        'equity', 'nasdaqtrader', '2026-12-01T00:00:00Z'),
      ('XNYS:NVDA', 'NVDA', 'XNYS', 'NVIDIA NYSE listing',       'equity', 'nasdaqtrader', '2026-12-01T00:00:00Z'),
      ('XNAS:NVDL', 'NVDL', 'XNAS', 'GraniteShares 2x Long',     'etf',    'nasdaqtrader', '2026-12-01T00:00:00Z'),
      ('XNAS:NVAX', 'NVAX', 'XNAS', 'Novavax Inc',               'equity', 'nasdaqtrader', '2026-12-01T00:00:00Z'),
      ('XNAS:GPUS', 'GPUS', 'XNAS', 'Maker of nvidia style gpus','equity', 'nasdaqtrader', '2026-12-01T00:00:00Z'),
      ('XNAS:OLD',  'NVOLD','XNAS', 'Delisted Nv Corp',          'equity', 'nasdaqtrader', '2026-11-01T00:00:00Z'),
      ('XNAS:A_B',  'A_B',  'XNAS', 'Underscore Co',             'equity', 'nasdaqtrader', '2026-12-01T00:00:00Z'),
      ('XNAS:AXB',  'AXB',  'XNAS', 'Wildcard Victim',           'equity', 'nasdaqtrader', '2026-12-01T00:00:00Z'),
      ('XNYS:BRK.B','BRK.B','XNYS', 'Berkshire Hathaway B',      'equity', 'nasdaqtrader', '2026-12-01T00:00:00Z');
    UPDATE security_directory SET active = 0 WHERE directory_id = 'XNAS:OLD';
  `);
});

async function call(method: string, path: string, opts: { as?: keyof typeof EMAIL; body?: unknown } = {}) {
  const app = createApp({ jwks: keys.jwks });
  const email = EMAIL[opts.as ?? "trade"];
  const headers = new Headers({ "Cf-Access-Jwt-Assertion": await keys.sign(email ? { email } : {}) });
  const res = await app.fetch(
    new Request(`https://pm.example.com${path}`, { method, headers }),
    makeEnv(ctx.d1),
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, json: (await res.json()) as any };
}

const ids = (json: { directoryId: string }[]) => json.map((h) => h.directoryId);
const count = (table: string) => (ctx.raw.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("GET /api/directory/search", () => {
  it("orders exact symbol, then prefix (shorter first), then name matches", async () => {
    const { status, json } = await call("GET", "/api/directory/search?q=nv", { as: "view" });
    expect(status).toBe(200);
    expect(ids(json)).toEqual(["XNAS:NV", "XNAS:NVAX", "XNAS:NVDA", "XNYS:NVDA", "XNAS:NVDL", "XNAS:GPUS"]);
    expect(json[2]).toEqual({
      directoryId: "XNAS:NVDA", symbol: "NVDA", exchange: "XNAS", name: "NVIDIA Corporation",
      assetClass: "equity", currency: "USD", securityId: null,
    });
    expect(json[4].assetClass).toBe("etf");
  });

  it("puts an exact match ahead of other prefix matches", async () => {
    const { json } = await call("GET", "/api/directory/search?q=NVDA");
    expect(ids(json).slice(0, 2)).toEqual(["XNAS:NVDA", "XNYS:NVDA"]);
  });

  it("finds by name words", async () => {
    const { json } = await call("GET", "/api/directory/search?q=novavax");
    expect(ids(json)).toEqual(["XNAS:NVAX"]);
  });

  it("hides inactive rows", async () => {
    const { json } = await call("GET", "/api/directory/search?q=nvold");
    expect(json).toEqual([]);
    const byName = await call("GET", "/api/directory/search?q=delisted");
    expect(byName.json).toEqual([]);
  });

  it("returns [] for an empty query and respects limit", async () => {
    expect((await call("GET", "/api/directory/search")).json).toEqual([]);
    expect((await call("GET", "/api/directory/search?q=%20%20")).json).toEqual([]);
    const two = await call("GET", "/api/directory/search?q=nv&limit=2");
    expect(ids(two.json)).toEqual(["XNAS:NV", "XNAS:NVAX"]);
    expect((await call("GET", "/api/directory/search?q=nv&limit=0")).status).toBe(400);
    expect((await call("GET", "/api/directory/search?q=nv&limit=999")).status).toBe(200);
  });

  it("treats LIKE wildcards literally and survives FTS syntax", async () => {
    expect(ids((await call("GET", "/api/directory/search?q=A_B")).json)).toEqual(["XNAS:A_B"]);
    expect((await call("GET", "/api/directory/search?q=%22nv%20OR%20*")).status).toBe(200);
  });

  it("fills securityId once a ticker is promoted", async () => {
    ctx.raw.exec(`INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency)
                  VALUES ('s_nvda','NVDA','XNAS','NVIDIA Corporation','equity','USD')`);
    const { json } = await call("GET", "/api/directory/search?q=nvda");
    const bySymbol = Object.fromEntries(json.map((h: { directoryId: string; securityId: string | null }) => [h.directoryId, h.securityId]));
    expect(bySymbol).toEqual({ "XNAS:NVDA": "s_nvda", "XNYS:NVDA": null });
  });
});

describe("POST /api/directory/:directoryId/promote", () => {
  it("creates a securities row with an audit entry, then returns the same one with 200", async () => {
    const first = await call("POST", "/api/directory/XNAS%3ANVDA/promote");
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({
      symbol: "NVDA", exchange: "XNAS", name: "NVIDIA Corporation", assetClass: "equity",
      currency: "USD", isin: null, active: true, version: 1,
    });
    expect(first.json.securityId).toMatch(/^sec_/);
    expect(count("securities")).toBe(1);
    const audit = ctx.raw.prepare("SELECT feature, action, table_name, record_id FROM audit_log WHERE record_id = ?").all(first.json.securityId);
    expect(audit).toEqual([{ feature: "securities", action: "create", table_name: "securities", record_id: first.json.securityId }]);

    const second = await call("POST", "/api/directory/XNAS%3ANVDA/promote");
    expect(second.status).toBe(200);
    expect(second.json).toEqual(first.json);
    expect(count("securities")).toBe(1);
    expect(count("audit_log")).toBe(1);

    const search = await call("GET", "/api/directory/search?q=nvda");
    expect(search.json[0].securityId).toBe(first.json.securityId);
  });

  it("accepts an unencoded colon and a dot in the id", async () => {
    const r = await call("POST", "/api/directory/XNYS:BRK.B/promote");
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ symbol: "BRK.B", exchange: "XNYS" });
  });

  it("returns an existing securities row unchanged, even when inactive", async () => {
    ctx.raw.exec(`INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency, isin, active, version)
                  VALUES ('s_nvda','NVDA','XNAS','Custom Name','equity','USD','US67066G1040',0,4)`);
    const r = await call("POST", "/api/directory/XNAS:NVDA/promote");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      securityId: "s_nvda", symbol: "NVDA", exchange: "XNAS", name: "Custom Name", assetClass: "equity",
      currency: "USD", isin: "US67066G1040", active: false, version: 4,
    });
    expect(count("audit_log")).toBe(0);
  });

  it("is forbidden for the view role", async () => {
    const r = await call("POST", "/api/directory/XNAS:NVDA/promote", { as: "view" });
    expect(r.status).toBe(403);
    expect(count("securities")).toBe(0);
  });

  it("allows admin", async () => {
    expect((await call("POST", "/api/directory/XNAS:NVDA/promote", { as: "admin" })).status).toBe(201);
  });

  it("404s for an unknown id", async () => {
    const r = await call("POST", "/api/directory/XNAS:NOPE/promote");
    expect(r.status).toBe(404);
    expect(r.json.error.code).toBe("not_found");
  });

  it("404s for an inactive directory row with no securities row", async () => {
    const r = await call("POST", "/api/directory/XNAS:OLD/promote");
    expect(r.status).toBe(404);
    expect(count("securities")).toBe(0);
  });
});
