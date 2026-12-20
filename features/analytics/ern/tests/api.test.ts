// @vitest-environment node
import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { describe, expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { ernApp } from "../api";
import type { ErnNote } from "../types";

function makeTestApp(jwks: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", crypto.randomUUID());
    await next();
  });
  api.use("*", authenticate({ jwks }));
  api.route("/ern", ernApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });
  return app;
}

describe("ERN API (/api/ern/notes)", () => {
  it("supports create, list/filter, versioned patch, conflict check, and delete", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = makeTestApp(jwks);
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const badCreate = await app.request(
      "/api/ern/notes",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ symbol: "NVDA", fiscalPeriod: "Q4 FY2025", stance: "bullish", note: "Beat", createdBy: "spoof" }),
      },
      env,
    );
    expect(badCreate.status).toBe(400);

    const createRes = await app.request(
      "/api/ern/notes",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ symbol: "nvda", fiscalPeriod: "Q4 FY2025", stance: "bullish", note: "Strong beat and raise." }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { note } = (await createRes.json()) as { note: ErnNote };
    expect(note.noteId.startsWith("ern_")).toBe(true);
    expect(note.symbol).toBe("NVDA");
    expect(note.version).toBe(1);

    const listAll = await app.request("/api/ern/notes", { headers }, env);
    expect(listAll.status).toBe(200);
    const { notes: allNotes } = (await listAll.json()) as { notes: ErnNote[] };
    expect(allNotes).toHaveLength(1);

    const listFiltered = await app.request("/api/ern/notes?symbol=aapl", { headers }, env);
    expect(listFiltered.status).toBe(200);
    const { notes: aaplNotes } = (await listFiltered.json()) as { notes: ErnNote[] };
    expect(aaplNotes).toHaveLength(0);

    const patchOk = await app.request(
      `/api/ern/notes/${note.noteId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, stance: "watch", note: "Watching gross margin guidance." }),
      },
      env,
    );
    expect(patchOk.status).toBe(200);
    const { note: updated } = (await patchOk.json()) as { note: ErnNote };
    expect(updated.version).toBe(2);
    expect(updated.stance).toBe("watch");

    const patchConflict = await app.request(
      `/api/ern/notes/${note.noteId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version: 1, note: "Stale write" }),
      },
      env,
    );
    expect(patchConflict.status).toBe(409);

    const delOk = await app.request(`/api/ern/notes/${note.noteId}`, { method: "DELETE", headers }, env);
    expect(delOk.status).toBe(204);

    const delMissing = await app.request(`/api/ern/notes/${note.noteId}`, { method: "DELETE", headers }, env);
    expect(delMissing.status).toBe(404);
  });
});
