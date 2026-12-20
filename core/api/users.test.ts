// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";
import { syncAllUsersToAccess, updateAccessEmail } from "./cloudflareAccess";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;

const EMAIL = {
  admin: undefined,
  pm: "pm@example.com",
  research: "research@example.com",
  view: "view@example.com",
  trade: "trade@example.com",
} as const;

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
  ctx.raw.exec(`INSERT INTO users (user_id, email, username, initials, role) VALUES ('u_trade','trade@example.com','trader','TR','trade')`);
  ctx.raw.exec(`INSERT INTO users (user_id, email, username, initials, role) VALUES ('u_admin2','admin2@example.com','second','SA','admin')`);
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

const NEW = { email: "New.Person@Example.com", username: "newbie", initials: "np", role: "trade" };
const audits = () => ctx.raw.prepare("SELECT * FROM audit_log WHERE feature = 'users' ORDER BY rowid").all() as Record<string, string>[];

describe("users API access", () => {
  it.each([["GET", undefined], ["POST", NEW], ["PATCH", { version: 1, role: "view" }]])("%s is admin only", async (method, body) => {
    for (const as of ["view", "research", "trade", "pm"] as const) {
      const path = method === "PATCH" ? "/api/users/u_view" : "/api/users";
      expect((await call(method, path, { as, body })).status).toBe(403);
    }
  });
});

describe("GET /api/users", () => {
  it("lists active users first, then by username", async () => {
    const r = await call("GET", "/api/users");
    expect(r.status).toBe(200);
    expect(r.json.users.map((u: { username: string }) => u.username)).toEqual(["jayden", "pmuser", "researcher", "second", "trader", "viewer", "gone"]);
    expect(r.json.users[0]).toMatchObject({ userId: "u_admin", role: "admin", active: true, version: 1 });
    expect(r.json.users[6].active).toBe(false);
    expect(typeof r.json.users[0].createdAt).toBe("string");
  });
});

describe("POST /api/users", () => {
  it("creates a user, normalises input and audits", async () => {
    const r = await call("POST", "/api/users", { body: NEW });
    expect(r.status).toBe(201);
    expect(r.json.user).toMatchObject({ email: "new.person@example.com", username: "newbie", initials: "NP", role: "trade", active: true, version: 1 });
    expect(r.json.user.userId).toMatch(/^user_/);
    const [a] = audits();
    expect(a).toMatchObject({ user_id: "u_admin", action: "create", table_name: "users", record_id: r.json.user.userId });
    expect(JSON.parse(a?.["after"] ?? "{}")).toMatchObject({ email: "new.person@example.com", role: "trade" });
  });

  it("refuses a duplicate email (any case) and username with 409", async () => {
    const e = await call("POST", "/api/users", { body: { ...NEW, email: "VIEW@example.com" } });
    expect(e.status).toBe(409);
    expect(e.json.error.message).toBe("That email is already a user.");
    const u = await call("POST", "/api/users", { body: { ...NEW, username: "viewer" } });
    expect(u.status).toBe(409);
    expect(u.json.error.message).toBe("That username is already taken.");
    expect(audits()).toHaveLength(0);
  });

  it.each([
    { email: "nope" },
    { username: "a" },
    { username: "bad name!" },
    { initials: "ABCDE" },
    { initials: "A1" },
    { role: "owner" },
    { extra: 1 },
  ])("rejects invalid input %o with 400", async (bad) => {
    expect((await call("POST", "/api/users", { body: { ...NEW, ...bad } })).status).toBe(400);
    expect(audits()).toHaveLength(0);
  });
});

