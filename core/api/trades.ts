import { Hono } from "hono";
import { z } from "zod";
import { formatDecimal, parseDecimal, sign } from "@shared/decimal";
import { requireRole } from "../../worker/auth/middleware";
import { auditStatement, versionedUpdateStatement } from "../../worker/db/audit";
import { ApiError, conflictError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import type { Side, TradeInput, TradeStatus } from "../positions";
import { rebuildPositionStatements } from "../positionsDb";
import { newId, parseBody } from "./http";

// ---------------------------------------------------------------- shared shape

export interface TradeListRow {
  trade_id: string;
  portfolio_id: string;
  security_id: string;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  side: string;
  quantity: string;
  price: string;
  fees: string;
  trade_date: string;
  settle_date: string | null;
  status: string;
  supersedes: string | null;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

/** The Trade JSON shape used by every trade route. Append a WHERE clause. */
export const TRADE_SELECT = `SELECT t.trade_id, t.portfolio_id, t.security_id, s.symbol, s.exchange, s.name, s.currency, t.side, t.quantity,
              t.price, t.fees, t.trade_date, t.settle_date, t.status, t.supersedes, t.note,
              t.created_by, u.initials, t.created_at, t.version
         FROM trades t
         JOIN securities s ON s.security_id = t.security_id
         LEFT JOIN users u ON u.user_id = t.created_by`;

export const tradeJson = (r: TradeListRow) => ({
  tradeId: r.trade_id,
  securityId: r.security_id,
  symbol: r.symbol,
  exchange: r.exchange,
  name: r.name,
  currency: r.currency,
  side: r.side,
  quantity: r.quantity,
  price: r.price,
  fees: r.fees,
  tradeDate: r.trade_date,
  settleDate: r.settle_date,
  status: r.status,
  supersedes: r.supersedes,
  note: r.note,
  createdBy: r.initials ?? r.created_by,
  createdAt: r.created_at,
  version: r.version,
});

export interface PositionJoinRow {
  security_id: string;
  symbol: string;
  exchange: string;
  name: string;
  asset_class: string;
  currency: string;
  quantity: string | null;
  avg_cost: string | null;
  realised_pnl: string | null;
  updated_at: string | null;
}

/**
 * The positions row for one security, in the same JSON shape as GET /:id/positions rows.
 * When the rebuild left no row (the portfolio has no booked trades in it any more, e.g. its
 * only trade was cancelled) a flat position is returned: quantity "0", avgCost "0", realisedPnl "0".
 */
async function positionJson(db: D1Database, portfolioId: string, securityId: string) {
  const r = await db
    .prepare(
      `SELECT s.security_id, s.symbol, s.exchange, s.name, s.asset_class, s.currency,
              p.quantity, p.avg_cost, p.realised_pnl, p.updated_at
         FROM securities s
         LEFT JOIN positions p ON p.security_id = s.security_id AND p.portfolio_id = ?
        WHERE s.security_id = ?`,
    )
    .bind(portfolioId, securityId)
    .first<PositionJoinRow>();
  if (!r) throw new ApiError("not_found", "No such security.");
  return positionRowJson(r);
}

/** Position JSON from a securities+positions join. Missing position columns mean a flat position. */
export function positionRowJson(r: PositionJoinRow) {
  return {
    securityId: r.security_id,
    symbol: r.symbol,
    exchange: r.exchange,
    name: r.name,
    assetClass: r.asset_class,
    currency: r.currency,
    quantity: r.quantity ?? "0",
    avgCost: r.avg_cost ?? "0",
    realisedPnl: r.realised_pnl ?? "0",
    updatedAt: r.updated_at ?? new Date().toISOString(),
  };
}

// ----------------------------------------------------------------------- dates

/** True for a real calendar date written YYYY-MM-DD. */
export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Today's date in the UK (Europe/London), YYYY-MM-DD. */
export function ukToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * Adds business days, skipping Saturday and Sunday only. Public and bank holidays are NOT
 * considered yet (no holiday calendar exists), so a settle date can fall on a holiday.
 */
export function addBusinessDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) left -= 1;
  }
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------- schema

const dateField = z.string().trim().refine(isIsoDate, "Use a real date as YYYY-MM-DD");

