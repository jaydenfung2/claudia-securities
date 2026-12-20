// @vitest-environment node
import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { ownApp } from "../api";

function createTestApp(jwks: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", crypto.randomUUID());
    await next();
  });
  api.use("*", authenticate({ jwks }));
  api.route("/own", ownApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });
  return app;
}

describe("OWN API (/api/own/watches)", () => {
  it("lists, creates, rejects duplicates and invalid bodies, deletes watches, and writes audit rows", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = createTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const unauth = await app.request("/api/own/watches", { method: "GET" }, env);
    expect(unauth.status).toBe(401);

    const initial = await app.request("/api/own/watches", { method: "GET", headers }, env);
    expect(initial.status).toBe(200);
    expect((await initial.json()) as { watches: unknown[] }).toEqual({ watches: [] });

    const created = await app.request(
      "/api/own/watches",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ holderName: "Berkshire Hathaway", cik: "0001067983", note: "Long-term compounder" }),
      },
      env,
    );
    expect(created.status).toBe(201);
    const { watch } = (await created.json()) as {
      watch: { watchId: string; holderName: string; cik: string | null; note: string | null; createdBy: string };
    };
    expect(watch.watchId).toMatch(/^own_/);
    expect(watch.holderName).toBe("Berkshire Hathaway");
    expect(watch.cik).toBe("0001067983");
    expect(watch.createdBy).toBe("RS");

    const dup = await app.request(
      "/api/own/watches",
      { method: "POST", headers, body: JSON.stringify({ holderName: "berkshire hathaway" }) },
      env,
    );
    expect(dup.status).toBe(409);

    const extraField = await app.request(
      "/api/own/watches",
      { method: "POST", headers, body: JSON.stringify({ holderName: "Vanguard", extra: true }) },
      env,
    );
    expect(extraField.status).toBe(400);

    const spoofed = await app.request(
      "/api/own/watches",
      { method: "POST", headers, body: JSON.stringify({ holderName: "BlackRock", createdBy: "u_admin" }) },
      env,
    );
    expect(spoofed.status).toBe(400);

    const listed = await app.request("/api/own/watches", { method: "GET", headers }, env);
    expect(listed.status).toBe(200);
    const listBody = (await listed.json()) as { watches: { watchId: string }[] };
    expect(listBody.watches).toHaveLength(1);

    const delMissing = await app.request("/api/own/watches/own_missing", { method: "DELETE", headers }, env);
    expect(delMissing.status).toBe(404);

    const del = await app.request(`/api/own/watches/${watch.watchId}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);

    const auditRows = raw
      .prepare("SELECT action, table_name, record_id FROM audit_log WHERE feature = 'own' ORDER BY audit_id ASC")
      .all() as { action: string; table_name: string; record_id: string }[];
    expect(auditRows).toEqual([
      { action: "create", table_name: "own_watches", record_id: watch.watchId },
      { action: "delete", table_name: "own_watches", record_id: watch.watchId },
    ]);
  });
});
