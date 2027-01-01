import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { rejectCreatedBy, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import { normalizeSymbol, parsePositivePrice } from "./ideaLib";
import {
  IDEA_DIRECTIONS,
  IDEA_STAGES,
  type IdeaDirection,
  type IdeaItem,
  type IdeaStage,
} from "./types";

interface IdeaItemRow {
  idea_id: string;
  symbol: string;
  title: string;
  direction: IdeaDirection;
  stage: IdeaStage;
  conviction: number;
  entry_price: string | null;
  target_price: string | null;
  passed_price: string | null;
  passed_at: string | null;
  owner_initials: string | null;
  thesis_summary: string;
  archived_at: string | null;
  created_by: string;
  created_initials: string | null;
  updated_by: string;
  updated_initials: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

const SELECT_ITEMS = `SELECT i.idea_id, i.symbol, i.title, i.direction, i.stage, i.conviction,
                             i.entry_price, i.target_price, i.passed_price, i.passed_at,
                             i.owner_initials, i.thesis_summary, i.archived_at,
                             i.created_by, uc.initials AS created_initials,
                             i.updated_by, uu.initials AS updated_initials,
                             i.created_at, i.updated_at, i.version
                        FROM idea_items i
                        LEFT JOIN users uc ON uc.user_id = i.created_by
                        LEFT JOIN users uu ON uu.user_id = i.updated_by`;

function toJson(r: IdeaItemRow): IdeaItem {
  return {
    ideaId: r.idea_id,
    symbol: r.symbol,
    title: r.title,
    direction: r.direction,
    stage: r.stage,
    conviction: r.conviction,
    entryPrice: r.entry_price,
    targetPrice: r.target_price,
    passedPrice: r.passed_price,
    passedAt: r.passed_at,
    ownerInitials: r.owner_initials,
    thesisSummary: r.thesis_summary,
    archivedAt: r.archived_at,
    createdBy: r.created_initials ?? r.created_by,
    updatedBy: r.updated_initials ?? r.updated_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    version: r.version,
  };
}

const symbolField = z
  .string()
  .trim()
  .min(1, "Symbol is required.")
  .max(24)
  .transform((v) => normalizeSymbol(v))
  .refine((v) => /^[A-Z0-9._:/-]{1,24}$/.test(v), "Symbol must contain valid ticker characters.");

const nullablePriceField = z
  .union([z.string(), z.null()])
  .transform((v, ctx) => {
    if (v === null) return null;
    const trimmed = v.trim();
    if (!trimmed) return null;
    const parsed = parsePositivePrice(trimmed);
    if (parsed === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Price must be a positive decimal." });
      return z.NEVER;
    }
    return parsed;
  });

const nullableInitialsField = z
  .union([z.string().trim().max(12), z.null()])
  .transform((v) => (v && v.trim() ? v.trim().toUpperCase() : null));

const nullableIsoField = z
  .union([z.string().trim().max(40), z.null()])
  .transform((v, ctx) => {
    if (v === null || !v.trim()) return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid timestamp." });
      return z.NEVER;
    }
    return d.toISOString();
  });

const createItemSchema = z.strictObject({
  symbol: symbolField,
  title: z.string().trim().min(1, "Title is required.").max(180),
  direction: z.enum(IDEA_DIRECTIONS).default("long"),
  stage: z.enum(IDEA_STAGES).default("sourcing"),
  conviction: z.number().int().min(1).max(5).default(3),
  entryPrice: nullablePriceField.optional().default(null),
  targetPrice: nullablePriceField.optional().default(null),
  passedPrice: nullablePriceField.optional().default(null),
  passedAt: nullableIsoField.optional(),
  ownerInitials: nullableInitialsField.optional(),
  thesisSummary: z.string().max(4000).default(""),
});

const patchItemSchema = z
  .strictObject({
    version: z.number().int().min(1),
    symbol: symbolField.optional(),
    title: z.string().trim().min(1, "Title is required.").max(180).optional(),
    direction: z.enum(IDEA_DIRECTIONS).optional(),
    stage: z.enum(IDEA_STAGES).optional(),
    conviction: z.number().int().min(1).max(5).optional(),
    entryPrice: nullablePriceField.optional(),
    targetPrice: nullablePriceField.optional(),
    passedPrice: nullablePriceField.optional(),
    passedAt: nullableIsoField.optional(),
    ownerInitials: nullableInitialsField.optional(),
    thesisSummary: z.string().max(4000).optional(),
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

export const ideaApp = new Hono<AppEnv>();

// GET /api/idea/items?stage=&dir=&symbol=&includeArchived=
ideaApp.get("/items", async (c) => {
  const stageParam = c.req.query("stage")?.trim().toLowerCase();
  const dirParam = c.req.query("dir")?.trim().toLowerCase();
  const symbolParam = c.req.query("symbol")?.trim().toUpperCase();
  const includeArchivedRaw = c.req.query("includeArchived")?.trim().toLowerCase();
  const includeArchived = includeArchivedRaw === "true" || includeArchivedRaw === "1";

  const clauses: string[] = [];
  const binds: string[] = [];

  if (!includeArchived) {
    clauses.push("i.archived_at IS NULL");
  }
  if (stageParam && stageParam !== "all") {
    if (!IDEA_STAGES.includes(stageParam as IdeaStage)) {
      throw new ApiError("bad_request", `Invalid stage: ${stageParam}.`);
    }
    clauses.push("i.stage = ?");
    binds.push(stageParam);
  }
  if (dirParam && dirParam !== "all") {
    if (!IDEA_DIRECTIONS.includes(dirParam as IdeaDirection)) {
      throw new ApiError("bad_request", `Invalid direction: ${dirParam}.`);
    }
    clauses.push("i.direction = ?");
    binds.push(dirParam);
  }
  if (symbolParam) {
    clauses.push("UPPER(i.symbol) = ?");
    binds.push(symbolParam);
  }

  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  const sql = `${SELECT_ITEMS}${where} ORDER BY i.updated_at DESC, i.idea_id DESC`;
  const stmt = c.env.DB.prepare(sql);
  const { results } = await (binds.length > 0 ? stmt.bind(...binds) : stmt).all<IdeaItemRow>();

  return c.json({ items: results.map(toJson) });
});

// POST /api/idea/items
ideaApp.post("/items", async (c) => {
  const body = await parseBody(c.req.raw, createItemSchema);
  const db = c.env.DB;
  const id = newId("ida");
  const now = new Date().toISOString();
  const ownerInitials =
    body.ownerInitials !== undefined ? body.ownerInitials : (c.var.user.initials ?? null);
  const passedAt = body.stage === "passed" ? (body.passedAt ?? now) : (body.passedAt ?? null);
  const passedPrice =
    body.stage === "passed" ? (body.passedPrice ?? body.entryPrice ?? null) : body.passedPrice;

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO idea_items (
             idea_id, symbol, title, direction, stage, conviction,
             entry_price, target_price, passed_price, passed_at,
             owner_initials, thesis_summary, archived_at,
             created_by, updated_by, created_at, updated_at, version
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 1)`,
        )
        .bind(
          id,
          body.symbol,
          body.title,
          body.direction,
          body.stage,
          body.conviction,
          body.entryPrice,
          body.targetPrice,
          passedPrice,
          passedAt,
          ownerInitials,
          body.thesisSummary,
          c.var.user.userId,
          c.var.user.userId,
          now,
          now,
        ),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "idea",
      action: "create",
      tableName: "idea_items",
      recordId: id,
      after: {
        ideaId: id,
        symbol: body.symbol,
        title: body.title,
        direction: body.direction,
        stage: body.stage,
        conviction: body.conviction,
        entryPrice: body.entryPrice,
        targetPrice: body.targetPrice,
        passedPrice,
        passedAt,
        ownerInitials,
      },
      requestId: c.var.requestId,
    },
  });

  const row = await db.prepare(`${SELECT_ITEMS} WHERE i.idea_id = ?`).bind(id).first<IdeaItemRow>();
  if (!row) throw new ApiError("internal", "Idea was not saved.");
  return c.json({ item: toJson(row) }, 201);
});

// PATCH /api/idea/items/:id
ideaApp.patch("/items/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchItemSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_ITEMS} WHERE i.idea_id = ?`).bind(id).first<IdeaItemRow>();
  if (!before) throw new ApiError("not_found", "No such idea.");

  const now = new Date().toISOString();
  const set: Record<string, string | number | null> = {
    updated_by: c.var.user.userId,
    updated_at: now,
  };
  if (body.symbol !== undefined) set["symbol"] = body.symbol;
  if (body.title !== undefined) set["title"] = body.title;
  if (body.direction !== undefined) set["direction"] = body.direction;
  if (body.stage !== undefined) set["stage"] = body.stage;
  if (body.conviction !== undefined) set["conviction"] = body.conviction;
  if (body.entryPrice !== undefined) set["entry_price"] = body.entryPrice;
  if (body.targetPrice !== undefined) set["target_price"] = body.targetPrice;
  if (body.passedPrice !== undefined) set["passed_price"] = body.passedPrice;
  if (body.passedAt !== undefined) set["passed_at"] = body.passedAt;
  if (body.ownerInitials !== undefined) set["owner_initials"] = body.ownerInitials;
  if (body.thesisSummary !== undefined) set["thesis_summary"] = body.thesisSummary;

  const transitioningToPassed = body.stage === "passed" && before.stage !== "passed";
  if (transitioningToPassed && body.passedAt === undefined) {
    set["passed_at"] = now;
  }
  if (transitioningToPassed && body.passedPrice === undefined && before.passed_price === null) {
    const fallbackRef = body.entryPrice !== undefined ? body.entryPrice : before.entry_price;
    if (fallbackRef !== null) set["passed_price"] = fallbackRef;
  }

  const beforeJson = toJson(before);
  await versionedUpdate(
    db,
    { table: "idea_items", pkColumn: "idea_id", id, expectedVersion: body.version, set },
    {
      userId: c.var.user.userId,
      feature: "idea",
      action: "update",
      tableName: "idea_items",
      recordId: id,
      before: beforeJson,
      after: {
        ...beforeJson,
        ...(body.symbol !== undefined ? { symbol: body.symbol } : {}),
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.direction !== undefined ? { direction: body.direction } : {}),
        ...(body.stage !== undefined ? { stage: body.stage } : {}),
        ...(body.conviction !== undefined ? { conviction: body.conviction } : {}),
        ...(body.entryPrice !== undefined ? { entryPrice: body.entryPrice } : {}),
        ...(body.targetPrice !== undefined ? { targetPrice: body.targetPrice } : {}),
        ...("passed_price" in set ? { passedPrice: set["passed_price"] } : {}),
        ...("passed_at" in set ? { passedAt: set["passed_at"] } : {}),
        ...(body.ownerInitials !== undefined ? { ownerInitials: body.ownerInitials } : {}),
        ...(body.thesisSummary !== undefined ? { thesisSummary: body.thesisSummary } : {}),
        updatedBy: c.var.user.initials ?? c.var.user.userId,
        updatedAt: now,
        version: body.version + 1,
      },
      requestId: c.var.requestId,
    },
  );

  const after = await db.prepare(`${SELECT_ITEMS} WHERE i.idea_id = ?`).bind(id).first<IdeaItemRow>();
  return c.json({ item: after ? toJson(after) : null });
});

// POST /api/idea/items/:id/archive (soft-archive; never hard-deletes)
ideaApp.post("/items/:id/archive", async (c) => {
  const id = c.req.param("id");
  const requestedVersion = await readOptionalVersion(c.req.raw);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_ITEMS} WHERE i.idea_id = ?`).bind(id).first<IdeaItemRow>();
  if (!before) throw new ApiError("not_found", "No such idea.");

  const expectedVersion = requestedVersion ?? before.version;
  const now = new Date().toISOString();
  const beforeJson = toJson(before);
  await versionedUpdate(
    db,
    {
      table: "idea_items",
      pkColumn: "idea_id",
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
      feature: "idea",
      action: "archive",
      tableName: "idea_items",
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

  const after = await db.prepare(`${SELECT_ITEMS} WHERE i.idea_id = ?`).bind(id).first<IdeaItemRow>();
  return c.json({ item: after ? toJson(after) : null });
});

// POST /api/idea/items/:id/restore
ideaApp.post("/items/:id/restore", async (c) => {
  const id = c.req.param("id");
  const requestedVersion = await readOptionalVersion(c.req.raw);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_ITEMS} WHERE i.idea_id = ?`).bind(id).first<IdeaItemRow>();
  if (!before) throw new ApiError("not_found", "No such idea.");

  const expectedVersion = requestedVersion ?? before.version;
  const now = new Date().toISOString();
  const beforeJson = toJson(before);
  await versionedUpdate(
    db,
    {
      table: "idea_items",
      pkColumn: "idea_id",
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
      feature: "idea",
      action: "restore",
      tableName: "idea_items",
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

  const after = await db.prepare(`${SELECT_ITEMS} WHERE i.idea_id = ?`).bind(id).first<IdeaItemRow>();
  return c.json({ item: after ? toJson(after) : null });
});
