// @vitest-environment node
import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { thesisApp } from "../api";

function makeTestApp(jwks: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", "req_test");
    await next();
  });
  api.use("*", authenticate({ jwks }));
  api.route("/thesis", thesisApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Unexpected error."), 500);
  });
  return app;
}

describe("THESIS API (/api/thesis)", () => {
  it("handles memo CRUD, filters, version checks, audit rows, and deletes", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = makeTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    // Create memo
    const createRes = await app.request(
      "/api/thesis/memos",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          symbol: "nvda",
          stance: "long",
          conviction: 5,
          targetPrice: 185,
          bullCase: "Blackwell cycle upside",
          baseCase: "Data center compounds",
          bearCase: "Capex pause",
          variantPerception: "Margins hold higher for longer",
          keyRisks: "Export curbs",
          killCriteria: "Gross margin below 65%",
          snapshot: { price: 140, currency: "USD", capturedAt: "2026-12-19T12:00:00Z" },
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { memo } = (await createRes.json()) as {
      memo: { memoId: string; symbol: string; version: number; createdBy: string };
    };
    expect(memo.memoId).toMatch(/^thm_/);
    expect(memo.symbol).toBe("NVDA");
    expect(memo.version).toBe(1);
    expect(memo.createdBy).toBe("RS");

    // Reject createdBy spoofing
    const spoofRes = await app.request(
      "/api/thesis/memos",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ symbol: "AMD", stance: "watch", conviction: 3, createdBy: "u_admin" }),
      },
      env,
    );
    expect(spoofRes.status).toBe(400);

    // Filter queries
    const listLong = await app.request("/api/thesis/memos?symbol=nvda&stance=long", { headers }, env);
    expect(listLong.status).toBe(200);
    const longBody = (await listLong.json()) as { memos: { memoId: string }[] };
    expect(longBody.memos).toHaveLength(1);

    const listShort = await app.request("/api/thesis/memos?stance=short", { headers }, env);
    expect(listShort.status).toBe(200);
    expect(((await listShort.json()) as { memos: unknown[] }).memos).toHaveLength(0);

    const badStance = await app.request("/api/thesis/memos?stance=moon", { headers }, env);
    expect(badStance.status).toBe(400);

    // Versioned PATCH
    const patchOk = await app.request(
      `/api/thesis/memos/${memo.memoId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, conviction: 4, targetPrice: 190 }),
      },
      env,
    );
    expect(patchOk.status).toBe(200);
    const patched = (await patchOk.json()) as { memo: { version: number; conviction: number; targetPrice: number } };
    expect(patched.memo.version).toBe(2);
    expect(patched.memo.conviction).toBe(4);
    expect(patched.memo.targetPrice).toBe(190);

    // Stale version conflict
    const patchConflict = await app.request(
      `/api/thesis/memos/${memo.memoId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, conviction: 2 }),
      },
      env,
    );
    expect(patchConflict.status).toBe(409);

    // Delete + 404 on repeat
    const delRes = await app.request(`/api/thesis/memos/${memo.memoId}`, { method: "DELETE", headers }, env);
    expect(delRes.status).toBe(204);
    const delAgain = await app.request(`/api/thesis/memos/${memo.memoId}`, { method: "DELETE", headers }, env);
    expect(delAgain.status).toBe(404);

    // Verify audit trail captured create, update, delete (not conflict)
    const audits = raw
      .prepare("SELECT action FROM audit_log WHERE table_name = 'thesis_memos' AND record_id = ? ORDER BY rowid")
      .all(memo.memoId) as { action: string }[];
    expect(audits.map((a) => a.action)).toEqual(["create", "update", "delete"]);
  });

  it("handles catalyst CRUD, status filtering, version conflicts, and deletes", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = makeTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const createRes = await app.request(
      "/api/thesis/catalysts",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          symbol: "aapl",
          title: "Q1 FY27 earnings",
          expectedDate: "2027-01-28",
          impact: "high",
          linkedRef: "apple-q1-beat",
          note: "Watch China services growth",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { catalyst } = (await createRes.json()) as {
      catalyst: { catalystId: string; symbol: string; status: string; version: number };
    };
    expect(catalyst.catalystId).toMatch(/^cat_/);
    expect(catalyst.symbol).toBe("AAPL");
    expect(catalyst.status).toBe("upcoming");
    expect(catalyst.version).toBe(1);

    // Reject bad date format
    const badDate = await app.request(
      "/api/thesis/catalysts",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ symbol: "AAPL", title: "Bad", expectedDate: "01/28/2027", impact: "low" }),
      },
      env,
    );
    expect(badDate.status).toBe(400);

    // Filter upcoming
    const listUpcoming = await app.request("/api/thesis/catalysts?symbol=AAPL&status=upcoming", { headers }, env);
    expect(listUpcoming.status).toBe(200);
    expect(((await listUpcoming.json()) as { catalysts: unknown[] }).catalysts).toHaveLength(1);

    // Invalid status filter
    const badStatus = await app.request("/api/thesis/catalysts?status=unknown", { headers }, env);
    expect(badStatus.status).toBe(400);

    // Versioned PATCH
    const patchRes = await app.request(
      `/api/thesis/catalysts/${catalyst.catalystId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, status: "hit" }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as { catalyst: { status: string; version: number } }).catalyst).toMatchObject({
      status: "hit",
      version: 2,
    });

    // Stale conflict
    const staleRes = await app.request(
      `/api/thesis/catalysts/${catalyst.catalystId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, status: "missed" }),
      },
      env,
    );
    expect(staleRes.status).toBe(409);

    // Delete
    const delRes = await app.request(`/api/thesis/catalysts/${catalyst.catalystId}`, { method: "DELETE", headers }, env);
    expect(delRes.status).toBe(204);

    const audits = raw
      .prepare("SELECT action FROM audit_log WHERE table_name = 'thesis_catalysts' AND record_id = ? ORDER BY rowid")
      .all(catalyst.catalystId) as { action: string }[];
    expect(audits.map((a) => a.action)).toEqual(["create", "update", "delete"]);
  });
});
