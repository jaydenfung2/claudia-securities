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
    INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency) VALUES ('s_nvda','NVDA','XNAS','NVIDIA Corp','equity','USD');
    INSERT INTO portfolios (portfolio_id, name, base_currency) VALUES ('pf_main','Main Book','GBP');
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
  if (res.status === 204) return { status: res.status, json: null };
  return { status: res.status, json: await res.json() };
}

describe("core /api/corp", () => {
  it("enforces roles and supports corporate action create/list/delete with audit rows", async () => {
    const denied = await call("POST", "/api/corp/actions", {
      as: "view",
      body: { securityId: "s_nvda", type: "dividend", effectiveDate: "2026-12-20", ratioOrAmount: "0.25" },
    });
    expect(denied.status).toBe(403);

    const created = await call("POST", "/api/corp/actions", {
      as: "pm",
      body: { securityId: "s_nvda", type: "dividend", effectiveDate: "2026-12-20", ratioOrAmount: "0.25" },
    });
    expect(created.status).toBe(201);
    const id = (created.json as { action: { actionId: string } }).action.actionId;

    const list = await call("GET", "/api/corp/actions?securityId=s_nvda", { as: "view" });
    expect(list.status).toBe(200);
    expect((list.json as { actions: { symbol: string }[] }).actions).toHaveLength(1);
    expect((list.json as { actions: { symbol: string }[] }).actions[0]?.symbol).toBe("NVDA");

    const delDenied = await call("DELETE", `/api/corp/actions/${id}`, { as: "pm" });
    expect(delDenied.status).toBe(403);

    const deleted = await call("DELETE", `/api/corp/actions/${id}`, { as: "admin" });
    expect(deleted.status).toBe(204);

    const audits = ctx.raw.prepare("SELECT action, table_name FROM audit_log WHERE feature = 'corp' ORDER BY audit_id").all();
    expect(audits).toEqual([
      { action: "create", table_name: "corporate_actions" },
      { action: "delete", table_name: "corporate_actions" },
    ]);
  });

  it("upserts and lists NAV history with role enforcement", async () => {
    const denied = await call("PUT", "/api/corp/nav", {
      as: "view",
      body: { portfolioId: "pf_main", date: "2026-12-19", nav: "1000000", cash: "120000" },
    });
    expect(denied.status).toBe(403);

    const first = await call("PUT", "/api/corp/nav", {
      as: "pm",
      body: { portfolioId: "pf_main", date: "2026-12-19", nav: "1000000", cash: "120000" },
    });
    expect(first.status).toBe(200);

    const updated = await call("PUT", "/api/corp/nav", {
      as: "pm",
      body: { portfolioId: "pf_main", date: "2026-12-19", nav: "1015000", cash: "110000" },
    });
    expect(updated.status).toBe(200);

    const list = await call("GET", "/api/corp/nav?portfolioId=pf_main", { as: "view" });
    expect(list.status).toBe(200);
    expect((list.json as { nav: { nav: string; cash: string }[] }).nav).toEqual([
      { portfolioId: "pf_main", date: "2026-12-19", nav: "1015000", cash: "110000" },
    ]);
  });

  it("rejects impossible calendar dates", async () => {
    const badAction = await call("POST", "/api/corp/actions", {
      as: "pm",
      body: { securityId: "s_nvda", type: "dividend", effectiveDate: "2026-02-31", ratioOrAmount: "0.25" },
    });
    expect(badAction.status).toBe(400);

    const badNav = await call("PUT", "/api/corp/nav", {
      as: "pm",
      body: { portfolioId: "pf_main", date: "2026-02-31", nav: "1000000", cash: "120000" },
    });
    expect(badNav.status).toBe(400);
  });
});
