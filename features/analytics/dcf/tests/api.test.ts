// @vitest-environment node
import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { dcfApp } from "../api";
import type { DcfAssumptions, SavedDcfModel } from "../types";

const SAMPLE_ASSUMPTIONS: DcfAssumptions = {
  years: 5,
  revenueGrowthPct: 15,
  ebitMarginPct: 30,
  taxRatePct: 21,
  daPctOfRev: 4,
  capexPctOfRev: 5,
  nwcPctOfRevDelta: 1,
  waccPct: 10,
  terminalGrowthPct: 2.5,
  exitEvEbitdaMultiple: 16,
  cash: 20_000_000_000,
  totalDebt: 8_000_000_000,
  dilutedShares: 2_500_000_000,
  baseRevenue: 60_000_000_000,
  baseEbitda: 20_400_000_000,
  currentPrice: 130,
};

function makeTestApp(jwks: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", "test-req-id");
    await next();
  });
  api.use("*", authenticate({ jwks }));
  api.route("/dcf", dcfApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });
  return app;
}

describe("DCF API (/api/dcf/models)", () => {
  it("supports create, list/filter, versioned patch, conflict check, validation, and delete", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = makeTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    // Reject client-supplied createdBy.
    const bad = await app.request(
      "/api/dcf/models",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          symbol: "nvda",
          name: "Bad",
          assumptions: SAMPLE_ASSUMPTIONS,
          createdBy: "u_admin",
        }),
      },
      env,
    );
    expect(bad.status).toBe(400);

    // Create two models for different symbols.
    const post1 = await app.request(
      "/api/dcf/models",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          symbol: "nvda",
          name: "Base Case",
          assumptions: SAMPLE_ASSUMPTIONS,
          note: "FY26 AI cycle",
        }),
      },
      env,
    );
    expect(post1.status).toBe(201);
    const { model } = (await post1.json()) as { model: SavedDcfModel };
    expect(model.symbol).toBe("NVDA");
    expect(model.version).toBe(1);
    expect(model.modelId.startsWith("dcf_")).toBe(true);

    const post2 = await app.request(
      "/api/dcf/models",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          symbol: "aapl",
          name: "Services Case",
          assumptions: { ...SAMPLE_ASSUMPTIONS, years: 10 },
        }),
      },
      env,
    );
    expect(post2.status).toBe(201);

    // List all vs filter by symbol.
    const allRes = await app.request("/api/dcf/models", { headers }, env);
    expect(allRes.status).toBe(200);
    const allJson = (await allRes.json()) as { models: SavedDcfModel[] };
    expect(allJson.models).toHaveLength(2);

    const nvdaRes = await app.request("/api/dcf/models?symbol=nvda", { headers }, env);
    const nvdaJson = (await nvdaRes.json()) as { models: SavedDcfModel[] };
    expect(nvdaJson.models).toHaveLength(1);
    expect(nvdaJson.models[0]!.symbol).toBe("NVDA");

    // Stale version conflict.
    const conflict = await app.request(
      `/api/dcf/models/${model.modelId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 99, name: "Stale" }),
      },
      env,
    );
    expect(conflict.status).toBe(409);

    // Valid versioned update.
    const patched = await app.request(
      `/api/dcf/models/${model.modelId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          version: 1,
          name: "Updated Base",
          assumptions: { ...SAMPLE_ASSUMPTIONS, revenueGrowthPct: 18 },
        }),
      },
      env,
    );
    expect(patched.status).toBe(200);
    const patchedJson = (await patched.json()) as { model: SavedDcfModel };
    expect(patchedJson.model.name).toBe("Updated Base");
    expect(patchedJson.model.version).toBe(2);
    expect(patchedJson.model.assumptions.revenueGrowthPct).toBe(18);

    // Delete & confirm 404 on repeat.
    const del = await app.request(`/api/dcf/models/${model.modelId}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);

    const delAgain = await app.request(`/api/dcf/models/${model.modelId}`, { method: "DELETE", headers }, env);
    expect(delAgain.status).toBe(404);

    const auditRows = raw
      .prepare("SELECT action FROM audit_log WHERE feature = 'dcf' AND table_name = 'dcf_models' ORDER BY rowid")
      .all() as { action: string }[];
    expect(auditRows.map((r) => r.action)).toEqual(["create", "create", "update", "delete"]);
  });
});
