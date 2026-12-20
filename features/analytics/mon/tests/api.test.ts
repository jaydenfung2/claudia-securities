// @vitest-environment node
import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { monApp } from "../api";
import type { MonList } from "../types";

function createTestApp(jwks: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", c.req.header("Cf-Ray") ?? crypto.randomUUID());
    await next();
  });
  api.use("*", authenticate({ jwks }));
  api.route("/mon", monApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });
  return app;
}

describe("MON API (/api/mon/lists)", () => {
  it("creates, reads, updates with version check, rejects duplicates/stale versions, and deletes lists", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = createTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const emptyRes = await app.request("/api/mon/lists", { headers }, env);
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ lists: [] });

    const createRes = await app.request(
      "/api/mon/lists",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Core", symbols: ["aapl", "msft", "AAPL"], note: "Focus names" }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { list } = (await createRes.json()) as { list: MonList };
    expect(list.listId.startsWith("mon_")).toBe(true);
    expect(list.symbols).toEqual(["AAPL", "MSFT"]);
    expect(list.isShared).toBe(true);
    expect(list.version).toBe(1);

    // Duplicate name (case-insensitive) rejected
    const dupRes = await app.request(
      "/api/mon/lists",
      { method: "POST", headers, body: JSON.stringify({ name: "core", symbols: ["NVDA"] }) },
      env,
    );
    expect(dupRes.status).toBe(409);

    // Strict object rejects unknown keys
    const badRes = await app.request(
      "/api/mon/lists",
      { method: "POST", headers, body: JSON.stringify({ name: "Bad", symbols: ["NVDA"], extra: true }) },
      env,
    );
    expect(badRes.status).toBe(400);

    // Versioned PATCH succeeds
    const patchRes = await app.request(
      `/api/mon/lists/${list.listId}`,
      { method: "PATCH", headers, body: JSON.stringify({ version: 1, symbols: ["AAPL", "MSFT", "NVDA"] }) },
      env,
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { list: MonList };
    expect(patched.list.symbols).toEqual(["AAPL", "MSFT", "NVDA"]);
    expect(patched.list.version).toBe(2);

    // Stale version rejected
    const staleRes = await app.request(
      `/api/mon/lists/${list.listId}`,
      { method: "PATCH", headers, body: JSON.stringify({ version: 1, name: "Renamed" }) },
      env,
    );
    expect(staleRes.status).toBe(409);

    // Delete succeeds
    const delRes = await app.request(`/api/mon/lists/${list.listId}`, { method: "DELETE", headers }, env);
    expect(delRes.status).toBe(204);

    // Deleting again returns 404
    const delAgain = await app.request(`/api/mon/lists/${list.listId}`, { method: "DELETE", headers }, env);
    expect(delAgain.status).toBe(404);

    // Audit rows recorded for create, update, delete
    const auditRows = raw
      .prepare("SELECT action FROM audit_log WHERE feature = 'mon' ORDER BY audit_id")
      .all() as { action: string }[];
    expect(auditRows.map((r) => r.action)).toEqual(["create", "update", "delete"]);
  });

  it("scopes private lists to their owner", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = createTestApp(jwks);
    const env = makeEnv(d1);

    const ownerJwt = await sign({ email: "research@example.com" });
    const otherJwt = await sign({ email: "jaydenfung1@gmail.com" });
    const ownerHeaders = { "Cf-Access-Jwt-Assertion": ownerJwt, "Content-Type": "application/json" };
    const otherHeaders = { "Cf-Access-Jwt-Assertion": otherJwt, "Content-Type": "application/json" };

    const createRes = await app.request(
      "/api/mon/lists",
      { method: "POST", headers: ownerHeaders, body: JSON.stringify({ name: "Private", symbols: ["TSLA"], isShared: false }) },
      env,
    );
    expect(createRes.status).toBe(201);
    const { list } = (await createRes.json()) as { list: MonList };
    expect(list.isShared).toBe(false);

    const otherGet = await app.request("/api/mon/lists", { headers: otherHeaders }, env);
    expect(otherGet.status).toBe(200);
    expect(await otherGet.json()).toEqual({ lists: [] });

    const otherPatch = await app.request(
      `/api/mon/lists/${list.listId}`,
      { method: "PATCH", headers: otherHeaders, body: JSON.stringify({ version: 1, name: "Hijack" }) },
      env,
    );
    expect(otherPatch.status).toBe(403);

    const otherDel = await app.request(`/api/mon/lists/${list.listId}`, { method: "DELETE", headers: otherHeaders }, env);
    expect(otherDel.status).toBe(403);
  });
});
