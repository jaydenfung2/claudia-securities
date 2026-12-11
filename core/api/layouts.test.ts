// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;

const EMAIL = { admin: undefined, view: "view@example.com" } as const;

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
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
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, json: (text ? JSON.parse(text) : null) as any };
}

const audits = () => ctx.raw.prepare("SELECT * FROM audit_log WHERE feature = 'layout' ORDER BY audit_id").all() as { action: string }[];
const put = (name: string, body: unknown = { panels: [1] }, as?: keyof typeof EMAIL, extra: object = {}) =>
  call("PUT", `/api/layouts/${name}`, { as, body: { version: 1, body, ...extra } });

describe("/api/layouts", () => {
  it("round trips create, list, get, update, delete", async () => {
    const created = await put("main", { panels: [1, 2] });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({ name: "MAIN", version: 1 });
    await put("alpha");

    const list = await call("GET", "/api/layouts");
    expect(list.json.layouts.map((l: { name: string }) => l.name)).toEqual(["ALPHA", "MAIN"]);
    expect(Object.keys(list.json.layouts[0]).sort()).toEqual(["name", "updatedAt", "version"]);

    const got = await call("GET", "/api/layouts/Main");
    expect(got.json).toEqual({ name: "MAIN", version: 1, body: { panels: [1, 2] }, updatedAt: created.json.updatedAt });

    const upd = await call("PUT", "/api/layouts/MAIN", { body: { version: 2, body: { panels: [] } } });
    expect(upd.json.version).toBe(2);
    expect((await call("GET", "/api/layouts/MAIN")).json.body).toEqual({ panels: [] });

    expect((await call("DELETE", "/api/layouts/main")).status).toBe(204);
    expect((await call("GET", "/api/layouts/MAIN")).status).toBe(404);
    expect((await call("DELETE", "/api/layouts/MAIN")).status).toBe(404);
  });

  it("validates and uppercases names", async () => {
    await put("abc123");
    expect(ctx.raw.prepare("SELECT name FROM user_layouts").all()).toEqual([{ name: "ABC123" }]);
    expect((await put("a".repeat(20))).status).toBe(200);
    expect((await put("a".repeat(21))).status).toBe(400);
    expect((await put("bad-name")).status).toBe(400);
    expect((await put("bad%20name")).status).toBe(400);
    expect((await call("GET", "/api/layouts/bad-name")).status).toBe(400);
    expect((await put("_current")).json.name).toBe("_current");
    expect((await put("_CURRENT")).json.name).toBe("_current");
  });

  it("rejects bad bodies", async () => {
    expect((await call("PUT", "/api/layouts/X", { body: { version: 0, body: {} } })).status).toBe(400);
    expect((await call("PUT", "/api/layouts/X", { body: { version: 1, body: [] } })).status).toBe(400);
    expect((await call("PUT", "/api/layouts/X", { body: { version: 1, body: {}, updatedAt: "nope" } })).status).toBe(400);
  });

  it("isolates users", async () => {
    await put("main", { who: "admin" });
    expect((await call("GET", "/api/layouts/MAIN", { as: "view" })).status).toBe(404);
    expect((await call("GET", "/api/layouts", { as: "view" })).json.layouts).toEqual([]);
    await put("main", { who: "view" }, "view");
    expect((await call("DELETE", "/api/layouts/MAIN", { as: "view" })).status).toBe(204);
    expect((await call("GET", "/api/layouts/MAIN")).json.body).toEqual({ who: "admin" });
  });

  it("answers 409 for a stale updatedAt and accepts a current one", async () => {
    const first = await put("main");
    const stale = await put("main", {}, undefined, { updatedAt: "2000-01-01T00:00:00.000Z" });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe("conflict");
    const ok = await put("main", { n: 2 }, undefined, { updatedAt: first.json.updatedAt });
    expect(ok.status).toBe(200);
    expect((await call("GET", "/api/layouts/MAIN")).json.body).toEqual({ n: 2 });
  });

  it("limits the body to 64 KB", async () => {
    const big = { s: "x".repeat(64 * 1024) };
    expect((await put("main", big)).status).toBe(400);
    expect((await put("main", { s: "x".repeat(60 * 1024) })).status).toBe(200);
  });

  it("audits named saves and deletes but not _current", async () => {
    await put("_current");
    await call("DELETE", "/api/layouts/_current");
    expect(audits()).toHaveLength(0);
    await put("main");
    await put("main", { a: 1 });
    await call("DELETE", "/api/layouts/MAIN");
    expect(audits().map((a) => a.action)).toEqual(["create", "update", "delete"]);
    expect(ctx.raw.prepare("SELECT table_name FROM audit_log WHERE feature = 'layout' LIMIT 1").get()).toEqual({ table_name: "user_layouts" });
  });

  it("is open to the view role", async () => {
    expect((await put("main", {}, "view")).status).toBe(200);
    expect((await call("GET", "/api/layouts/MAIN", { as: "view" })).status).toBe(200);
    expect((await call("DELETE", "/api/layouts/MAIN", { as: "view" })).status).toBe(204);
  });
});
