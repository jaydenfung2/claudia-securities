// @vitest-environment node
import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { describe, expect, it } from "vitest";
import { authenticate, requireRole } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { notesApp } from "../api";
import type { NoteDoc } from "../types";

function makeTestApp(jwks: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();
  api.use("*", async (c, next) => {
    c.set("requestId", "req_notes_test");
    await next();
  });
  api.use("*", authenticate({ jwks }));
  const requireResearch = requireRole("research");
  api.use("/notes/*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return requireResearch(c, next);
    await next();
  });
  api.route("/notes", notesApp);
  app.route("/api", api);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    return c.json(errorBody("internal", "Unexpected error."), 500);
  });
  return app;
}

describe("NOTES API (/api/notes)", () => {
  it("supports CRUD, filtering, role gating, 409 conflicts, soft-archive/restore, and audit trail", async () => {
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
      "/api/notes/docs",
      { method: "POST", headers: vHeaders, body: JSON.stringify({ title: "Nope" }) },
      env,
    );
    expect(viewDenied.status).toBe(403);

    // Reject createdBy spoofing
    const spoofRes = await app.request(
      "/api/notes/docs",
      {
        method: "POST",
        headers: rHeaders,
        body: JSON.stringify({ title: "Spoof", createdBy: "u_admin" }),
      },
      env,
    );
    expect(spoofRes.status).toBe(400);

    // Create note
    const createRes = await app.request(
      "/api/notes/docs",
      {
        method: "POST",
        headers: rHeaders,
        body: JSON.stringify({
          title: "NVDA channel checks",
          body: "# Summary\nDemand stays tight.",
          folder: "research",
          tags: ["#Semis", "AI", "semis"],
          symbols: ["nvda", "tsm", "NVDA"],
          pinned: true,
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { doc } = (await createRes.json()) as { doc: NoteDoc };
    expect(doc.noteId).toMatch(/^ntd_/);
    expect(doc.folder).toBe("research");
    expect(doc.tags).toEqual(["semis", "ai"]);
    expect(doc.symbols).toEqual(["NVDA", "TSM"]);
    expect(doc.pinned).toBe(true);
    expect(doc.archivedAt).toBeNull();
    expect(doc.createdBy).toBe("RS");
    expect(doc.updatedBy).toBe("RS");
    expect(doc.version).toBe(1);

    // Create second note in another folder
    const create2 = await app.request(
      "/api/notes/docs",
      {
        method: "POST",
        headers: rHeaders,
        body: JSON.stringify({
          title: "Weekly IC prep",
          body: "Review macro duration risk.",
          folder: "ic",
          tags: ["macro"],
          symbols: ["NVDAX"],
          pinned: false,
        }),
      },
      env,
    );
    expect(create2.status).toBe(201);

    // Filter checks (exact symbol match must not match NVDAX)
    const bySymbol = await app.request("/api/notes/docs?symbol=nvda", { headers: vHeaders }, env);
    expect(bySymbol.status).toBe(200);
    expect(((await bySymbol.json()) as { docs: NoteDoc[] }).docs.map((d) => d.noteId)).toEqual([doc.noteId]);

    const byFolder = await app.request("/api/notes/docs?folder=research", { headers: vHeaders }, env);
    expect(((await byFolder.json()) as { docs: NoteDoc[] }).docs).toHaveLength(1);

    const byTag = await app.request("/api/notes/docs?tag=ai", { headers: vHeaders }, env);
    expect(((await byTag.json()) as { docs: NoteDoc[] }).docs).toHaveLength(1);

    const byQuery = await app.request("/api/notes/docs?q=duration", { headers: vHeaders }, env);
    expect(((await byQuery.json()) as { docs: NoteDoc[] }).docs).toHaveLength(1);

    const badFolder = await app.request("/api/notes/docs?folder=invalid", { headers: vHeaders }, env);
    expect(badFolder.status).toBe(400);

    // Versioned PATCH by PM updates updatedBy initials
    const patchOk = await app.request(
      `/api/notes/docs/${doc.noteId}`,
      {
        method: "PATCH",
        headers: pmHeaders,
        body: JSON.stringify({ version: 1, title: "NVDA channel checks (v2)", body: "Updated checks." }),
      },
      env,
    );
    expect(patchOk.status).toBe(200);
    const patched = ((await patchOk.json()) as { doc: NoteDoc }).doc;
    expect(patched.version).toBe(2);
    expect(patched.updatedBy).toBe("PM");
    expect(patched.createdBy).toBe("RS");

    // Stale version conflict returns 409
    const conflictRes = await app.request(
      `/api/notes/docs/${doc.noteId}`,
      {
        method: "PATCH",
        headers: rHeaders,
        body: JSON.stringify({ version: 1, title: "Stale overwrite" }),
      },
      env,
    );
    expect(conflictRes.status).toBe(409);

    // Soft-archive with stale version returns 409
    const arcConflict = await app.request(
      `/api/notes/docs/${doc.noteId}/archive`,
      { method: "POST", headers: rHeaders, body: JSON.stringify({ version: 1 }) },
      env,
    );
    expect(arcConflict.status).toBe(409);

    // Soft-archive succeeds and hides from default list
    const arcOk = await app.request(
      `/api/notes/docs/${doc.noteId}/archive`,
      { method: "POST", headers: rHeaders, body: JSON.stringify({ version: 2 }) },
      env,
    );
    expect(arcOk.status).toBe(200);
    const archived = ((await arcOk.json()) as { doc: NoteDoc }).doc;
    expect(archived.archivedAt).toBeTruthy();
    expect(archived.version).toBe(3);

    const activeList = await app.request("/api/notes/docs", { headers: vHeaders }, env);
    expect(((await activeList.json()) as { docs: NoteDoc[] }).docs.some((d) => d.noteId === doc.noteId)).toBe(false);

    const withArchived = await app.request("/api/notes/docs?includeArchived=true", { headers: vHeaders }, env);
    expect(((await withArchived.json()) as { docs: NoteDoc[] }).docs.some((d) => d.noteId === doc.noteId)).toBe(true);

    // Restore brings it back
    const restoreOk = await app.request(
      `/api/notes/docs/${doc.noteId}/restore`,
      { method: "POST", headers: pmHeaders, body: JSON.stringify({ version: 3 }) },
      env,
    );
    expect(restoreOk.status).toBe(200);
    const restored = ((await restoreOk.json()) as { doc: NoteDoc }).doc;
    expect(restored.archivedAt).toBeNull();
    expect(restored.version).toBe(4);

    // Verify audit log captured create, update, archive, restore (and NOT 409 conflicts)
    const audits = raw
      .prepare("SELECT action FROM audit_log WHERE table_name = 'notes_docs' AND record_id = ? ORDER BY rowid")
      .all(doc.noteId) as { action: string }[];
    expect(audits.map((a) => a.action)).toEqual(["create", "update", "archive", "restore"]);
  });
});