/** Decimal as string or JSON number. Returns the canonical text (no trailing zeros). */
function decimalField(min: "positive" | "nonnegative") {
  return z
    .union([z.string(), z.number()])
    .transform((v, ctx) => {
      const text = typeof v === "number" ? (Number.isFinite(v) ? String(v) : "") : v.trim();
      let canonical: string | null = null;
      if (text.length > 0 && text.length <= 40) {
        try {
          const d = parseDecimal(text);
          const s = sign(d);
          if (s > 0 || (s === 0 && min === "nonnegative")) canonical = formatDecimal(d);
          else {
            ctx.addIssue({ code: "custom", message: min === "positive" ? "must be above zero" : "must not be negative" });
            return z.NEVER;
          }
        } catch {
          // falls through to the message below
        }
      }
      if (canonical === null) {
        ctx.addIssue({ code: "custom", message: "must be a plain decimal such as 12.5 (no exponent)" });
        return z.NEVER;
      }
      return canonical;
    });
}

const tradeFields = {
  securityId: z.string().trim().min(1),
  side: z.enum(["buy", "sell", "short", "cover"]),
  quantity: decimalField("positive"),
  price: decimalField("nonnegative"),
  fees: decimalField("nonnegative").default("0"),
  tradeDate: dateField,
  settleDate: dateField.nullish(),
  note: z.string().trim().max(500).nullish(),
};
const bookSchema = z.strictObject(tradeFields);
const amendSchema = z.strictObject({ ...tradeFields, version: z.number().int().min(1) });
const versionSchema = z.strictObject({ version: z.number().int().min(1) });

type TradeFields = z.output<typeof bookSchema>;

// ---------------------------------------------------------------------- helpers

interface StoredTrade {
  trade_id: string;
  portfolio_id: string;
  security_id: string;
  side: Side;
  quantity: string;
  price: string;
  fees: string;
  trade_date: string;
  settle_date: string | null;
  status: TradeStatus;
  supersedes: string | null;
  note: string | null;
  created_by: string;
  created_at: string;
  version: number;
}

const auditShape = (t: StoredTrade) => ({
  tradeId: t.trade_id,
  portfolioId: t.portfolio_id,
  securityId: t.security_id,
  side: t.side,
  quantity: t.quantity,
  price: t.price,
  fees: t.fees,
  tradeDate: t.trade_date,
  settleDate: t.settle_date,
  status: t.status,
  supersedes: t.supersedes,
  note: t.note,
  createdBy: t.created_by,
  createdAt: t.created_at,
  version: t.version,
});

async function requirePortfolioExists(db: D1Database, id: string): Promise<void> {
  const row = await db.prepare("SELECT 1 AS x FROM portfolios WHERE portfolio_id = ?").bind(id).first();
  if (!row) throw new ApiError("not_found", "No such portfolio.");
}

async function loadTrade(db: D1Database, portfolioId: string, tradeId: string): Promise<StoredTrade> {
  const row = await db
    .prepare("SELECT * FROM trades WHERE trade_id = ? AND portfolio_id = ?")
    .bind(tradeId, portfolioId)
    .first<StoredTrade>();
  if (!row) throw new ApiError("not_found", "No such trade in this portfolio.");
  return row;
}

/** Checks the security exists and is active (unknown is 404, inactive is 400). */
async function requireActiveSecurity(db: D1Database, securityId: string): Promise<void> {
  const row = await db.prepare("SELECT active FROM securities WHERE security_id = ?").bind(securityId).first<{ active: number }>();
  if (!row) throw new ApiError("not_found", "No such security.");
  if (row.active !== 1) throw new ApiError("bad_request", "That security is inactive and cannot be traded.");
}

/** Applies the date rules and builds the row for a new (booked) trade. */
function buildTrade(f: TradeFields, portfolioId: string, userId: string, supersedes: string | null): StoredTrade {
  if (f.tradeDate > ukToday()) throw new ApiError("bad_request", "tradeDate: cannot be after today (UK date).");
  const settleDate = f.settleDate || addBusinessDays(f.tradeDate, 2);
  if (settleDate < f.tradeDate) throw new ApiError("bad_request", "settleDate: cannot be before the trade date.");
  return {
    trade_id: newId("tr"),
    portfolio_id: portfolioId,
    security_id: f.securityId,
    side: f.side,
    quantity: f.quantity,
    price: f.price,
    fees: f.fees,
    trade_date: f.tradeDate,
    settle_date: settleDate,
    status: "booked",
    supersedes,
    note: f.note || null,
    created_by: userId,
    created_at: new Date().toISOString(),
    version: 1,
  };
}

