import { Hono } from "hono";
import { z } from "zod";
import type { DailyPrice } from "../../shared/api/market";
import { formatDecimal, parseDecimal, sign } from "../../shared/decimal";
import { requireRole } from "../../worker/auth/middleware";
import { writeWithAudit } from "../../worker/db/audit";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { parseBody, parseLimit } from "./http";
import { isIsoDate, ukToday } from "./trades";

/** Manual daily prices (mounted at /api/market/prices). The server keeps these as shared fund data. */
export const pricesApp = new Hono<AppEnv>();

interface PriceRow {
  date: string;
  close: string;
  source: string;
}
const dailyPrice = (r: PriceRow): DailyPrice => ({ date: r.date, close: r.close, source: r.source });

async function requireSecurity(db: D1Database, id: string): Promise<void> {
  const row = await db.prepare("SELECT 1 AS x FROM securities WHERE security_id = ?").bind(id).first();
  if (!row) throw new ApiError("not_found", "No such security.");
}

// GET /api/market/prices/:securityId?limit=  (newest first, default 30, max 365)
pricesApp.get("/:securityId", async (c) => {
  const id = c.req.param("securityId");
  const limit = parseLimit(c.req.query("limit"), 30, 365);
  await requireSecurity(c.env.DB, id);
  const { results } = await c.env.DB
    .prepare("SELECT date, close, source FROM prices_daily WHERE security_id = ? ORDER BY date DESC LIMIT ?")
    .bind(id, limit)
    .all<PriceRow>();
  return c.json(results.map(dailyPrice));
});

/** Positive decimal as a string or JSON number, returned in canonical form (as for trade prices). */
const closeField = z.union([z.string(), z.number()]).transform((v, ctx) => {
  const text = typeof v === "number" ? (Number.isFinite(v) ? String(v) : "") : v.trim();
  try {
    if (text.length > 0 && text.length <= 40) {
      const d = parseDecimal(text);
      if (sign(d) > 0) return formatDecimal(d);
      ctx.addIssue({ code: "custom", message: "must be above zero" });
      return z.NEVER;
    }
  } catch {
    // falls through to the message below
  }
  ctx.addIssue({ code: "custom", message: "must be a plain decimal such as 12.5 (no exponent)" });
  return z.NEVER;
});
const manualPriceSchema = z.strictObject({ close: closeField });

// PUT /api/market/prices/:securityId/:date  (trade)  body { close }
pricesApp.put("/:securityId/:date", requireRole("trade"), async (c) => {
  const id = c.req.param("securityId");
  const date = c.req.param("date");
  if (!isIsoDate(date)) throw new ApiError("bad_request", "date must be a real date as YYYY-MM-DD.");
  if (date > ukToday(new Date())) throw new ApiError("bad_request", "date cannot be after today (UK date).");
  const body = await parseBody(c.req.raw, manualPriceSchema);
  const db = c.env.DB;
  await requireSecurity(db, id);

  const before = await db
    .prepare("SELECT date, close, source FROM prices_daily WHERE security_id = ? AND date = ?")
    .bind(id, date)
    .first<PriceRow>();
  const after: DailyPrice = { date, close: body.close, source: "manual" };
  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO prices_daily (security_id, date, close, source) VALUES (?, ?, ?, 'manual')
           ON CONFLICT (security_id, date) DO UPDATE SET close = excluded.close, source = 'manual'`,
        )
        .bind(id, date, body.close),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "market",
      action: "price",
      tableName: "prices_daily",
      recordId: `${id}:${date}`,
      before: before ? dailyPrice(before) : undefined,
      after,
      requestId: c.var.requestId,
    },
  });
  return c.json(after);
});

