import { Hono } from "hono";
import { z } from "zod";
import { isUniqueViolation, newId, parseBody } from "../../../core/api/http";
import { auditStatement, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import type { OwnWatch } from "./types";

interface WatchRow {
  watch_id: string;
  holder_name: string;
  cik: string | null;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT w.watch_id, w.holder_name, w.cik, w.note,
                       w.created_by, u.initials, w.created_at, w.version
                  FROM own_watches w
                  LEFT JOIN users u ON u.user_id = w.created_by`;

function toJson(r: WatchRow): OwnWatch {
  return {
    watchId: r.watch_id,
    holderName: r.holder_name,
    cik: r.cik,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const createSchema = z.strictObject({
  holderName: z.string().trim().min(1).max(160),
  cik: z
    .string()
    .trim()
    .max(20)
    .transform((s) => (s === "" ? null : s))
    .nullish(),
  note: z
    .string()
    .trim()
    .max(500)
    .transform((s) => (s === "" ? null : s))
    .nullish(),
});

export const ownApp = new Hono<AppEnv>();

// GET /api/own/watches
ownApp.get("/watches", async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT} ORDER BY w.holder_name COLLATE NOCASE`).all<WatchRow>();
  return c.json({ watches: results.map(toJson) });
});

// POST /api/own/watches
ownApp.post("/watches", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("own");
  const now = new Date().toISOString();
  const cik = body.cik ?? null;
  const note = body.note ?? null;
  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO own_watches (watch_id, holder_name, cik, note, created_by, created_at, version)
             VALUES (?, ?, ?, ?, ?, ?, 1)`,
          )
          .bind(id, body.holderName, cik, note, c.var.user.userId, now),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "own",
        action: "create",
        tableName: "own_watches",
        recordId: id,
        after: { watchId: id, holderName: body.holderName, cik, note },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      throw new ApiError("conflict", `"${body.holderName}" is already on the watch list.`);
    }
    throw e;
  }
  const row = await db.prepare(`${SELECT} WHERE w.watch_id = ?`).bind(id).first<WatchRow>();
  if (!row) throw new ApiError("internal", "Watch entry was not saved.");
  return c.json({ watch: toJson(row) }, 201);
});

// DELETE /api/own/watches/:id
ownApp.delete("/watches/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE w.watch_id = ?`).bind(id).first<WatchRow>();
  if (!before) throw new ApiError("not_found", "No such watch entry.");
  await db.batch([
    db.prepare("DELETE FROM own_watches WHERE watch_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "own",
      action: "delete",
      tableName: "own_watches",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
