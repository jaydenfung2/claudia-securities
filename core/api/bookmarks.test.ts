// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { authenticate } from "../../worker/auth/middleware";
import { ApiError, errorBody } from "../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";
import type { AppEnv } from "../../worker/types";
import { bookmarksApp } from "./bookmarks";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;

const EMAIL = { admin: undefined, view: "view@example.com" } as const;
const MIGRATION_SQL = readFileSync(resolve(import.meta.dirname, "../migrations/0011_user_bookmarks.sql"), "utf8");

function makeTestApp() {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", "req-test");
    await next();
  });
  api.use("*", authenticate({ jwks: keys.jwks }));
  api.route("/bookmarks", bookmarksApp);
  app.route("/api", api);
  app.notFound((c) => c.json(errorBody("not_found", "Not found."), 404));
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });
  return app;
}

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  ctx.raw.exec(MIGRATION_SQL);
  seedUsers(ctx.raw);
});

async function call(method: string, path: string, opts: { as?: keyof typeof EMAIL; body?: unknown } = {}) {
  const app = makeTestApp();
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

const audits = () =>
  ctx.raw.prepare("SELECT * FROM audit_log WHERE feature = 'bookmark' ORDER BY audit_id").all() as {
    action: string;
    table_name: string;
  }[];

const put = (name: string, commandText = "PORT", as?: keyof typeof EMAIL, extra: object = {}) =>
  call("PUT", `/api/bookmarks/${name}`, { as, body: { commandText, ...extra } });

describe("/api/bookmarks", () => {
  it("round trips create, list, update, delete with audits", async () => {
    const created = await put("desk", "TRADE SIGN", undefined, { label: "PM Queue" });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({ name: "DESK", commandText: "TRADE SIGN", label: "PM Queue" });
    await put("alpha", "RISK");

    const list = await call("GET", "/api/bookmarks");
    expect(list.status).toBe(200);
    expect(list.json.bookmarks.map((b: { name: string }) => b.name)).toEqual(["ALPHA", "DESK"]);

    const upd = await put("desk", "PORT BOOK", undefined, { label: null });
    expect(upd.status).toBe(200);
    expect(upd.json).toMatchObject({ name: "DESK", commandText: "PORT BOOK", label: null });

    expect((await call("DELETE", "/api/bookmarks/desk")).status).toBe(204);
    expect((await call("DELETE", "/api/bookmarks/DESK")).status).toBe(404);
    expect(audits().map((a) => a.action)).toEqual(["create", "create", "update", "delete"]);
    expect(audits()[0]?.table_name).toBe("user_bookmarks");
  });

  it("validates names and rejects reserved GO subcommands", async () => {
    expect((await put("my_bk-1", "SEC MSFT")).status).toBe(200);
    expect((await put("a".repeat(20), "PORT")).status).toBe(200);
    expect((await put("a".repeat(21), "PORT")).status).toBe(400);
    expect((await put("bad%20name", "PORT")).status).toBe(400);
    expect((await put("save", "PORT")).status).toBe(400);
    expect((await put("DELETE", "PORT")).status).toBe(400);
  });

  it("rejects bad bodies", async () => {
    expect((await call("PUT", "/api/bookmarks/X", { body: { commandText: "   " } })).status).toBe(400);
    expect((await call("PUT", "/api/bookmarks/X", { body: { commandText: "A".repeat(201) } })).status).toBe(400);
    expect((await call("PUT", "/api/bookmarks/X", { body: { commandText: "PORT", created_by: "spoof" } })).status).toBe(400);
    expect((await call("PUT", "/api/bookmarks/X", { body: { commandText: "PORT", updatedAt: "nope" } })).status).toBe(400);
  });

  it("isolates users and allows the view role", async () => {
    await put("main", "PORT", "admin");
    expect((await call("GET", "/api/bookmarks", { as: "view" })).json.bookmarks).toEqual([]);
    await put("main", "NEWS", "view");
    expect((await call("GET", "/api/bookmarks", { as: "view" })).json.bookmarks[0]?.commandText).toBe("NEWS");
    expect((await call("DELETE", "/api/bookmarks/MAIN", { as: "view" })).status).toBe(204);
    expect((await call("GET", "/api/bookmarks")).json.bookmarks[0]?.commandText).toBe("PORT");
  });

  it("returns 409 for stale updatedAt and succeeds with current updatedAt", async () => {
    const first = await put("main", "PORT");
    const stale = await put("main", "RISK", undefined, { updatedAt: "2000-01-01T00:00:00.000Z" });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe("conflict");
    const ok = await put("main", "RISK", undefined, { updatedAt: first.json.updatedAt });
    expect(ok.status).toBe(200);
    expect(ok.json.commandText).toBe("RISK");
  });
});
