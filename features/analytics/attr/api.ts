import { Hono } from "hono";
import { z } from "zod";
import { isUniqueViolation, newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import type { AttrBenchmark, BenchmarkComponent } from "./types";

interface BenchmarkRow {
  bench_id: string;
  name: string;
  components_json: string;
  sector_map_json: string;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT b.bench_id, b.name, b.components_json, b.sector_map_json,
                       b.created_by, u.initials, b.created_at, b.version
                  FROM attr_benchmarks b
                  LEFT JOIN users u ON u.user_id = b.created_by`;

function parseComponents(raw: string): BenchmarkComponent[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is { symbol?: unknown; weight?: unknown } => typeof item === "object" && item !== null)
      .map((item) => ({ symbol: String(item.symbol ?? "").toUpperCase(), weight: Number(item.weight ?? 0) }))
      .filter((c) => c.symbol.length > 0 && Number.isFinite(c.weight) && c.weight > 0);
  } catch {
    return [];
  }
}

function parseSectorMap(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && k.trim().length > 0) {
        out[k.trim().toUpperCase()] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function toJson(r: BenchmarkRow): AttrBenchmark {
  return {
    benchId: r.bench_id,
    name: r.name,
    components: parseComponents(r.components_json),
    sectorMap: parseSectorMap(r.sector_map_json),
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const componentSchema = z.strictObject({
  symbol: z
    .string()
    .trim()
    .min(1)
    .max(24)
    .transform((s) => s.toUpperCase()),
  weight: z.number().finite().positive().max(100),
});

const componentsField = z.array(componentSchema).min(1).max(50);

const sectorMapField = z
  .record(z.string().trim().min(1).max(24), z.string().trim().min(1).max(60))
  .transform((rec) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec)) out[k.toUpperCase()] = v;
    return out;
  });

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  components: componentsField,
  sectorMap: sectorMapField.optional(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    components: componentsField.optional(),
    sectorMap: sectorMapField.optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const attrApp = new Hono<AppEnv>();

// GET /api/attr/benchmarks
attrApp.get("/benchmarks", async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT} ORDER BY b.name COLLATE NOCASE`).all<BenchmarkRow>();
  return c.json({ benchmarks: results.map(toJson) });
});

// POST /api/attr/benchmarks
attrApp.post("/benchmarks", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("atr");
  const now = new Date().toISOString();
  const sectorMap = body.sectorMap ?? {};

  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO attr_benchmarks (bench_id, name, components_json, sector_map_json, created_by, created_at, version)
             VALUES (?, ?, ?, ?, ?, ?, 1)`,
          )
          .bind(id, body.name, JSON.stringify(body.components), JSON.stringify(sectorMap), c.var.user.userId, now),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "attr",
        action: "create",
        tableName: "attr_benchmarks",
        recordId: id,
        after: { benchId: id, name: body.name, components: body.components, sectorMap },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", `A benchmark named "${body.name}" already exists.`);
    throw e;
  }

  const row = await db.prepare(`${SELECT} WHERE b.bench_id = ?`).bind(id).first<BenchmarkRow>();
  if (!row) throw new ApiError("internal", "Benchmark was not saved.");
  return c.json({ benchmark: toJson(row) }, 201);
});

// PATCH /api/attr/benchmarks/:id
attrApp.patch("/benchmarks/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE b.bench_id = ?`).bind(id).first<BenchmarkRow>();
  if (!before) throw new ApiError("not_found", "No such benchmark.");

  const set: Record<string, string | number | null> = {};
  if (body.name !== undefined) set["name"] = body.name;
  if (body.components !== undefined) set["components_json"] = JSON.stringify(body.components);
  if (body.sectorMap !== undefined) set["sector_map_json"] = JSON.stringify(body.sectorMap);

  try {
    await versionedUpdate(
      db,
      { table: "attr_benchmarks", pkColumn: "bench_id", id, expectedVersion: body.version, set },
      {
        userId: c.var.user.userId,
        feature: "attr",
        action: "update",
        tableName: "attr_benchmarks",
        recordId: id,
        before: toJson(before),
        after: { ...toJson(before), ...body, version: body.version + 1 },
        requestId: c.var.requestId,
      },
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", "A benchmark with that name already exists.");
    throw e;
  }

  const after = await db.prepare(`${SELECT} WHERE b.bench_id = ?`).bind(id).first<BenchmarkRow>();
  return c.json({ benchmark: after ? toJson(after) : null });
});

// DELETE /api/attr/benchmarks/:id
attrApp.delete("/benchmarks/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE b.bench_id = ?`).bind(id).first<BenchmarkRow>();
  if (!before) throw new ApiError("not_found", "No such benchmark.");

  await db.batch([
    db.prepare("DELETE FROM attr_benchmarks WHERE bench_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "attr",
      action: "delete",
      tableName: "attr_benchmarks",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
