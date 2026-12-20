// @vitest-environment node
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { rebalApp } from "../api";
import type { RebalModel } from "../types";

async function setup() {
  const { d1, raw } = createFakeD1();
  seedUsers(raw);
  const { jwks, sign } = await createKeys();
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", "test-req-1");
    await next();
  });
  api.use("*", authenticate({ jwks }));
  api.route("/rebal", rebalApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    throw err;
  });
  const env = makeEnv(d1);
  const jwt = await sign({ email: "research@example.com" });
  const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };
  return { app, env, headers, raw };
}

describe("REBAL API (/api/rebal/models)", () => {
  it("supports create, list, versioned update, duplicate conflict, stale version conflict, and delete", async () => {
    const { app, env, headers, raw } = await setup();

    // Unauthenticated request rejected
    const unauth = await app.request("/api/rebal/models", {}, env);
    expect(unauth.status).toBe(401);

    // Create model
    const createdRes = await app.request(
      "/api/rebal/models",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Core Equity",
          weights: { aapl: 40, msft: 50 },
          cashTargetPct: 10,
          note: "Long-term allocation",
        }),
      },
      env,
    );
    expect(createdRes.status).toBe(201);
    const { model } = (await createdRes.json()) as { model: RebalModel };
    expect(model.modelId.startsWith("rbl_")).toBe(true);
    expect(model.weights).toEqual({ AAPL: 40, MSFT: 50 });
    expect(model.cashTargetPct).toBe(10);
    expect(model.version).toBe(1);

    // List models
    const listRes = await app.request("/api/rebal/models", { headers }, env);
    expect(listRes.status).toBe(200);
    const { models } = (await listRes.json()) as { models: RebalModel[] };
    expect(models).toHaveLength(1);
    expect(models[0]!.name).toBe("Core Equity");

    // Duplicate name (case-insensitive) -> 409
    const dupRes = await app.request(
      "/api/rebal/models",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "core equity", weights: { NVDA: 100 } }),
      },
      env,
    );
    expect(dupRes.status).toBe(409);

    // Weights + cash > 100 -> 400
    const overRes = await app.request(
      "/api/rebal/models",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Overallocated", weights: { AAPL: 80, MSFT: 30 }, cashTargetPct: 5 }),
      },
      env,
    );
    expect(overRes.status).toBe(400);

    // Patch with valid version
    const patchRes = await app.request(
      `/api/rebal/models/${model.modelId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, weights: { AAPL: 35, MSFT: 40, NVDA: 15 } }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { model: RebalModel };
    expect(patched.model.version).toBe(2);
    expect(patched.model.weights).toEqual({ AAPL: 35, MSFT: 40, NVDA: 15 });

    // Stale version -> 409
    const staleRes = await app.request(
      `/api/rebal/models/${model.modelId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, cashTargetPct: 20 }),
      },
      env,
    );
    expect(staleRes.status).toBe(409);

    // Missing model -> 404
    const missRes = await app.request(
      "/api/rebal/models/rbl_doesnotexist",
      { method: "DELETE", headers },
      env,
    );
    expect(missRes.status).toBe(404);

    // Delete model
    const delRes = await app.request(`/api/rebal/models/${model.modelId}`, { method: "DELETE", headers }, env);
    expect(delRes.status).toBe(204);

    // Audit rows recorded for create, update, delete
    const auditRows = raw
      .prepare("SELECT action FROM audit_log WHERE feature = 'rebal' ORDER BY rowid")
      .all() as { action: string }[];
    expect(auditRows.map((r) => r.action)).toEqual(["create", "update", "delete"]);
  });

  it("rejects createdBy in request body and extra unknown keys", async () => {
    const { app, env, headers } = await setup();

    const withCreatedBy = await app.request(
      "/api/rebal/models",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Bad", weights: { AAPL: 100 }, createdBy: "u_admin" }),
      },
      env,
    );
    expect(withCreatedBy.status).toBe(400);

    const withExtra = await app.request(
      "/api/rebal/models",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Extra", weights: { AAPL: 100 }, unexpected: true }),
      },
      env,
    );
    expect(withExtra.status).toBe(400);
  });
});
