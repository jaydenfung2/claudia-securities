import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource, safeJsonParse } from "../../../worker/db/crud";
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
  const parsed = safeJsonParse<unknown[]>(raw, [], Array.isArray);
  return parsed
    .filter((item): item is { symbol?: unknown; weight?: unknown } => typeof item === "object" && item !== null)
    .map((item) => ({ symbol: String(item.symbol ?? "").toUpperCase(), weight: Number(item.weight ?? 0) }))
    .filter((c) => c.symbol.length > 0 && Number.isFinite(c.weight) && c.weight > 0);
}

function parseSectorMap(raw: string): Record<string, string> {
  const parsed = safeJsonParse<unknown>(raw, null);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === "string" && k.trim().length > 0) out[k.trim().toUpperCase()] = v.trim();
  }
  return out;
}

const toJson = (r: BenchmarkRow): AttrBenchmark => ({
  benchId: r.bench_id,
  name: r.name,
  components: parseComponents(r.components_json),
  sectorMap: parseSectorMap(r.sector_map_json),
  createdBy: r.initials ?? r.created_by,
  createdAt: r.created_at,
  version: r.version,
});

const componentsField = z
  .array(
    z.strictObject({
      symbol: z.string().trim().min(1).max(24).transform((s) => s.toUpperCase()),
      weight: z.number().finite().positive().max(100),
    }),
  )
  .min(1)
  .max(50);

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

mountCrudResource(attrApp, {
  basePath: "/benchmarks",
  listKey: "benchmarks",
  itemKey: "benchmark",
  noun: "benchmark",
  feature: "attr",
  table: "attr_benchmarks",
  pkColumn: "bench_id",
  idPrefix: "atr",
  selectSql: SELECT,
  tableAlias: "b",
  orderBy: "b.name COLLATE NOCASE",
  toJson,
  createSchema,
  insertColumns: ["name", "components_json", "sector_map_json"],
  toInsertValues: (body, { id }) => {
    const sectorMap = body.sectorMap ?? {};
    return {
      values: [body.name, JSON.stringify(body.components), JSON.stringify(sectorMap)],
      auditAfter: { benchId: id, name: body.name, components: body.components, sectorMap },
    };
  },
  createConflictMessage: (body) => `A benchmark named "${body.name}" already exists.`,
  patch: {
    schema: patchSchema,
    toSet: (body) => {
      const set: Record<string, string | number | null> = {};
      if (body.name !== undefined) set["name"] = body.name;
      if (body.components !== undefined) set["components_json"] = JSON.stringify(body.components);
      if (body.sectorMap !== undefined) set["sector_map_json"] = JSON.stringify(body.sectorMap);
      return set;
    },
    conflictMessage: "A benchmark with that name already exists.",
  },
});
