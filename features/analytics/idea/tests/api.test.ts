// @vitest-environment node
import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { describe, expect, it } from "vitest";
import { authenticate, requireRole } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { ideaApp } from "../api";
import type { IdeaItem } from "../types";

function makeTestApp(jwks: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", "req_idea_test");
    await next();
  });
  api.use("*", authenticate({ jwks }));
  const requireResearch = requireRole("research");
  api.use("/idea/*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return requireResearch(c, next);
    await next();
  });
  api.route("/idea", ideaApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Unexpected error."), 500);
  });
  return app;
}

describe("IDEA API (/api/idea)", () => {
  it("supports CRUD, filtering, role gating, passed_at auto-set, 409 conflicts, soft-archive/restore, and audit log", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = makeTestApp(jwks);
    const env = makeEnv(d1);

    const researchJwt = await sign({ email: "research@example.com" });
    const pmJwt = await sign({ email: "pm@example.com" });
    const viewJwt = await sign({ email: "view@example.com" });

    const rHeaders = { "Cf-Access-Jwt-Assertion": researchJwt, "Content-Type": "application/json" };
    const pmHeaders = { "Cf-Access-Jwt-Assertion": pmJwt, "Content-Type": "application/json" };
    const vHeaders = { "Cf-Access-Jwt-Assertion": viewJwt, "Content-Type": "application/json" };

    // Viewer cannot create
    const viewDenied = await app.request(
      "/api/idea/items",
      {
        method: "POST",
        headers: vHeaders,
        body: JSON.stringify({ symbol: "NVDA", title: "Nope" }),
      },
      env,
    );
    expect(viewDenied.status).toBe(403);

    // Reject createdBy spoofing
    const spoofRes = await app.request(
      "/api/idea/items",
      {
        method: "POST",
        headers: rHeaders,
        body: JSON.stringify({ symbol: "NVDA", title: "Spoof", createdBy: "u_admin" }),
      },
      env,
    );
    expect(spoofRes.status).toBe(400);

    // Create active long idea
    const createRes = await app.request(
      "/api/idea/items",
      {
        method: "POST",
        headers: rHeaders,
        body: JSON.stringify({
          symbol: "nvda",
          title: "AI rack scale inflection",
          direction: "long",
          stage: "sourcing",
          conviction: 4,
          entryPrice: "120.50",
          targetPrice: "165.00",
          thesisSummary: "Margin expansion from Blackwell mix.",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { item } = (await createRes.json()) as { item: IdeaItem };
    expect(item.ideaId).toMatch(/^ida_/);
    expect(item.symbol).toBe("NVDA");
    expect(item.direction).toBe("long");
    expect(item.stage).toBe("sourcing");
    expect(item.conviction).toBe(4);
    expect(item.passedAt).toBeNull();
    expect(item.ownerInitials).toBe("RS");
    expect(item.createdBy).toBe("RS");
    expect(item.updatedBy).toBe("RS");
    expect(item.version).toBe(1);

    // Create short idea
    const createShort = await app.request(
      "/api/idea/items",
      {
        method: "POST",
        headers: rHeaders,
        body: JSON.stringify({
          symbol: "acme",
          title: "Peak cycle pricing",
          direction: "short",
          stage: "deep_dive",
          conviction: 3,
          entryPrice: "80.00",
          targetPrice: "55.00",
        }),
      },
      env,
    );
    expect(createShort.status).toBe(201);
    const shortItem = ((await createShort.json()) as { item: IdeaItem }).item;

    // Filters
    const byDir = await app.request("/api/idea/items?dir=short", { headers: vHeaders }, env);
    expect(byDir.status).toBe(200);
    expect(((await byDir.json()) as { items: IdeaItem[] }).items.map((x) => x.ideaId)).toEqual([shortItem.ideaId]);

    const bySymbol = await app.request("/api/idea/items?symbol=nvda", { headers: vHeaders }, env);
    expect(((await bySymbol.json()) as { items: IdeaItem[] }).items.map((x) => x.ideaId)).toEqual([item.ideaId]);

    const badStage = await app.request("/api/idea/items?stage=invalid", { headers: vHeaders }, env);
    expect(badStage.status).toBe(400);

    // Invalid negative price rejected
    const badPrice = await app.request(
      `/api/idea/items/${item.ideaId}`,
      {
        method: "PATCH",
        headers: rHeaders,
        body: JSON.stringify({ version: 1, entryPrice: "-5" }),
      },
      env,
    );
    expect(badPrice.status).toBe(400);

    // Transition to passed auto-sets passed_at and falls back passed_price from entry_price
    const passRes = await app.request(
      `/api/idea/items/${item.ideaId}`,
      {
        method: "PATCH",
        headers: pmHeaders,
        body: JSON.stringify({ version: 1, stage: "passed", thesisSummary: "Too rich at 45x." }),
      },
      env,
    );
    expect(passRes.status).toBe(200);
    const passed = ((await passRes.json()) as { item: IdeaItem }).item;
    expect(passed.stage).toBe("passed");
    expect(passed.passedAt).toBeTruthy();
    expect(passed.passedPrice).toBe("120.50");
    expect(passed.updatedBy).toBe("PM");
    expect(passed.createdBy).toBe("RS");
    expect(passed.version).toBe(2);

    // Filter stage=passed returns only the passed item
    const passedList = await app.request("/api/idea/items?stage=passed", { headers: vHeaders }, env);
    expect(((await passedList.json()) as { items: IdeaItem[] }).items.map((x) => x.ideaId)).toEqual([item.ideaId]);

    // Stale version PATCH returns 409
    const conflictPatch = await app.request(
      `/api/idea/items/${item.ideaId}`,
      {
        method: "PATCH",
        headers: rHeaders,
        body: JSON.stringify({ version: 1, title: "Stale overwrite" }),
      },
      env,
    );
    expect(conflictPatch.status).toBe(409);

    // Stale version archive returns 409
    const conflictArchive = await app.request(
      `/api/idea/items/${item.ideaId}/archive`,
      { method: "POST", headers: rHeaders, body: JSON.stringify({ version: 1 }) },
      env,
    );
    expect(conflictArchive.status).toBe(409);

    // Soft-archive succeeds and hides from default list
    const archiveRes = await app.request(
      `/api/idea/items/${item.ideaId}/archive`,
      { method: "POST", headers: rHeaders, body: JSON.stringify({ version: 2 }) },
      env,
    );
    expect(archiveRes.status).toBe(200);
    const archived = ((await archiveRes.json()) as { item: IdeaItem }).item;
    expect(archived.archivedAt).toBeTruthy();
    expect(archived.version).toBe(3);

    const activeList = await app.request("/api/idea/items", { headers: vHeaders }, env);
    expect(((await activeList.json()) as { items: IdeaItem[] }).items.some((x) => x.ideaId === item.ideaId)).toBe(false);

    const allList = await app.request("/api/idea/items?includeArchived=true", { headers: vHeaders }, env);
    expect(((await allList.json()) as { items: IdeaItem[] }).items.some((x) => x.ideaId === item.ideaId)).toBe(true);

    // Restore succeeds
    const restoreRes = await app.request(
      `/api/idea/items/${item.ideaId}/restore`,
      { method: "POST", headers: pmHeaders, body: JSON.stringify({ version: 3 }) },
      env,
    );
    expect(restoreRes.status).toBe(200);
    const restored = ((await restoreRes.json()) as { item: IdeaItem }).item;
    expect(restored.archivedAt).toBeNull();
    expect(restored.version).toBe(4);

    // Audit log recorded create, update, archive, restore (not 409s)
    const audits = raw
      .prepare("SELECT action FROM audit_log WHERE table_name = 'idea_items' AND record_id = ? ORDER BY rowid")
      .all(item.ideaId) as { action: string }[];
    expect(audits.map((a) => a.action)).toEqual(["create", "update", "archive", "restore"]);
  });
});
