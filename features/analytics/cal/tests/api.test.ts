// @vitest-environment node
import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { calApp } from "../api";

function makeTestApp(jwks: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", crypto.randomUUID());
    await next();
  });
  api.use("*", authenticate({ jwks }));
  api.route("/cal", calApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });
  return app;
}

describe("CAL API (/api/cal/events)", () => {
  it("creates, filters, updates with version check, rejects bad payloads, and deletes events", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = makeTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    // Create event
    const createRes = await app.request(
      "/api/cal/events",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "NVDA GTC Keynote",
          eventDate: "2027-03-16",
          timeUk: "16:00 UK",
          category: "custom",
          impact: "high",
          symbol: "nvda",
          note: "AI roadmap update",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { event } = (await createRes.json()) as {
      event: { eventId: string; symbol: string | null; version: number; title: string };
    };
    expect(event.symbol).toBe("NVDA");
    expect(event.version).toBe(1);
    expect(event.eventId.startsWith("cal_")).toBe(true);

    // Reject invalid date
    const badRes = await app.request(
      "/api/cal/events",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "Bad date", eventDate: "16/03/2027" }),
      },
      env,
    );
    expect(badRes.status).toBe(400);

    // Filter by date window and symbol
    const listHit = await app.request(
      "/api/cal/events?from=2027-03-01&to=2027-03-31&symbol=nvda",
      { headers },
      env,
    );
    expect(listHit.status).toBe(200);
    const hitBody = (await listHit.json()) as { events: { eventId: string }[] };
    expect(hitBody.events.map((e) => e.eventId)).toEqual([event.eventId]);

    const listMiss = await app.request(
      "/api/cal/events?from=2027-04-01&to=2027-04-30",
      { headers },
      env,
    );
    expect(listMiss.status).toBe(200);
    const missBody = (await listMiss.json()) as { events: unknown[] };
    expect(missBody.events).toEqual([]);

    // Patch with valid version
    const patchOk = await app.request(
      `/api/cal/events/${event.eventId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, title: "NVDA GTC Keynote (Updated)", impact: "medium" }),
      },
      env,
    );
    expect(patchOk.status).toBe(200);
    const patched = (await patchOk.json()) as { event: { version: number; title: string; impact: string } };
    expect(patched.event.version).toBe(2);
    expect(patched.event.title).toBe("NVDA GTC Keynote (Updated)");
    expect(patched.event.impact).toBe("medium");

    // Stale version conflict
    const patchConflict = await app.request(
      `/api/cal/events/${event.eventId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, title: "Should fail" }),
      },
      env,
    );
    expect(patchConflict.status).toBe(409);

    // Delete
    const delRes = await app.request(`/api/cal/events/${event.eventId}`, { method: "DELETE", headers }, env);
    expect(delRes.status).toBe(204);

    // Confirm deleted
    const delAgain = await app.request(`/api/cal/events/${event.eventId}`, { method: "DELETE", headers }, env);
    expect(delAgain.status).toBe(404);
  });
});