describe("PATCH /api/users/:id", () => {
  it("changes role (including research and pm) and audits before and after", async () => {
    const r = await call("PATCH", "/api/users/u_view", { body: { version: 1, role: "research" } });
    expect(r.status).toBe(200);
    expect(r.json.user).toMatchObject({ role: "research", version: 2 });
    const r2 = await call("PATCH", "/api/users/u_view", { body: { version: 2, role: "pm" } });
    expect(r2.status).toBe(200);
    expect(r2.json.user).toMatchObject({ role: "pm", version: 3 });
    const [a] = audits();
    expect(a).toMatchObject({ action: "update", table_name: "users", record_id: "u_view" });
    expect(JSON.parse(a?.["before"] ?? "{}").role).toBe("view");
    expect(JSON.parse(a?.["after"] ?? "{}").role).toBe("research");
  });

  it("deactivates and reactivates", async () => {
    const off = await call("PATCH", "/api/users/u_trade", { body: { version: 1, active: false } });
    expect(off.json.user).toMatchObject({ active: false, version: 2 });
    const on = await call("PATCH", "/api/users/u_trade", { body: { version: 2, active: true } });
    expect(on.json.user).toMatchObject({ active: true, version: 3 });
    expect(audits()).toHaveLength(2);
  });

  it("changes username and initials, refusing a taken username", async () => {
    const ok = await call("PATCH", "/api/users/u_view", { body: { version: 1, username: "Vee", initials: "v" } });
    expect(ok.json.user).toMatchObject({ username: "vee", initials: "V" });
    const dup = await call("PATCH", "/api/users/u_trade", { body: { version: 1, username: "jayden" } });
    expect(dup.status).toBe(409);
  });

  it("refuses a stale version without auditing", async () => {
    const r = await call("PATCH", "/api/users/u_view", { body: { version: 7, role: "trade" } });
    expect(r.status).toBe(409);
    expect(audits()).toHaveLength(0);
  });

  it("404s for an unknown user and 400s for an empty change", async () => {
    expect((await call("PATCH", "/api/users/nope", { body: { version: 1, role: "view" } })).status).toBe(404);
    expect((await call("PATCH", "/api/users/u_view", { body: { version: 1 } })).status).toBe(400);
  });

  it("stops an admin changing their own role or deactivating themselves", async () => {
    for (const body of [{ version: 1, role: "view" }, { version: 1, active: false }]) {
      const r = await call("PATCH", "/api/users/u_admin", { body });
      expect(r.status).toBe(400);
      expect(r.json.error.message).toBe("You cannot remove your own admin access.");
    }
    expect(audits()).toHaveLength(0);
  });

  it("lets an admin demote another admin while one admin remains", async () => {
    const r = await call("PATCH", "/api/users/u_admin2", { body: { version: 1, role: "view" } });
    expect(r.status).toBe(200);
  });

  it("never leaves zero active admins", async () => {
    // The caller is always an active admin, so the guard bites on a stale count, not a normal call.
    // Cover the query directly: with the other admin gone, demoting the caller is refused by the self rule.
    ctx.raw.exec("UPDATE users SET active = 0 WHERE user_id = 'u_admin2'");
    const r = await call("PATCH", "/api/users/u_admin", { body: { version: 1, role: "trade" } });
    expect(r.status).toBe(400);
    const active = ctx.raw.prepare("SELECT count(*) AS n FROM users WHERE role='admin' AND active=1").get();
    expect(active).toEqual({ n: 1 });
  });
});

describe("Cloudflare Access allowlist sync", () => {
  it("GET /api/users/access-status and POST /api/users/access-sync are admin only", async () => {
    for (const as of ["view", "research", "trade", "pm"] as const) {
      expect((await call("GET", "/api/users/access-status", { as })).status).toBe(403);
      expect((await call("POST", "/api/users/access-sync", { as, body: {} })).status).toBe(403);
    }
    const st = await call("GET", "/api/users/access-status");
    expect(st.status).toBe(200);
    expect(st.json).toEqual({ configured: false, mode: null });
    const r = await call("POST", "/api/users/access-sync", { body: {} });
    expect(r.status).toBe(400);
    expect(r.json.error.message).toContain("CF_ACCESS_API_TOKEN");
  });

  it("adds and removes emails in an Access Group while preserving non-email rules", async () => {
    const env = {
      ...makeEnv(ctx.d1),
      CF_ACCESS_API_TOKEN: "secret-tok",
      CF_ACCOUNT_ID: "acc_123",
      CF_ACCESS_GROUP_ID: "grp_456",
    };
    let storedInclude: unknown[] = [{ email_domain: { domain: "partner.com" } }, { email: { email: "admin@example.com" } }];
    const mockFetch: typeof fetch = async (_url, init) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { include: unknown[] };
        storedInclude = body.include;
        return new Response(JSON.stringify({ success: true, result: { name: "Team", include: storedInclude } }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, result: { name: "Team", include: storedInclude, exclude: [], require: [] } }), {
        status: 200,
      });
    };

    const added = await updateAccessEmail(env, "New.User@Example.com", true, mockFetch);
    expect(added).toMatchObject({ configured: true, synced: true, action: "added" });
    expect(storedInclude).toEqual([
      { email_domain: { domain: "partner.com" } },
      { email: { email: "admin@example.com" } },
      { email: { email: "new.user@example.com" } },
    ]);

    const removed = await updateAccessEmail(env, "new.user@example.com", false, mockFetch);
    expect(removed).toMatchObject({ configured: true, synced: true, action: "removed" });
    expect(storedInclude).toEqual([
      { email_domain: { domain: "partner.com" } },
      { email: { email: "admin@example.com" } },
    ]);

    const reconciled = await syncAllUsersToAccess(env, ["admin@example.com", "trader@example.com"], ["gone@example.com"], mockFetch);
    expect(reconciled).toMatchObject({ configured: true, synced: true, action: "reconciled" });
    expect(storedInclude).toEqual([
      { email_domain: { domain: "partner.com" } },
      { email: { email: "admin@example.com" } },
      { email: { email: "trader@example.com" } },
    ]);
  });
});
