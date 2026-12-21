import { Hono } from "hono";
import { z } from "zod";
import { isUniqueViolation, newId, parseBody } from "../../../core/api/http";
import { versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError, conflictError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import { isDriveLink, LINK_KINDS, type LibraryLink } from "./types";

const createSchema = z.strictObject({
  symbol: z.string().trim().max(30).toUpperCase().default(""),
  title: z.string().trim().min(1).max(200),
  kind: z.enum(LINK_KINDS),
  url: z.string().trim().max(4096).refine(isDriveLink, "Paste a OneDrive or SharePoint HTTPS sharing link."),
});

export const libApp = new Hono<AppEnv>();

libApp.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT l.id, l.symbol, l.title, l.kind, l.url, l.version,
            l.created_at AS createdAt, COALESCE(u.initials, l.created_by) AS createdBy
     FROM lib_links l LEFT JOIN users u ON l.created_by = u.user_id
     WHERE l.archived_at IS NULL ORDER BY l.created_at DESC`,
  ).all<LibraryLink>();
  return c.json({ links: results });
});

libApp.post("/", async (c) => {
  const { symbol, title, kind, url } = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const userId = c.var.user.userId;
  const id = newId("lib");
  const createdAt = new Date().toISOString();
  const metadata = { id, symbol, title, kind, createdAt, version: 1 };
  try {
    await writeWithAudit(db, {
      statements: [db.prepare(
        "INSERT INTO lib_links (id, symbol, title, kind, url, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, symbol, title, kind, url, userId, createdAt)],
      audit: {
        feature: "lib", action: "create", tableName: "lib_links", recordId: id,
        userId, requestId: c.var.requestId, after: metadata,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", "This link is already in the library for this ticker.");
    throw e;
  }
  const link: LibraryLink = { ...metadata, url, createdBy: c.var.user.initials ?? userId };
  return c.json({ link }, 201);
});

libApp.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const version = z.coerce.number().int().positive().safeParse(c.req.query("version"));
  if (!version.success) throw new ApiError("bad_request", "Provide the link version.");
  const db = c.env.DB;
  const before = await db.prepare(
    "SELECT id, symbol, title, kind, version, archived_at AS archivedAt FROM lib_links WHERE id = ?",
  ).bind(id).first();
  if (!before) throw new ApiError("not_found", "No such link.");
  if (before["archivedAt"] !== null) throw conflictError();
  const archivedAt = new Date().toISOString();
  await versionedUpdate(db, {
    table: "lib_links", pkColumn: "id", id, expectedVersion: version.data, set: { archived_at: archivedAt },
  }, {
    feature: "lib", action: "archive", tableName: "lib_links", recordId: id,
    userId: c.var.user.userId, requestId: c.var.requestId, before,
    after: { ...before, archivedAt, version: version.data + 1 },
  });
  return c.json({ ok: true });
});
