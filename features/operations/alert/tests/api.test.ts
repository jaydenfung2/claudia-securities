// @vitest-environment node
import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { alertApp } from "../api";
import type { AlertEvent, AlertRule } from "../types";

function makeTestApp(jwks: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", crypto.randomUUID());
    await next();
  });
  api.use("*", authenticate({ jwks }));
  api.route("/alert", alertApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });
  return app;
}

describe("ALERT API (/api/alert)", () => {
  it("creates, filters, patches with version check, and deletes rules", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = makeTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const createRes = await app.request(
      "/api/alert/rules",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          symbol: "nvda",
          kind: "price_above",
          threshold: 150,
          cooldownMins: 30,
          note: "Breakout level",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { rule } = (await createRes.json()) as { rule: AlertRule };
    expect(rule.ruleId.startsWith("alr_")).toBe(true);
    expect(rule.symbol).toBe("NVDA");
    expect(rule.active).toBe(true);
    expect(rule.version).toBe(1);

    const listFiltered = await app.request("/api/alert/rules?symbol=nvda&active=1", { headers }, env);
    expect(listFiltered.status).toBe(200);
    const filteredBody = (await listFiltered.json()) as { rules: AlertRule[] };
    expect(filteredBody.rules).toHaveLength(1);

    const patchRes = await app.request(
      `/api/alert/rules/${rule.ruleId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, active: false, threshold: 155 }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { rule: AlertRule };
    expect(patched.rule.active).toBe(false);
    expect(patched.rule.threshold).toBe(155);
    expect(patched.rule.version).toBe(2);

    const stalePatch = await app.request(
      `/api/alert/rules/${rule.ruleId}`,
      { method: "PATCH", headers, body: JSON.stringify({ version: 1, threshold: 160 }) },
      env,
    );
    expect(stalePatch.status).toBe(409);

    const listPaused = await app.request("/api/alert/rules?active=0", { headers }, env);
    expect(((await listPaused.json()) as { rules: AlertRule[] }).rules).toHaveLength(1);

    const delRes = await app.request(`/api/alert/rules/${rule.ruleId}`, { method: "DELETE", headers }, env);
    expect(delRes.status).toBe(204);
  });

  it("creates, filters unacked, and acknowledges alert events", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = makeTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const ruleRes = await app.request(
      "/api/alert/rules",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ symbol: "AAPL", kind: "price_below", threshold: 180 }),
      },
      env,
    );
    const { rule } = (await ruleRes.json()) as { rule: AlertRule };

    const evRes = await app.request(
      "/api/alert/events",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ruleId: rule.ruleId,
          symbol: "aapl",
          message: "AAPL price 178.50 fell to/below 180.00",
          triggeredValue: 178.5,
        }),
      },
      env,
    );
    expect(evRes.status).toBe(201);
    const { event } = (await evRes.json()) as { event: AlertEvent };
    expect(event.eventId.startsWith("ale_")).toBe(true);
    expect(event.symbol).toBe("AAPL");
    expect(event.acked).toBe(false);

    const openBefore = await app.request("/api/alert/events?unacked=1", { headers }, env);
    expect(((await openBefore.json()) as { events: AlertEvent[] }).events).toHaveLength(1);

    const ackRes = await app.request(`/api/alert/events/${event.eventId}/ack`, { method: "PATCH", headers }, env);
    expect(ackRes.status).toBe(200);
    const acked = (await ackRes.json()) as { event: AlertEvent };
    expect(acked.event.acked).toBe(true);
    expect(acked.event.ackedBy).toBe("RS");
    expect(acked.event.ackedAt).not.toBeNull();

    const openAfter = await app.request("/api/alert/events?unacked=1", { headers }, env);
    expect(((await openAfter.json()) as { events: AlertEvent[] }).events).toHaveLength(0);
  });

  it("rejects unknown fields via strictObject and created_by injection", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = makeTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const bad = await app.request(
      "/api/alert/rules",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "price_above", threshold: 100, extra: true }),
      },
      env,
    );
    expect(bad.status).toBe(400);

    const forged = await app.request(
      "/api/alert/rules",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "price_above", threshold: 100, createdBy: "u_admin" }),
      },
      env,
    );
    expect(forged.status).toBe(400);
  });
});
