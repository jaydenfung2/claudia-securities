// @vitest-environment node
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { eqsApp } from "../api";
import type { SavedScreen } from "../types";

async function setup() {
  const { d1, raw } = createFakeD1();
  seedUsers(raw);
  const { jwks, sign } = await createKeys();

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("requestId", "req-test");
    await next();
  });
  app.use("*", authenticate({ jwks }));
  app.route("/api/eqs", eqsApp);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });

  const env = makeEnv(d1);
  const jwt = await sign({ email: "research@example.com" });
  const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };
  return { app, env, raw, headers };
}

describe("EQS API (/api/eqs/screens)", () => {
  it("lists, creates, rejects duplicates and invalid payloads, patches with version check, and deletes", async () => {
    const { app, env, raw, headers } = await setup();

    // Unauthenticated
    const unauth = await app.request("/api/eqs/screens", {}, env);
    expect(unauth.status).toBe(401);

    // Empty list
    const empty = await app.request("/api/eqs/screens", { headers }, env);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ screens: [] });

    // Create screen
    const createRes = await app.request(
      "/api/eqs/screens",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Quality GARP",
          rules: [
            { field: "pe", op: "between", value: 10, valueTo: 30 },
            { field: "grossMargin", op: "gte", value: 0.5 },
          ],
          weights: { value: 25, quality: 30, growth: 20, momentum: 15, lowVol: 10 },
          note: "Core compounders",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { screen } = (await createRes.json()) as { screen: SavedScreen };
    expect(screen.screenId.startsWith("eqs_")).toBe(true);
    expect(screen.name).toBe("Quality GARP");
    expect(screen.rules).toHaveLength(2);
    expect(screen.weights?.quality).toBe(30);
    expect(screen.createdBy).toBe("RS");
    expect(screen.version).toBe(1);

    // Case-insensitive duplicate rejected
    const dup = await app.request(
      "/api/eqs/screens",
      { method: "POST", headers, body: JSON.stringify({ name: "quality garp", rules: [] }) },
      env,
    );
    expect(dup.status).toBe(409);

    // Invalid payload: between without valueTo
    const badBetween = await app.request(
      "/api/eqs/screens",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Bad", rules: [{ field: "pe", op: "between", value: 10 }] }),
      },
      env,
    );
    expect(badBetween.status).toBe(400);

    // Unknown property rejected by strictObject
    const badProp = await app.request(
      "/api/eqs/screens",
      { method: "POST", headers, body: JSON.stringify({ name: "Extra", rules: [], bogus: 1 }) },
      env,
    );
    expect(badProp.status).toBe(400);

    // Patch valid version
    const patchRes = await app.request(
      `/api/eqs/screens/${screen.screenId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, note: "Updated rationale", rules: [{ field: "roe", op: "gt", value: 0.15 }] }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { screen: SavedScreen };
    expect(patched.screen.version).toBe(2);
    expect(patched.screen.note).toBe("Updated rationale");
    expect(patched.screen.rules).toEqual([{ field: "roe", op: "gt", value: 0.15 }]);

    // Stale version conflict
    const stale = await app.request(
      `/api/eqs/screens/${screen.screenId}`,
      { method: "PATCH", headers, body: JSON.stringify({ version: 1, note: "Stale" }) },
      env,
    );
    expect(stale.status).toBe(409);

    // Not found on patch
    const missingPatch = await app.request(
      "/api/eqs/screens/eqs_nonexistent",
      { method: "PATCH", headers, body: JSON.stringify({ version: 1, note: "Nope" }) },
      env,
    );
    expect(missingPatch.status).toBe(404);

    // Delete
    const del = await app.request(`/api/eqs/screens/${screen.screenId}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);

    // Delete missing
    const delAgain = await app.request(`/api/eqs/screens/${screen.screenId}`, { method: "DELETE", headers }, env);
    expect(delAgain.status).toBe(404);

    // Confirm audit rows recorded for create, update, and delete
    const auditRows = raw
      .prepare("SELECT action, table_name, record_id FROM audit_log WHERE feature = 'eqs' ORDER BY rowid")
      .all() as { action: string; table_name: string; record_id: string }[];
    expect(auditRows.map((a) => a.action)).toEqual(["create", "update", "delete"]);
    expect(auditRows.every((a) => a.table_name === "eqs_screens" && a.record_id === screen.screenId)).toBe(true);
  });
});
