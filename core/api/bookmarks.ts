import { Hono } from "hono";
import { z } from "zod";
import { auditStatement } from "../../worker/db/audit";
import { ApiError, conflictError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { parseBody } from "./http";

/** GO subcommands that cannot be used as a bookmark name. */
export const BOOKMARK_SUBCOMMANDS = ["SAVE", "DELETE"] as const;

/** Validates and normalises a bookmark name from the URL. Anything else is a 400. */
function normaliseName(raw: string): string {
  if (!/^[A-Za-z0-9_-]{1,20}$/.test(raw)) {
    throw new ApiError("bad_request", "name: use 1 to 20 letters, digits, underscores, or hyphens.");
  }
  const upper = raw.toUpperCase();
  if ((BOOKMARK_SUBCOMMANDS as readonly string[]).includes(upper)) {
    throw new ApiError("bad_request", `name: ${upper} is reserved for GO.`);
  }
  return upper;
}

const putSchema = z.strictObject({
  commandText: z.string().trim().min(1, "Enter a command.").max(200, "Command can be at most 200 characters."),
  label: z.string().trim().max(80, "Label can be at most 80 characters.").nullable().optional(),
  updatedAt: z
    .string()
    .refine((s) => !Number.isNaN(Date.parse(s)), "Use an ISO date and time")
    .optional(),
});

interface BookmarkRow {
  name: string;
  command_text: string;
  label: string | null;
  updated_at: string;
}

const toApi = (r: BookmarkRow) => ({
  name: r.name,
  commandText: r.command_text,
  label: r.label,
  updatedAt: r.updated_at,
});

async function load(db: D1Database, userId: string, name: string): Promise<BookmarkRow | null> {
  return db
    .prepare("SELECT name, command_text, label, updated_at FROM user_bookmarks WHERE user_id = ? AND name = ?")
    .bind(userId, name)
    .first<BookmarkRow>();
}

/** Personal command bookmarks / aliases for the signed-in user. Every query is scoped to c.var.user.userId. */
export const bookmarksApp = new Hono<AppEnv>();

// GET /api/bookmarks
bookmarksApp.get("/", async (c) => {
  const { results } = await c.env.DB
    .prepare("SELECT name, command_text, label, updated_at FROM user_bookmarks WHERE user_id = ? ORDER BY name")
    .bind(c.var.user.userId)
    .all<BookmarkRow>();
  return c.json({ bookmarks: results.map(toApi) });
});

// PUT /api/bookmarks/:name  (upsert; 409 when client's updatedAt is older than the stored row)
bookmarksApp.put("/:name", async (c) => {
  const name = normaliseName(c.req.param("name"));
  const input = await parseBody(c.req.raw, putSchema);
  const userId = c.var.user.userId;
  const db = c.env.DB;
  const before = await load(db, userId, name);
  if (before && input.updatedAt !== undefined && Date.parse(input.updatedAt) < Date.parse(before.updated_at)) {
    throw conflictError();
  }
  const label = input.label && input.label.length > 0 ? input.label : null;
  const updatedAt = new Date().toISOString();
  const upsert = db
    .prepare(
      `INSERT INTO user_bookmarks (user_id, name, command_text, label, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, name) DO UPDATE SET command_text = excluded.command_text, label = excluded.label, updated_at = excluded.updated_at`,
    )
    .bind(userId, name, input.commandText, label, updatedAt);
  const after: BookmarkRow = { name, command_text: input.commandText, label, updated_at: updatedAt };
  await db.batch([
    upsert,
    auditStatement(db, {
      userId,
      feature: "bookmark",
      action: before ? "update" : "create",
      tableName: "user_bookmarks",
      recordId: `${userId}/${name}`,
      before: before ? toApi(before) : undefined,
      after: toApi(after),
      requestId: c.var.requestId,
    }),
  ]);
  return c.json(toApi(after));
});

// DELETE /api/bookmarks/:name  (204)
bookmarksApp.delete("/:name", async (c) => {
  const name = normaliseName(c.req.param("name"));
  const userId = c.var.user.userId;
  const db = c.env.DB;
  const before = await load(db, userId, name);
  if (!before) throw new ApiError("not_found", "No such bookmark.");
  const del = db.prepare("DELETE FROM user_bookmarks WHERE user_id = ? AND name = ?").bind(userId, name);
  await db.batch([
    del,
    auditStatement(db, {
      userId,
      feature: "bookmark",
      action: "delete",
      tableName: "user_bookmarks",
      recordId: `${userId}/${name}`,
      before: toApi(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