const toInput = (t: StoredTrade): TradeInput => ({
  tradeId: t.trade_id,
  securityId: t.security_id,
  side: t.side,
  quantity: t.quantity,
  price: t.price,
  fees: t.fees,
  tradeDate: t.trade_date,
  status: t.status,
  supersedes: t.supersedes,
  createdAt: t.created_at,
});

const insertTradeStatement = (db: D1Database, t: StoredTrade) =>
  db
    .prepare(
      `INSERT INTO trades (trade_id, portfolio_id, security_id, side, quantity, price, fees, trade_date, settle_date,
                           status, supersedes, note, created_by, created_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(t.trade_id, t.portfolio_id, t.security_id, t.side, t.quantity, t.price, t.fees, t.trade_date, t.settle_date,
      t.status, t.supersedes, t.note, t.created_by, t.created_at, t.version);

/**
 * Statements that make the whole batch fail (and so roll back) when `condition` is true.
 * `abs(-9223372036854775808)` raises "integer overflow" in SQLite, which D1 reports as a batch error.
 */
const FAIL = "abs(-9223372036854775808)";
const GUARD_MARK = /integer overflow/i;

/**
 * Fails the batch if the portfolio's trades changed since they were read: any insert changes the
 * count and any versioned update changes the version sum. This stops two simultaneous writers
 * (or an unrelated booking landing in between) from both applying against a stale positions rebuild.
 */
const snapshotGuard = (db: D1Database, portfolioId: string, fingerprint: string) =>
  db
    .prepare(
      `SELECT ${FAIL} WHERE (SELECT count(*) || ':' || coalesce(sum(version), 0) FROM trades WHERE portfolio_id = ?) <> ?`,
    )
    .bind(portfolioId, fingerprint);

/** Fails the batch when the versioned UPDATE just before it changed no row. */
const updateGuard = (db: D1Database) => db.prepare(`SELECT ${FAIL} WHERE changes() = 0`);

async function fingerprint(db: D1Database, portfolioId: string): Promise<string> {
  const r = await db
    .prepare("SELECT count(*) || ':' || coalesce(sum(version), 0) AS f FROM trades WHERE portfolio_id = ?")
    .bind(portfolioId)
    .first<{ f: string }>();
  return r?.f ?? "0:0";
}

/**
 * Runs `attempt` (read, then one guarded batch). If the batch was rejected by a guard because
 * someone else wrote in between, the attempt is repeated from the reads: that either succeeds on
 * fresh data or finds the trade's version/status changed and answers 409.
 */
async function withGuardRetry<T>(attempt: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 3; i++) {
    try {
      return await attempt();
    } catch (e) {
      const msg = e instanceof Error ? `${e.message} ${String((e as { cause?: unknown }).cause ?? "")}` : "";
      if (!GUARD_MARK.test(msg)) throw e;
    }
  }
  throw conflictError();
}

// ---------------------------------------------------------------------- routes

export const tradesWriteApp = new Hono<AppEnv>();

// POST /api/portfolio/:id/trades  (trade)
tradesWriteApp.post("/:id/trades", requireRole("trade"), async (c) => {
  const pid = c.req.param("id");
  const db = c.env.DB;
  const body = await parseBody(c.req.raw, bookSchema);
  const userId = c.var.user.userId;
  await requirePortfolioExists(db, pid);
  await requireActiveSecurity(db, body.securityId);

  const trade = await withGuardRetry(async () => {
    const t = buildTrade(body, pid, userId, null);
    const fp = await fingerprint(db, pid);
    const rebuild = await rebuildPositionStatements(db, pid, [toInput(t)]);
    await db.batch([
      snapshotGuard(db, pid, fp),
      insertTradeStatement(db, t),
      ...rebuild,
      auditStatement(db, {
        userId, feature: "trade", action: "create", tableName: "trades", recordId: t.trade_id,
        after: auditShape(t), requestId: c.var.requestId,
      }),
    ]);
    return t;
  });
  return c.json(await respond(db, pid, trade), 201);
});

// POST /api/portfolio/:id/trades/:tradeId/amend  (trade, versioned)
// Only a booked trade can be amended. A cancelled or amended trade answers 409 (it is no longer
// the live trade; refresh to see its current state).
tradesWriteApp.post("/:id/trades/:tradeId/amend", requireRole("trade"), async (c) => {
  const pid = c.req.param("id");
  const oldId = c.req.param("tradeId");
  const db = c.env.DB;
  const body = await parseBody(c.req.raw, amendSchema);
  const userId = c.var.user.userId;
  await requirePortfolioExists(db, pid);
  await requireActiveSecurity(db, body.securityId);

  const trade = await withGuardRetry(async () => {
    const old = await loadTrade(db, pid, oldId);
    assertBooked(old, body.version);
    const t = buildTrade(body, pid, userId, old.trade_id);
    const fp = await fingerprint(db, pid);
    const rebuild = await rebuildPositionStatements(db, pid, [toInput(t)], new Map([[old.trade_id, "amended"]]));
    const oldAfter: StoredTrade = { ...old, status: "amended", version: old.version + 1 };
    await db.batch([
      snapshotGuard(db, pid, fp),
      versionedUpdateStatement(db, {
        table: "trades", pkColumn: "trade_id", id: old.trade_id, expectedVersion: body.version, set: { status: "amended" },
      }),
      updateGuard(db),
      insertTradeStatement(db, t),
      ...rebuild,
      auditStatement(db, {
        userId, feature: "trade", action: "update", tableName: "trades", recordId: old.trade_id,
        before: auditShape(old), after: auditShape(oldAfter), requestId: c.var.requestId,
      }),
      auditStatement(db, {
        userId, feature: "trade", action: "create", tableName: "trades", recordId: t.trade_id,
        after: auditShape(t), requestId: c.var.requestId,
      }),
    ]);
    return t;
  });
  return c.json(await respond(db, pid, trade), 201);
});

// POST /api/portfolio/:id/trades/:tradeId/cancel  (trade, versioned). Same 409 rule as amend.
tradesWriteApp.post("/:id/trades/:tradeId/cancel", requireRole("trade"), async (c) => {
  const pid = c.req.param("id");
  const tradeId = c.req.param("tradeId");
  const db = c.env.DB;
  const body = await parseBody(c.req.raw, versionSchema);
  const userId = c.var.user.userId;
  await requirePortfolioExists(db, pid);

  const old = await withGuardRetry(async () => {
    const cur = await loadTrade(db, pid, tradeId);
    assertBooked(cur, body.version);
    const fp = await fingerprint(db, pid);
    const rebuild = await rebuildPositionStatements(db, pid, [], new Map([[cur.trade_id, "cancelled"]]));
    const after: StoredTrade = { ...cur, status: "cancelled", version: cur.version + 1 };
    await db.batch([
      snapshotGuard(db, pid, fp),
      versionedUpdateStatement(db, {
        table: "trades", pkColumn: "trade_id", id: cur.trade_id, expectedVersion: body.version, set: { status: "cancelled" },
      }),
      updateGuard(db),
      ...rebuild,
      auditStatement(db, {
        userId, feature: "trade", action: "cancel", tableName: "trades", recordId: cur.trade_id,
        before: auditShape(cur), after: auditShape(after), requestId: c.var.requestId,
      }),
    ]);
    return cur;
  });
  return c.json(await respond(db, pid, old), 200);
});

/** 409 when the trade is not booked or the caller's version is stale. */
function assertBooked(t: StoredTrade, version: number): void {
  if (t.status !== "booked") throw new ApiError("conflict", `This trade is already ${t.status}, so it cannot be changed.`);
  if (t.version !== version) throw conflictError();
}

async function respond(db: D1Database, pid: string, t: StoredTrade) {
  const row = await db.prepare(`${TRADE_SELECT} WHERE t.trade_id = ?`).bind(t.trade_id).first<TradeListRow>();
  if (!row) throw new ApiError("internal", "Trade was not saved.");
  return { trade: tradeJson(row), position: await positionJson(db, pid, t.security_id) };
}
