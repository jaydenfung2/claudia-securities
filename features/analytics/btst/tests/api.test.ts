// @vitest-environment node
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { btstApp } from "../api";

async function makeTestApp() {
  const { d1, raw } = createFakeD1();
  seedUsers(raw);
  const { jwks, sign } = await createKeys();
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("requestId", "req-test");
    await next();
  });
  app.use("*", authenticate({ jwks }));
  app.route("/api/btst", btstApp);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });
  const jwt = await sign({ email: "research@example.com" });
  const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };
  return { app, env: makeEnv(d1), raw, headers };
}

const sampleConfig = {
  symbols: ["spy", "qqq", "tlt", "SPY"],
  benchmark: "spy",
  mode: "equal_weight",
  freq: "monthly",
  commissionBps: 5,
  slippageBps: 5,
};

describe("BTST API (/api/btst/strategies)", () => {
  it("supports list, create, duplicate 409, versioned patch, stale 409 and delete with audit", async () => {
    const { app, env, raw, headers } = await makeTestApp();

    const empty = await app.request("/api/btst/strategies", { headers }, env);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ strategies: [] });

    const create = await app.request(
      "/api/btst/strategies",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Core Balanced", config: sampleConfig, note: "Initial test" }),
      },
      env,
    );
    expect(create.status).toBe(201);
    const createdBody = (await create.json()) as {
      strategy: { strategyId: string; name: string; version: number; config: { symbols: string[]; benchmark: string } };
    };
    const id = createdBody.strategy.strategyId;
    expect(id.startsWith("bts_")).toBe(true);
    expect(createdBody.strategy.config.symbols).toEqual(["SPY", "QQQ", "TLT"]);
    expect(createdBody.strategy.config.benchmark).toBe("SPY");
    expect(createdBody.strategy.version).toBe(1);

    const dup = await app.request(
      "/api/btst/strategies",
      { method: "POST", headers, body: JSON.stringify({ name: "core balanced", config: sampleConfig }) },
      env,
    );
    expect(dup.status).toBe(409);

    const bad = await app.request(
      "/api/btst/strategies",
      { method: "POST", headers, body: JSON.stringify({ name: "Bad", config: sampleConfig, extraField: true }) },
      env,
    );
    expect(bad.status).toBe(400);

    const patch = await app.request(
      `/api/btst/strategies/${id}`,
      { method: "PATCH", headers, body: JSON.stringify({ version: 1, name: "Core Balanced v2", note: "Updated" }) },
      env,
    );
    expect(patch.status).toBe(200);
    const patchedBody = (await patch.json()) as { strategy: { name: string; version: number; note: string } };
    expect(patchedBody.strategy.name).toBe("Core Balanced v2");
    expect(patchedBody.strategy.version).toBe(2);
    expect(patchedBody.strategy.note).toBe("Updated");

    const stale = await app.request(
      `/api/btst/strategies/${id}`,
      { method: "PATCH", headers, body: JSON.stringify({ version: 1, note: "Stale write" }) },
      env,
    );
    expect(stale.status).toBe(409);

    const del = await app.request(`/api/btst/strategies/${id}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);

    const missing = await app.request(`/api/btst/strategies/${id}`, { method: "DELETE", headers }, env);
    expect(missing.status).toBe(404);

    const auditCount = raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE feature = 'btst'").get() as { n: number };
    expect(auditCount.n).toBe(3);
  });
});
