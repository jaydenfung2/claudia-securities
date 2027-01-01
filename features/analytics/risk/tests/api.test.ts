// @vitest-environment node
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { riskApp } from "../api";
import type { RiskLimit } from "../types";

async function setup() {
  const { d1, raw } = createFakeD1();
  seedUsers(raw);
  const { jwks, sign } = await createKeys();

  const app = new Hono<AppEnv>();
  app.use("/api/*", async (c, next) => {
    c.set("requestId", "req-test");
    await next();
  });
  app.use("/api/*", authenticate({ jwks }));
  app.route("/api/risk", riskApp);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });

  const env = makeEnv(d1);
  const jwt = await sign({ email: "research@example.com" });
  const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };
  return { app, env, headers, raw };
}

describe("RISK API (/api/risk/limits)", () => {
  it("lists, creates, rejects duplicates/invalid input, updates with version check, and deletes limits", async () => {
    const { app, env, headers, raw } = await setup();

    const empty = await app.request("/api/risk/limits", { headers }, env);
    expect(empty.status).toBe(200);
    expect(((await empty.json()) as { limits: RiskLimit[] }).limits).toEqual([]);

    const created = await app.request(
      "/api/risk/limits",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Single Name Cap",
          metric: "max_weight_pct",
          threshold: 25,
          severity: "breach",
          note: "Max single equity weight",
        }),
      },
      env,
    );
    expect(created.status).toBe(201);
    const { limit } = (await created.json()) as { limit: RiskLimit };
    expect(limit.limitId.startsWith("rsk_")).toBe(true);
    expect(limit.active).toBe(true);
    expect(limit.version).toBe(1);
    expect(limit.createdBy).toBe("RS");

    // Duplicate name (case-insensitive) rejected.
    const dup = await app.request(
      "/api/risk/limits",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "single name cap", metric: "var_95_pct", threshold: 3 }),
      },
      env,
    );
    expect(dup.status).toBe(409);

    // Unknown field rejected by strictObject.
    const extra = await app.request(
      "/api/risk/limits",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Bad", metric: "var_95_pct", threshold: 3, bogus: 1 }),
      },
      env,
    );
    expect(extra.status).toBe(400);

    // Patch succeeds and bumps version.
    const patched = await app.request(
      `/api/risk/limits/${limit.limitId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, threshold: 20, active: false }),
      },
      env,
    );
    expect(patched.status).toBe(200);
    const { limit: updated } = (await patched.json()) as { limit: RiskLimit };
    expect(updated.version).toBe(2);
    expect(updated.threshold).toBe(20);
    expect(updated.active).toBe(false);

    // Stale version returns 409.
    const stale = await app.request(
      `/api/risk/limits/${limit.limitId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, threshold: 15 }),
      },
      env,
    );
    expect(stale.status).toBe(409);

    // Delete succeeds and subsequent delete returns 404.
    const del = await app.request(`/api/risk/limits/${limit.limitId}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);

    const missing = await app.request(`/api/risk/limits/${limit.limitId}`, { method: "DELETE", headers }, env);
    expect(missing.status).toBe(404);

    // Audit rows were written for create, update, and delete.
    const auditRows = raw
      .prepare("SELECT action FROM audit_log WHERE feature = 'risk' AND record_id = ? ORDER BY audit_id")
      .all(limit.limitId) as { action: string }[];
    expect(auditRows.map((r) => r.action)).toEqual(["create", "update", "delete"]);
  });

  it("rejects createdBy in request body and invalid metric values", async () => {
    const { app, env, headers } = await setup();

    const forged = await app.request(
      "/api/risk/limits",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Forged",
          metric: "var_95_pct",
          threshold: 2,
          createdBy: "u_admin",
        }),
      },
      env,
    );
    expect(forged.status).toBe(400);

    const badMetric = await app.request(
      "/api/risk/limits",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Bad Metric",
          metric: "unknown_metric",
          threshold: 2,
        }),
      },
      env,
    );
    expect(badMetric.status).toBe(400);
  });

  it("supports expanded actual-performance limits including zero/negative alpha floors", async () => {
    const { app, env, headers } = await setup();

    const dd = await app.request(
      "/api/risk/limits",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Actual DD Cap",
          metric: "actual_drawdown_pct",
          threshold: 10,
          severity: "breach",
        }),
      },
      env,
    );
    expect(dd.status).toBe(201);

    const alpha = await app.request(
      "/api/risk/limits",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Min Alpha Floor",
          metric: "min_alpha_pct",
          threshold: -2,
          severity: "warn",
        }),
      },
      env,
    );
    expect(alpha.status).toBe(201);

    const sharpe = await app.request(
      "/api/risk/limits",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Min Sharpe",
          metric: "min_sharpe",
          threshold: 0.5,
          severity: "warn",
        }),
      },
      env,
    );
    expect(sharpe.status).toBe(201);

    // Negative threshold rejected for cap metric
    const negCap = await app.request(
      "/api/risk/limits",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Bad Cap",
          metric: "actual_drawdown_pct",
          threshold: -5,
        }),
      },
      env,
    );
    expect(negCap.status).toBe(400);

    // PATCH omitting metric still validates threshold against existing metric rules
    const ddBody = (await dd.json()) as { limit: RiskLimit };
    const negPatch = await app.request(
      `/api/risk/limits/${ddBody.limit.limitId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          version: ddBody.limit.version,
          threshold: -1,
        }),
      },
      env,
    );
    expect(negPatch.status).toBe(400);

    const zeroPatch = await app.request(
      `/api/risk/limits/${ddBody.limit.limitId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          version: ddBody.limit.version,
          threshold: 0,
        }),
      },
      env,
    );
    expect(zeroPatch.status).toBe(400);
  });
});
