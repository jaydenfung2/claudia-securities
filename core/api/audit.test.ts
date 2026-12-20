import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../../worker/types";
import { auditApp } from "./audit";

function makeTestApp(rows: Record<string, unknown>[]) {
  const captured: { sql: string; binds: unknown[] }[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...binds: unknown[]) {
          captured.push({ sql, binds });
          return {
            async all() {
              return { results: rows };
            },
          };
        },
      };
    },
  } as unknown as D1Database;

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("requestId", "req-1");
    c.set("user", { userId: "u1", email: "a@b.com", username: "a", initials: "AB", role: "view" });
    await next();
  });
  app.route("/audit", auditApp);
  return { app, db, captured };
}

describe("core/api/audit", () => {
  it("returns mapped entries ordered newest first and applies filters", async () => {
    const spy = vi.fn();
    const { app, db, captured } = makeTestApp([
      {
        audit_id: 42,
        at: "2026-12-20T10:00:00.000Z",
        user_id: "u1",
        initials: "PM",
        feature: "trade",
        action: "approve",
        table_name: "trades",
        record_id: "t1",
        before: '{"status":"proposed"}',
        after: '{"status":"booked"}',
        request_id: "ray-1",
      },
    ]);
    spy();
    const res = await app.request(
      "/audit?table=trades&action=approve&user=PM&from=2026-12-01&to=2026-12-31&limit=50",
      undefined,
      { DB: db } as AppEnv["Bindings"],
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entries: { auditId: number; userInitials: string; tableName: string }[] };
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]!.auditId).toBe(42);
    expect(body.entries[0]!.userInitials).toBe("PM");
    expect(body.entries[0]!.tableName).toBe("trades");
    expect(captured[0]!.sql).toContain("WHERE");
    expect(captured[0]!.binds).toContain("2026-12-31T23:59:59.999Z");
    expect(captured[0]!.binds.at(-1)).toBe(50);
  });
});
