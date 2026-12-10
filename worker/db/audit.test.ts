// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError, CONFLICT_MESSAGE } from "../errors";
import { createFakeD1, seedUsers } from "../testing";
import { rejectCreatedBy, versionedUpdate, writeWithAudit } from "./audit";

let ctx: ReturnType<typeof createFakeD1>;
const audit = {
  userId: "u_admin",
  feature: "admin",
  action: "update",
  tableName: "users",
  recordId: "u_view",
  before: { initials: "VW" },
  after: { initials: "VX" },
  requestId: "ray-1",
};
const upd = (expectedVersion: number) => ({
  table: "users",
  pkColumn: "user_id",
  id: "u_view",
  expectedVersion,
  set: { initials: "VX" },
});
const count = () =>
  (ctx.raw.prepare("SELECT count(*) AS n FROM audit_log").get() as { n: number }).n;

beforeEach(() => {
  ctx = createFakeD1();
  seedUsers(ctx.raw);
});

describe("versionedUpdate", () => {
  it("updates, bumps version and writes one audit row", async () => {
    await versionedUpdate(ctx.d1, upd(1), audit);
    const row = ctx.raw.prepare("SELECT initials, version FROM users WHERE user_id='u_view'").get();
    expect(row).toMatchObject({ initials: "VX", version: 2 });
    expect(count()).toBe(1);
  });
  it("throws 409 on a stale version and writes no audit row", async () => {
    const err = await versionedUpdate(ctx.d1, upd(7), audit).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("conflict");
    expect((err as ApiError).message).toBe(CONFLICT_MESSAGE);
    expect(count()).toBe(0);
    expect(ctx.raw.prepare("SELECT version FROM users WHERE user_id='u_view'").get()).toMatchObject({ version: 1 });
  });
  it("rejects unsafe identifiers", async () => {
    await expect(
      versionedUpdate(ctx.d1, { ...upd(1), set: { "initials = 'x' --": "a" } }, audit),
    ).rejects.toThrow();
  });
});

describe("writeWithAudit", () => {
  it("is atomic: a failing statement rolls back the audit row", async () => {
    const bad = ctx.d1.prepare("INSERT INTO users (user_id, email, username, initials, role) VALUES (?,?,?,?,?)")
      .bind("x", "x@example.com", "x", "X", "superuser");
    await expect(writeWithAudit(ctx.d1, { statements: [bad], audit })).rejects.toThrow();
    expect(count()).toBe(0);
  });
  it("writes both on success", async () => {
    const ok = ctx.d1.prepare("INSERT INTO users (user_id, email, username, initials, role) VALUES (?,?,?,?,?)")
      .bind("x", "x@example.com", "x", "X", "view");
    await writeWithAudit(ctx.d1, { statements: [ok], audit });
    expect(count()).toBe(1);
  });
});

describe("audit_log append-only", () => {
  it("blocks UPDATE and DELETE", async () => {
    await versionedUpdate(ctx.d1, upd(1), audit);
    expect(() => ctx.raw.exec("UPDATE audit_log SET user_id='z'")).toThrow(/append-only/);
    expect(() => ctx.raw.exec("DELETE FROM audit_log")).toThrow(/append-only/);
  });
});

describe("users constraints", () => {
  it("email is unique case-insensitively", () => {
    expect(() =>
      ctx.raw.exec("INSERT INTO users (user_id,email,username,initials,role) VALUES ('d','JAYDENFUNG1@gmail.com','d','D','view')"),
    ).toThrow();
  });
});

describe("rejectCreatedBy", () => {
  it("rejects created_by / createdBy, also nested", () => {
    for (const body of [{ created_by: "x" }, { createdBy: "x" }, { a: [{ b: { created_by: 1 } }] }]) {
      expect(() => rejectCreatedBy(body)).toThrow(ApiError);
    }
  });
  it("passes clean bodies", () => {
    expect(() => rejectCreatedBy({ note: "created by me", n: 1 })).not.toThrow();
    expect(() => rejectCreatedBy(null)).not.toThrow();
  });
});
