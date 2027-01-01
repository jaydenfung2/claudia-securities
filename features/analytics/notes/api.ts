import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { rejectCreatedBy, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import { matchesNoteQuery, normalizeSymbols, normalizeTags, parseJsonStringArray } from "./notesLib";
import { NOTE_FOLDERS, type NoteDoc, type NoteFolder } from "./types";

interface NoteDocRow {
  note_id: string;
  title: string;
  body: string;
  folder: NoteFolder;
  tags_json: string;
  symbols_json: string;
  pinned: number;
  archived_at: string | null;
  created_by: string;
  created_initials: string | null;
  updated_by: string;
  updated_initials: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

const SELECT_DOCS = `SELECT n.note_id, n.title, n.body, n.folder, n.tags_json, n.symbols_json,
                            n.pinned, n.archived_at,
                            n.created_by, uc.initials AS created_initials,
                            n.updated_by, uu.initials AS updated_initials,
                            n.created_at, n.updated_at, n.version
                       FROM notes_docs n
                       LEFT JOIN users uc ON uc.user_id = n.created_by
                       LEFT JOIN users uu ON uu.user_id = n.updated_by`;

function toJson(r: NoteDocRow): NoteDoc {
  return {
    noteId: r.note_id,
    title: r.title,
    body: r.body,
    folder: r.folder,
    tags: parseJsonStringArray(r.tags_json),
    symbols: parseJsonStringArray(r.symbols_json),
    pinned: r.pinned === 1,
    archivedAt: r.archived_at,
    createdBy: r.created_initials ?? r.created_by,
    updatedBy: r.updated_initials ?? r.updated_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    version: r.version,
  };
}

const tagsField = z.array(z.string().max(60)).max(50).transform((arr) => normalizeTags(arr));
const symbolsField = z.array(z.string().max(30)).max(50).transform((arr) => normalizeSymbols(arr));

const createDocSchema = z.strictObject({
  title: z.string().trim().min(1, "Title is required.").max(200),
  body: z.string().max(50000).default(""),
  folder: z.enum(NOTE_FOLDERS).default("desk"),
  tags: tagsField.default([]),
  symbols: symbolsField.default([]),
  pinned: z.boolean().default(false),
});

const patchDocSchema = z
  .strictObject({
    version: z.number().int().min(1),
    title: z.string().trim().min(1, "Title is required.").max(200).optional(),
    body: z.string().max(50000).optional(),
    folder: z.enum(NOTE_FOLDERS).optional(),
    tags: tagsField.optional(),
    symbols: symbolsField.optional(),
    pinned: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

const versionOnlySchema = z.strictObject({
  version: z.number().int().min(1).optional(),
});

async function readOptionalVersion(req: Request): Promise<number | undefined> {
  const text = await req.text();
  if (!text.trim()) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ApiError("bad_request", "Invalid JSON body.");
  }
  rejectCreatedBy(json);
  const parsed = versionOnlySchema.safeParse(json);
  if (!parsed.success) {
    throw new ApiError("bad_request", parsed.error.issues[0]?.message ?? "Invalid request body.");
  }
  return parsed.data.version;
}

export const notesApp = new Hono<AppEnv>();

// GET /api/notes/docs?folder=&symbol=&tag=&q=&includeArchived=
notesApp.get("/docs", async (c) => {
  const folderParam = c.req.query("folder")?.trim().toLowerCase();
  const symbolParam = c.req.query("symbol")?.trim().toUpperCase() ?? "";
  const tagParam = c.req.query("tag")?.trim().replace(/^#+/, "").toLowerCase() ?? "";
  const qParam = c.req.query("q")?.trim() ?? "";
  const includeArchivedRaw = c.req.query("includeArchived")?.trim().toLowerCase();
  const includeArchived = includeArchivedRaw === "true" || includeArchivedRaw === "1";

  const clauses: string[] = [];
  const binds: string[] = [];

  if (!includeArchived) {
    clauses.push("n.archived_at IS NULL");
  }
  if (folderParam && folderParam !== "all") {
    if (!NOTE_FOLDERS.includes(folderParam as NoteFolder)) {
      throw new ApiError("bad_request", `Invalid folder: ${folderParam}.`);
    }
    clauses.push("n.folder = ?");
    binds.push(folderParam);
  }

  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  const sql = `${SELECT_DOCS}${where} ORDER BY n.pinned DESC, n.updated_at DESC`;
  const stmt = c.env.DB.prepare(sql);
  const { results } = await (binds.length > 0 ? stmt.bind(...binds) : stmt).all<NoteDocRow>();

  let docs = results.map(toJson);
  if (symbolParam) {
    docs = docs.filter((d) => d.symbols.some((s) => s.toUpperCase() === symbolParam));
  }
  if (tagParam) {
    docs = docs.filter((d) => d.tags.some((t) => t.toLowerCase() === tagParam));
  }
  if (qParam) {
    docs = docs.filter((d) => matchesNoteQuery(d, qParam));
  }

  return c.json({ docs });
});

// POST /api/notes/docs
notesApp.post("/docs", async (c) => {
  const body = await parseBody(c.req.raw, createDocSchema);
  const db = c.env.DB;
  const id = newId("ntd");
  const now = new Date().toISOString();
  const tagsJson = JSON.stringify(body.tags);
  const symbolsJson = JSON.stringify(body.symbols);
  const pinnedInt = body.pinned ? 1 : 0;

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO notes_docs (
             note_id, title, body, folder, tags_json, symbols_json,
             pinned, archived_at, created_by, updated_by, created_at, updated_at, version
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 1)`,
        )
        .bind(
          id,
          body.title,
          body.body,
          body.folder,
          tagsJson,
          symbolsJson,
          pinnedInt,
          c.var.user.userId,
          c.var.user.userId,
          now,
          now,
        ),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "notes",
      action: "create",
      tableName: "notes_docs",
      recordId: id,
      after: {
        noteId: id,
        title: body.title,
        folder: body.folder,
        tags: body.tags,
        symbols: body.symbols,
        pinned: body.pinned,
      },
      requestId: c.var.requestId,
    },
  });

  const row = await db.prepare(`${SELECT_DOCS} WHERE n.note_id = ?`).bind(id).first<NoteDocRow>();
  if (!row) throw new ApiError("internal", "Note was not saved.");
  return c.json({ doc: toJson(row) }, 201);
});

// PATCH /api/notes/docs/:id
notesApp.patch("/docs/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchDocSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_DOCS} WHERE n.note_id = ?`).bind(id).first<NoteDocRow>();
  if (!before) throw new ApiError("not_found", "No such note.");

  const now = new Date().toISOString();
  const set: Record<string, string | number | null> = {
    updated_by: c.var.user.userId,
    updated_at: now,
  };
  if (body.title !== undefined) set["title"] = body.title;
  if (body.body !== undefined) set["body"] = body.body;
  if (body.folder !== undefined) set["folder"] = body.folder;
  if (body.tags !== undefined) set["tags_json"] = JSON.stringify(body.tags);
  if (body.symbols !== undefined) set["symbols_json"] = JSON.stringify(body.symbols);
  if (body.pinned !== undefined) set["pinned"] = body.pinned ? 1 : 0;

  const beforeJson = toJson(before);
  await versionedUpdate(
    db,
    { table: "notes_docs", pkColumn: "note_id", id, expectedVersion: body.version, set },
    {
      userId: c.var.user.userId,
      feature: "notes",
      action: "update",
      tableName: "notes_docs",
      recordId: id,
      before: beforeJson,
      after: {
        ...beforeJson,
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.body !== undefined ? { body: body.body } : {}),
        ...(body.folder !== undefined ? { folder: body.folder } : {}),
        ...(body.tags !== undefined ? { tags: body.tags } : {}),
        ...(body.symbols !== undefined ? { symbols: body.symbols } : {}),
        ...(body.pinned !== undefined ? { pinned: body.pinned } : {}),
        updatedBy: c.var.user.initials ?? c.var.user.userId,
        updatedAt: now,
        version: body.version + 1,
      },
      requestId: c.var.requestId,
    },
  );

  const after = await db.prepare(`${SELECT_DOCS} WHERE n.note_id = ?`).bind(id).first<NoteDocRow>();
  return c.json({ doc: after ? toJson(after) : null });
});

// POST /api/notes/docs/:id/archive (soft-archive; never hard-deletes)
notesApp.post("/docs/:id/archive", async (c) => {
  const id = c.req.param("id");
  const requestedVersion = await readOptionalVersion(c.req.raw);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_DOCS} WHERE n.note_id = ?`).bind(id).first<NoteDocRow>();
  if (!before) throw new ApiError("not_found", "No such note.");

  const expectedVersion = requestedVersion ?? before.version;
  const now = new Date().toISOString();
  const beforeJson = toJson(before);
  await versionedUpdate(
    db,
    {
      table: "notes_docs",
      pkColumn: "note_id",
      id,
      expectedVersion,
      set: {
        archived_at: now,
        updated_by: c.var.user.userId,
        updated_at: now,
      },
    },
    {
      userId: c.var.user.userId,
      feature: "notes",
      action: "archive",
      tableName: "notes_docs",
      recordId: id,
      before: beforeJson,
      after: {
        ...beforeJson,
        archivedAt: now,
        updatedBy: c.var.user.initials ?? c.var.user.userId,
        updatedAt: now,
        version: expectedVersion + 1,
      },
      requestId: c.var.requestId,
    },
  );

  const after = await db.prepare(`${SELECT_DOCS} WHERE n.note_id = ?`).bind(id).first<NoteDocRow>();
  return c.json({ doc: after ? toJson(after) : null });
});

// POST /api/notes/docs/:id/restore
notesApp.post("/docs/:id/restore", async (c) => {
  const id = c.req.param("id");
  const requestedVersion = await readOptionalVersion(c.req.raw);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_DOCS} WHERE n.note_id = ?`).bind(id).first<NoteDocRow>();
  if (!before) throw new ApiError("not_found", "No such note.");

  const expectedVersion = requestedVersion ?? before.version;
  const now = new Date().toISOString();
  const beforeJson = toJson(before);
  await versionedUpdate(
    db,
    {
      table: "notes_docs",
      pkColumn: "note_id",
      id,
      expectedVersion,
      set: {
        archived_at: null,
        updated_by: c.var.user.userId,
        updated_at: now,
      },
    },
    {
      userId: c.var.user.userId,
      feature: "notes",
      action: "restore",
      tableName: "notes_docs",
      recordId: id,
      before: beforeJson,
      after: {
        ...beforeJson,
        archivedAt: null,
        updatedBy: c.var.user.initials ?? c.var.user.userId,
        updatedAt: now,
        version: expectedVersion + 1,
      },
      requestId: c.var.requestId,
    },
  );

  const after = await db.prepare(`${SELECT_DOCS} WHERE n.note_id = ?`).bind(id).first<NoteDocRow>();
  return c.json({ doc: after ? toJson(after) : null });
});
