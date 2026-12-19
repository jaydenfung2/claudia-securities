import { Hono } from "hono";
import { z } from "zod";
import { requireRole } from "../../worker/auth/middleware";
import { auditStatement, writeWithAudit } from "../../worker/db/audit";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { newId, parseBody } from "./http";

export interface CorporateActionDto {
  actionId: string;
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  type: "split" | "dividend" | "ticker_change";
  effectiveDate: string;
  ratioOrAmount: string;
  createdBy: string;
  createdAt: string;
  version: number;
}

interface ActionRow {
  action_id: string;
  security_id: string;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  type: "split" | "dividend" | "ticker_change";
  effective_date: string;
  ratio_or_amount: string;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

export interface NavEntryDto {
  portfolioId: string;
  date: string;
  nav: string;
  cash: string;
}

interface NavRow {
  portfolio_id: string;
  date: string;
  nav: string;
  cash: string;
}

const ACTION_SELECT = `
  SELECT a.action_id, a.security_id, s.symbol, s.exchange, s.name, s.currency,
         a.type, a.effective_date, a.ratio_or_amount, a.created_by, u.initials,
         a.created_at, a.version
    FROM corporate_actions a
    JOIN securities s ON s.security_id = a.security_id
    LEFT JOIN users u ON u.user_id = a.created_by
`;

function toActionDto(r: ActionRow): CorporateActionDto {
  return {
    actionId: r.action_id,
    securityId: r.security_id,
    symbol: r.symbol,
    exchange: r.exchange,
    name: r.name,
    currency: r.currency,
    type: r.type,
    effectiveDate: r.effective_date,
    ratioOrAmount: r.ratio_or_amount,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

function toNavDto(r: NavRow): NavEntryDto {
  return {
    portfolioId: r.portfolio_id,
    date: r.date,
    nav: r.nav,
    cash: r.cash,
  };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const POSITIVE_DECIMAL = /^(?:0\.\d*[1-9]\d*|[1-9]\d*(?:\.\d+)?)$/;
const NON_NEGATIVE_DECIMAL = /^(?:0(?:\.0+)?|0\.\d*[1-9]\d*|[1-9]\d*(?:\.\d+)?)$/;

const createActionSchema = z.strictObject({
  securityId: z.string().trim().min(1).max(64),
  type: z.enum(["split", "dividend", "ticker_change"]),
  effectiveDate: z.string().trim().regex(ISO_DATE, "Use YYYY-MM-DD date format."),
  ratioOrAmount: z.string().trim().regex(POSITIVE_DECIMAL, "Must be a positive decimal string."),
});

const putNavSchema = z.strictObject({
  portfolioId: z.string().trim().min(1).max(64),
  date: z.string().trim().regex(ISO_DATE, "Use YYYY-MM-DD date format."),
  nav: z.string().trim().regex(POSITIVE_DECIMAL, "NAV must be a positive decimal string."),
  cash: z.string().trim().regex(NON_NEGATIVE_DECIMAL, "Cash must be a non-negative decimal string."),
});

export const corpApp = new Hono<AppEnv>();

corpApp.get("/actions", async (c) => {
  const securityId = c.req.query("securityId")?.trim();
  const db = c.env.DB;
  const stmt = securityId
    ? db.prepare(`${ACTION_SELECT} WHERE a.security_id = ? ORDER BY a.effective_date DESC, a.created_at DESC`).bind(securityId)
    : db.prepare(`${ACTION_SELECT} ORDER BY a.effective_date DESC, a.created_at DESC`);
  const { results } = await stmt.all<ActionRow>();
  return c.json({ actions: results.map(toActionDto) });
});

corpApp.post("/actions", requireRole("trade"), async (c) => {
  const body = await parseBody(c.req.raw, createActionSchema);
  const db = c.env.DB;
  const sec = await db.prepare("SELECT security_id FROM securities WHERE security_id = ?").bind(body.securityId).first<{ security_id: string }>();
  if (!sec) throw new ApiError("not_found", "No such security.");
  const id = newId("ca");
  const now = new Date().toISOString();
  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO corporate_actions (action_id, security_id, type, effective_date, ratio_or_amount, created_by, created_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, body.securityId, body.type, body.effectiveDate, body.ratioOrAmount, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "corp",
      action: "create",
      tableName: "corporate_actions",
      recordId: id,
      after: { actionId: id, ...body },
      requestId: c.var.requestId,
    },
  });
  const row = await db.prepare(`${ACTION_SELECT} WHERE a.action_id = ?`).bind(id).first<ActionRow>();
  if (!row) throw new ApiError("internal", "Corporate action was not saved.");
  return c.json({ action: toActionDto(row) }, 201);
});

corpApp.delete("/actions/:id", requireRole("admin"), async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${ACTION_SELECT} WHERE a.action_id = ?`).bind(id).first<ActionRow>();
  if (!before) throw new ApiError("not_found", "No such corporate action.");
  await db.batch([
    db.prepare("DELETE FROM corporate_actions WHERE action_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "corp",
      action: "delete",
      tableName: "corporate_actions",
      recordId: id,
      before: toActionDto(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});

corpApp.get("/nav", async (c) => {
  const portfolioId = c.req.query("portfolioId")?.trim();
  const db = c.env.DB;
  const stmt = portfolioId
    ? db.prepare("SELECT portfolio_id, date, nav, cash FROM nav_history WHERE portfolio_id = ? ORDER BY date DESC").bind(portfolioId)
    : db.prepare("SELECT portfolio_id, date, nav, cash FROM nav_history ORDER BY date DESC");
  const { results } = await stmt.all<NavRow>();
  return c.json({ nav: results.map(toNavDto) });
});

corpApp.put("/nav", requireRole("trade"), async (c) => {
  const body = await parseBody(c.req.raw, putNavSchema);
  const db = c.env.DB;
  const pf = await db.prepare("SELECT portfolio_id FROM portfolios WHERE portfolio_id = ?").bind(body.portfolioId).first<{ portfolio_id: string }>();
  if (!pf) throw new ApiError("not_found", "No such portfolio.");
  const before = await db
    .prepare("SELECT portfolio_id, date, nav, cash FROM nav_history WHERE portfolio_id = ? AND date = ?")
    .bind(body.portfolioId, body.date)
    .first<NavRow>();
  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO nav_history (portfolio_id, date, nav, cash)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (portfolio_id, date) DO UPDATE SET nav = excluded.nav, cash = excluded.cash`,
        )
        .bind(body.portfolioId, body.date, body.nav, body.cash),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "corp",
      action: before ? "update" : "create",
      tableName: "nav_history",
      recordId: `${body.portfolioId}:${body.date}`,
      ...(before ? { before: toNavDto(before) } : {}),
      after: body,
      requestId: c.var.requestId,
    },
  });
  return c.json({ entry: body });
});
