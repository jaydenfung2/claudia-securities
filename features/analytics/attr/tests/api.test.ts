// @vitest-environment node
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { attrApp } from "../api";

function makeTestApp(jwks: Awaited<ReturnType<typeof createKeys>>["jwks"]) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", c.req.header("Cf-Ray") ?? crypto.randomUUID());
    await next();
  });
  api.use("*", authenticate({ jwks }));
  api.route("/attr", attrApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    throw err;
  });
  return app;
}

describe("ATTR API (/api/attr/benchmarks)", () => {
  it("supports GET, POST, PATCH with version check, duplicate conflict and DELETE", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = makeTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    // Initially empty
    const emptyRes = await app.request("/api/attr/benchmarks", { headers }, env);
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ benchmarks: [] });

    // Create benchmark
    const createRes = await app.request(
      "/api/attr/benchmarks",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Global 60/40",
          components: [
            { symbol: "spy", weight: 0.6 },
            { symbol: "ief", weight: 0.4 },
          ],
          sectorMap: { nvda: "Tech" },
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { benchmark } = (await createRes.json()) as {
      benchmark: {
        benchId: string;
        name: string;
        components: { symbol: string; weight: number }[];
        sectorMap: Record<string, string>;
        version: number;
      };
    };
    expect(benchmark.benchId.startsWith("atr_")).toBe(true);
    expect(benchmark.components).toEqual([
      { symbol: "SPY", weight: 0.6 },
      { symbol: "IEF", weight: 0.4 },
    ]);
    expect(benchmark.sectorMap).toEqual({ NVDA: "Tech" });
    expect(benchmark.version).toBe(1);

    // Reject createdBy spoofing
    const spoofRes = await app.request(
      "/api/attr/benchmarks",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Spoof", components: [{ symbol: "SPY", weight: 1 }], createdBy: "u_admin" }),
      },
      env,
    );
    expect(spoofRes.status).toBe(400);

    // Reject case-insensitive duplicate name
    const dupRes = await app.request(
      "/api/attr/benchmarks",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "global 60/40", components: [{ symbol: "QQQ", weight: 1 }] }),
      },
      env,
    );
    expect(dupRes.status).toBe(409);

    // PATCH succeeds with matching version
    const patchRes = await app.request(
      `/api/attr/benchmarks/${benchmark.benchId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, components: [{ symbol: "SPY", weight: 0.7 }, { symbol: "IEF", weight: 0.3 }] }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { benchmark: { version: number; components: { symbol: string; weight: number }[] } };
    expect(patched.benchmark.version).toBe(2);
    expect(patched.benchmark.components[0]?.weight).toBe(0.7);

    // PATCH fails with stale version
    const staleRes = await app.request(
      `/api/attr/benchmarks/${benchmark.benchId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, name: "Stale Update" }),
      },
      env,
    );
    expect(staleRes.status).toBe(409);

    // DELETE removes benchmark and writes audit log
    const delRes = await app.request(`/api/attr/benchmarks/${benchmark.benchId}`, { method: "DELETE", headers }, env);
    expect(delRes.status).toBe(204);

    const listAfter = await app.request("/api/attr/benchmarks", { headers }, env);
    expect(await listAfter.json()).toEqual({ benchmarks: [] });

    const missingDel = await app.request(`/api/attr/benchmarks/${benchmark.benchId}`, { method: "DELETE", headers }, env);
    expect(missingDel.status).toBe(404);
  });
});
