import { Hono } from "hono";
import { z } from "zod";
import { add, formatDecimal, mul, parseDecimal, sign, sub } from "@shared/decimal";
import { requireRole } from "../../worker/auth/middleware";
import { auditStatement, versionedUpdateStatement } from "../../worker/db/audit";
import { ApiError, conflictError } from "../../worker/errors";
import { ROLE_ORDER, type AppEnv } from "../../worker/types";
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
  fx_rate: string | null;
  fx_policy: "topup" | "overdraft" | "funding" | null;
  settlement_currency: string | null;
  sizing_mode: string | null;
  exec_price_source: string | null;
  linked_trade_id: string | null;
  created_by: string;
  proposed_by_username: string | null;
  initials: string | null;
  created_at: string;
  approved_by: string | null;
  approved_by_username: string | null;
  approved_at: string | null;
  rejected_by: string | null;
  rejected_by_username: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  version: number;
}

/** The Trade JSON shape used by every trade route. Append a WHERE clause. */
export const TRADE_SELECT = `SELECT t.trade_id, t.portfolio_id, t.security_id, s.symbol, s.exchange, s.name, s.currency, t.side, t.quantity,
              t.price, t.fees, t.trade_date, t.settle_date, t.status, t.supersedes, t.note,
              t.fx_rate, t.fx_policy, t.settlement_currency, t.sizing_mode, t.exec_price_source, t.linked_trade_id,
              t.created_by, u.username AS proposed_by_username, u.initials, t.created_at,
              t.approved_by, ua.username AS approved_by_username, t.approved_at,
              t.rejected_by, ur.username AS rejected_by_username, t.rejected_at, t.rejection_reason,
              t.version
         FROM trades t
         JOIN securities s ON s.security_id = t.security_id
         LEFT JOIN users u ON u.user_id = t.created_by
         LEFT JOIN users ua ON ua.user_id = t.approved_by
         LEFT JOIN users ur ON ur.user_id = t.rejected_by`;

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
  fxRate: r.fx_rate,
  fxPolicy: r.fx_policy,
  settlementCurrency: r.settlement_currency,
  sizingMode: r.sizing_mode,
  execPriceSource: r.exec_price_source,
  linkedTradeId: r.linked_trade_id,
  createdBy: r.proposed_by_username ?? r.initials ?? r.created_by,
  proposedBy: r.proposed_by_username ?? r.created_by,
  approvedBy: r.approved_by ? (r.approved_by_username ?? r.approved_by) : null,
  approvedAt: r.approved_at,
  rejectedBy: r.rejected_by ? (r.rejected_by_username ?? r.rejected_by) : null,
  rejectedAt: r.rejected_at,
  rejectionReason: r.rejection_reason,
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

const UK_TODAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Today's date in the UK (Europe/London), YYYY-MM-DD. */
export function ukToday(now: Date = new Date()): string {
  return UK_TODAY_FMT.format(now);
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
export function decimalField(min: "positive" | "nonnegative") {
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

const currencyField = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/, "Currency is a 3-letter ISO code"));

const tradeFields = {
  securityId: z.string().trim().min(1),
  side: z.enum(["buy", "sell", "short", "cover"]),
  quantity: decimalField("positive"),
  price: decimalField("nonnegative"),
  fees: decimalField("nonnegative").default("0"),
  tradeDate: dateField,
  settleDate: dateField.nullish(),
  note: z.string().trim().max(500).nullish(),
  fxRate: decimalField("positive").nullish(),
  fxPolicy: z.enum(["topup", "overdraft"]).optional(),
  settlementCurrency: currencyField.nullish(),
  sizingMode: z.enum(["shares", "gbp_notional", "pct_nav", "pct_capital"]).nullish(),
  execPriceSource: z.string().trim().max(40).nullish(),
};
const bookSchema = z.strictObject(tradeFields);
const amendSchema = z.strictObject({ ...tradeFields, version: z.number().int().min(1) });
const versionSchema = z.strictObject({ version: z.number().int().min(1) });
const rejectSchema = z.strictObject({
  version: z.number().int().min(1),
  reason: z.string().trim().max(500).optional(),
});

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
  fx_rate: string | null;
  fx_policy: "topup" | "overdraft" | "funding" | null;
  settlement_currency: string | null;
  sizing_mode: string | null;
  exec_price_source: string | null;
  linked_trade_id: string | null;
  created_by: string;
  created_at: string;
  approved_by: string | null;
  approved_at: string | null;
  rejected_by: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  version: number;
}

interface SecurityMeta {
  security_id: string;
  symbol: string;
  exchange: string;
  currency: string;
  active: number;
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
  fxRate: t.fx_rate,
  fxPolicy: t.fx_policy,
  settlementCurrency: t.settlement_currency,
  sizingMode: t.sizing_mode,
  execPriceSource: t.exec_price_source,
  linkedTradeId: t.linked_trade_id,
  createdBy: t.created_by,
  createdAt: t.created_at,
  approvedBy: t.approved_by,
  approvedAt: t.approved_at,
  rejectedBy: t.rejected_by,
  rejectedAt: t.rejected_at,
  rejectionReason: t.rejection_reason,
  version: t.version,
});

async function requirePortfolioBaseCurrency(db: D1Database, id: string): Promise<string> {
  const row = await db.prepare("SELECT base_currency FROM portfolios WHERE portfolio_id = ?").bind(id).first<{ base_currency: string }>();
  if (!row) throw new ApiError("not_found", "No such portfolio.");
  return row.base_currency.toUpperCase();
}

async function loadTrade(db: D1Database, portfolioId: string, tradeId: string): Promise<StoredTrade> {
  const row = await db
    .prepare("SELECT * FROM trades WHERE trade_id = ? AND portfolio_id = ?")
    .bind(tradeId, portfolioId)
    .first<StoredTrade>();
  if (!row) throw new ApiError("not_found", "No such trade in this portfolio.");
  return row;
}

async function loadLinkedBookedTrades(db: D1Database, portfolioId: string, parentTradeId: string): Promise<StoredTrade[]> {
  const { results } = await db
    .prepare("SELECT * FROM trades WHERE portfolio_id = ? AND linked_trade_id = ? AND status = 'booked'")
    .bind(portfolioId, parentTradeId)
    .all<StoredTrade>();
  return results;
}

/** Checks the security exists and is active (unknown is 404, inactive is 400). */
async function requireActiveSecurity(db: D1Database, securityId: string): Promise<SecurityMeta> {
  const row = await db
    .prepare("SELECT security_id, symbol, exchange, currency, active FROM securities WHERE security_id = ?")
    .bind(securityId)
    .first<SecurityMeta>();
  if (!row) throw new ApiError("not_found", "No such security.");
  if (row.active !== 1) throw new ApiError("bad_request", "That security is inactive and cannot be traded.");
  return row;
}

/** True when a trade requires an automatic linked foreign CASH:<CCY> leg on booking. */
function needsForeignCashLeg(sec: SecurityMeta, settlementCurrency: string | null, baseCurrency: string): boolean {
  const secCcy = sec.currency.toUpperCase();
  const settleCcy = (settlementCurrency ?? baseCurrency).toUpperCase();
  return sec.exchange !== "CASH" && settleCcy !== baseCurrency && settleCcy === secCcy && secCcy !== "GBX";
}

/** Applies the date rules and builds the row for a new proposed or booked trade. */
function buildTrade(
  f: TradeFields,
  portfolioId: string,
  userId: string,
  supersedes: string | null,
  sec: SecurityMeta,
  baseCurrency: string,
  status: "proposed" | "booked" = "booked",
): StoredTrade {
  if (f.tradeDate > ukToday()) throw new ApiError("bad_request", "tradeDate: cannot be after today (UK date).");
  const settleDate = f.settleDate || addBusinessDays(f.tradeDate, 2);
  if (settleDate < f.tradeDate) throw new ApiError("bad_request", "settleDate: cannot be before the trade date.");
  const secCcy = sec.currency.toUpperCase();
  const defaultFx = secCcy === baseCurrency ? "1" : secCcy === "GBX" && baseCurrency === "GBP" ? "0.01" : null;
  const fxRate = f.fxRate ?? defaultFx;
  const settlementCurrency = f.settlementCurrency ?? baseCurrency;
  if (needsForeignCashLeg(sec, settlementCurrency, baseCurrency) && !fxRate) {
    throw new ApiError("bad_request", `fxRate is required when settling a ${secCcy} trade from ${secCcy} cash.`);
  }
  if (f.fxPolicy === "topup" && (!needsForeignCashLeg(sec, settlementCurrency, baseCurrency) || !["buy", "cover"].includes(f.side))) {
    throw new ApiError("bad_request", "Auto top-up requires a foreign cash purchase or cover.");
  }
  const now = new Date().toISOString();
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
    status,
    supersedes,
    note: f.note || null,
    fx_rate: fxRate,
    fx_policy: f.fxPolicy ?? null,
    settlement_currency: settlementCurrency,
    sizing_mode: f.sizingMode ?? null,
    exec_price_source: f.execPriceSource || null,
    linked_trade_id: null,
    created_by: userId,
    created_at: now,
    approved_by: status === "booked" ? userId : null,
    approved_at: status === "booked" ? now : null,
    rejected_by: null,
    rejected_at: null,
    rejection_reason: null,
    version: 1,
  };
}

/** Prepares an atomic linked CASH:<CCY> leg when an equity trade settles in foreign currency. */
async function buildForeignCashLeg(
  db: D1Database,
  parent: StoredTrade,
  sec: SecurityMeta,
  baseCurrency: string,
  createdBy: string,
  approvedBy: string,
  approvedAt: string,
): Promise<{ leg: StoredTrade; symbol: string; createSecStmt: D1PreparedStatement | null; secAudit: { id: string; after: Record<string, unknown> } | null } | null> {
  const secCcy = sec.currency.toUpperCase();
  if (!needsForeignCashLeg(sec, parent.settlement_currency, baseCurrency)) {
    return null;
  }
  if (!parent.fx_rate) {
    throw new ApiError("bad_request", `fxRate is required when settling a ${secCcy} trade from ${secCcy} cash.`);
  }
  const gross = mul(parseDecimal(parent.quantity), parseDecimal(parent.price));
  const fees = parseDecimal(parent.fees);
  const isOutflow = parent.side === "buy" || parent.side === "cover";
  const cashQtyDec = isOutflow ? add(gross, fees) : sub(gross, fees);
  if (sign(cashQtyDec) <= 0) return null;

  const existingSec = await db
    .prepare("SELECT security_id FROM securities WHERE symbol = ? AND exchange = 'CASH'")
    .bind(secCcy)
    .first<{ security_id: string }>();

  let cashSecId = existingSec?.security_id ?? null;
  let createSecStmt: D1PreparedStatement | null = null;
  let secAudit: { id: string; after: Record<string, unknown> } | null = null;
  if (!cashSecId) {
    cashSecId = `sec_cash_${secCcy.toLowerCase()}`;
    const name = `${secCcy} Cash`;
    createSecStmt = db
      .prepare(
        `INSERT OR IGNORE INTO securities (security_id, symbol, exchange, name, asset_class, currency, isin)
         VALUES (?, ?, 'CASH', ?, 'cash', ?, NULL)`,
      )
      .bind(cashSecId, secCcy, name, baseCurrency);
    secAudit = {
      id: cashSecId,
      after: {
        securityId: cashSecId,
        symbol: secCcy,
        exchange: "CASH",
        name,
        assetClass: "cash",
        currency: baseCurrency,
        isin: null,
        active: true,
        version: 1,
      },
    };
  }

  const leg: StoredTrade = {
    trade_id: newId("tr"),
    portfolio_id: parent.portfolio_id,
    security_id: cashSecId,
    side: isOutflow ? "sell" : "buy",
    quantity: formatDecimal(cashQtyDec),
    price: parent.fx_rate,
    fees: "0",
    trade_date: parent.trade_date,
    settle_date: parent.settle_date,
    status: "booked",
    supersedes: null,
    note: `${secCcy} cash ${isOutflow ? "debit" : "credit"} — ${sec.symbol} ${parent.side}`,
    fx_rate: "1",
    fx_policy: null,
    settlement_currency: baseCurrency,
    sizing_mode: null,
    exec_price_source: parent.exec_price_source,
    linked_trade_id: parent.trade_id,
    created_by: createdBy,
    created_at: parent.created_at,
    approved_by: approvedBy,
    approved_at: approvedAt,
    rejected_by: null,
    rejected_at: null,
    rejection_reason: null,
    version: 1,
  };
  return { leg, symbol: sec.symbol, createSecStmt, secAudit };
}

/** Check net changes against the same snapshot as the position rebuild.
 * A pre-existing deficit may improve or stay flat without a fresh override. */
async function planCash(
  db: D1Database, pid: string, removed: StoredTrade[], parent?: StoredTrade,
  cash?: Awaited<ReturnType<typeof buildForeignCashLeg>>,
): Promise<StoredTrade[]> {
  const legs = cash ? [cash.leg] : [];
  const changes = new Map<string, ReturnType<typeof parseDecimal>>();
  function apply(t: StoredTrade, reverse: boolean) {
    const current = changes.get(t.security_id) ?? parseDecimal("0");
    const credit = t.side === "buy" || t.side === "cover";
    changes.set(t.security_id, (credit !== reverse ? add : sub)(current, parseDecimal(t.quantity)));
  }
  for (const t of removed) apply(t, true);
  if (parent) apply(parent, false);
  for (const t of legs) apply(t, false);
  const { results } = await db.prepare(
    `SELECT s.security_id, s.symbol, p.quantity FROM securities s
       LEFT JOIN positions p ON p.security_id = s.security_id AND p.portfolio_id = ?
       WHERE s.exchange = 'CASH'`,
  ).bind(pid).all<{ security_id: string; symbol: string; quantity: string | null }>();
  // A currency first used by this trade is only inserted in the upcoming atomic batch.
  if (cash?.secAudit) results.push({ security_id: cash.leg.security_id, symbol: parent!.settlement_currency!, quantity: null });
  for (const row of results) {
    const delta = changes.get(row.security_id);
    if (!delta || sign(delta) >= 0) continue;
    const balance = parseDecimal(row.quantity ?? "0");
    const remaining = add(balance, delta);
    if (sign(remaining) >= 0) continue;
    if (parent?.fx_policy === "topup" && cash?.leg.security_id === row.security_id) {
      // Fund only this purchase, never silently repay a historical overdraft.
      const required = parseDecimal(cash.leg.quantity);
      const gap = sub(parseDecimal("0"), remaining);
      const amount = sign(sub(gap, required)) > 0 ? required : gap;
      if (sign(add(remaining, amount)) >= 0 || sign(sub(add(remaining, amount), balance)) >= 0) {
        legs.unshift({ ...cash.leg, trade_id: newId("tr"), side: "buy", quantity: formatDecimal(amount),
          fx_policy: "funding", note: `${row.symbol} cash top-up — ${cash.symbol}` });
        continue;
      }
    }
    if (parent?.fx_policy === "overdraft" && (cash?.leg.security_id === row.security_id || parent.security_id === row.security_id)) continue;
    throw new ApiError("bad_request", `Insufficient ${row.symbol} cash. This would leave ${formatDecimal(remaining)} ${row.symbol}. Fund the balance first or change settlement.`);
  }
  return legs;
}

/** Optional INSERT OR IGNORE fill logs into prices_daily and fx_daily (no audit rows). */
function fillLogStatements(db: D1Database, t: StoredTrade, sec: SecurityMeta, baseCurrency: string): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  if (sec.exchange !== "CASH" && sign(parseDecimal(t.price)) > 0) {
    stmts.push(
      db
        .prepare("INSERT OR IGNORE INTO prices_daily (security_id, date, close, source) VALUES (?, ?, ?, ?)")
        .bind(t.security_id, t.trade_date, t.price, t.exec_price_source || "trade"),
    );
  }
  const secCcy = sec.currency.toUpperCase();
  if (t.fx_rate && secCcy !== baseCurrency && secCcy !== "GBX" && sign(parseDecimal(t.fx_rate)) > 0) {
    stmts.push(
      db
        .prepare("INSERT OR IGNORE INTO fx_daily (pair, date, rate) VALUES (?, ?, ?)")
        .bind(`${secCcy}${baseCurrency}`, t.trade_date, t.fx_rate),
    );
  }
  return stmts;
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
                           status, supersedes, note, fx_rate, fx_policy, settlement_currency, sizing_mode, exec_price_source,
                           linked_trade_id, created_by, created_at, approved_by, approved_at,
                           rejected_by, rejected_at, rejection_reason, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      t.trade_id, t.portfolio_id, t.security_id, t.side, t.quantity, t.price, t.fees, t.trade_date, t.settle_date,
      t.status, t.supersedes, t.note, t.fx_rate, t.fx_policy, t.settlement_currency, t.sizing_mode, t.exec_price_source,
      t.linked_trade_id, t.created_by, t.created_at, t.approved_by, t.approved_at,
      t.rejected_by, t.rejected_at, t.rejection_reason, t.version,
    );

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

// POST /api/portfolio/:id/trades  (trade -> proposed; pm/admin -> booked directly)
tradesWriteApp.post("/:id/trades", requireRole("trade"), async (c) => {
  const pid = c.req.param("id");
  const db = c.env.DB;
  const body = await parseBody(c.req.raw, bookSchema);
  const userId = c.var.user.userId;
  const canSignOff = ROLE_ORDER[c.var.user.role] >= ROLE_ORDER.pm;
  const baseCurrency = await requirePortfolioBaseCurrency(db, pid);
  const sec = await requireActiveSecurity(db, body.securityId);

  if (!canSignOff && body.fxPolicy === "overdraft") throw new ApiError("forbidden", "Only PMs and admins can authorise a negative FX balance.");
  if (!canSignOff) {
    const t = buildTrade(body, pid, userId, null, sec, baseCurrency, "proposed");
    await db.batch([
      insertTradeStatement(db, t),
      auditStatement(db, {
        userId, feature: "trade", action: "propose", tableName: "trades", recordId: t.trade_id,
        after: auditShape(t), requestId: c.var.requestId,
      }),
    ]);
    return c.json(await respond(db, pid, t), 201);
  }

  const trade = await withGuardRetry(async () => {
    const t = buildTrade(body, pid, userId, null, sec, baseCurrency, "booked");
    const fp = await fingerprint(db, pid);
    const cashLeg = await buildForeignCashLeg(db, t, sec, baseCurrency, userId, userId, t.approved_at!);
    const legs = await planCash(db, pid, [], t, cashLeg);
    const extraInputs = [toInput(t), ...legs.map(toInput)];
    const rebuild = await rebuildPositionStatements(db, pid, extraInputs);
    const batch: D1PreparedStatement[] = [snapshotGuard(db, pid, fp)];
    if (cashLeg?.createSecStmt && cashLeg.secAudit) {
      batch.push(
        cashLeg.createSecStmt,
        auditStatement(db, {
          userId, feature: "securities", action: "create", tableName: "securities", recordId: cashLeg.secAudit.id,
          after: cashLeg.secAudit.after, requestId: c.var.requestId,
        }),
      );
    }
    batch.push(insertTradeStatement(db, t));
    for (const leg of legs) batch.push(insertTradeStatement(db, leg));
    batch.push(
      ...rebuild,
      ...fillLogStatements(db, t, sec, baseCurrency),
      auditStatement(db, {
        userId, feature: "trade", action: "create", tableName: "trades", recordId: t.trade_id,
        after: auditShape(t), requestId: c.var.requestId,
      }),
    );
    for (const leg of legs) {
      batch.push(
        auditStatement(db, {
          userId, feature: "trade", action: "create", tableName: "trades", recordId: leg.trade_id,
          after: auditShape(leg), requestId: c.var.requestId,
        }),
      );
    }
    await db.batch(batch);
    return t;
  });
  return c.json(await respond(db, pid, trade), 201);
});

// POST /api/portfolio/:id/trades/:tradeId/approve  (pm, versioned)
tradesWriteApp.post("/:id/trades/:tradeId/approve", requireRole("pm"), async (c) => {
  const pid = c.req.param("id");
  const tradeId = c.req.param("tradeId");
  const db = c.env.DB;
  const body = await parseBody(c.req.raw, versionSchema);
  const userId = c.var.user.userId;
  const baseCurrency = await requirePortfolioBaseCurrency(db, pid);

  const approved = await withGuardRetry(async () => {
    const cur = await loadTrade(db, pid, tradeId);
    if (cur.status !== "proposed") {
      throw new ApiError("conflict", `This trade is already ${cur.status}, so it cannot be approved.`);
    }
    if (cur.version !== body.version) throw conflictError();
    const sec = await requireActiveSecurity(db, cur.security_id);
    const now = new Date().toISOString();
    const next: StoredTrade = { ...cur, status: "booked", approved_by: userId, approved_at: now, version: cur.version + 1 };
    const fp = await fingerprint(db, pid);
    const cashLeg = await buildForeignCashLeg(db, next, sec, baseCurrency, cur.created_by, userId, now);
    const overrides = new Map<string, TradeStatus>([[cur.trade_id, "booked"]]);
    const legs = await planCash(db, pid, [], next, cashLeg);
    const extraInputs = [...legs.map(toInput)];
    const rebuild = await rebuildPositionStatements(db, pid, extraInputs, overrides);
    const batch: D1PreparedStatement[] = [
      snapshotGuard(db, pid, fp),
      versionedUpdateStatement(db, {
        table: "trades",
        pkColumn: "trade_id",
        id: cur.trade_id,
        expectedVersion: body.version,
        set: { status: "booked", approved_by: userId, approved_at: now },
      }),
      updateGuard(db),
    ];
    if (cashLeg?.createSecStmt && cashLeg.secAudit) {
      batch.push(
        cashLeg.createSecStmt,
        auditStatement(db, {
          userId, feature: "securities", action: "create", tableName: "securities", recordId: cashLeg.secAudit.id,
          after: cashLeg.secAudit.after, requestId: c.var.requestId,
        }),
      );
    }
    for (const leg of legs) batch.push(insertTradeStatement(db, leg));
    batch.push(
      ...rebuild,
      ...fillLogStatements(db, next, sec, baseCurrency),
      auditStatement(db, {
        userId, feature: "trade", action: "approve", tableName: "trades", recordId: cur.trade_id,
        before: auditShape(cur), after: auditShape(next), requestId: c.var.requestId,
      }),
    );
    for (const leg of legs) {
      batch.push(
        auditStatement(db, {
          userId, feature: "trade", action: "create", tableName: "trades", recordId: leg.trade_id,
          after: auditShape(leg), requestId: c.var.requestId,
        }),
      );
    }
    await db.batch(batch);
    return next;
  });
  return c.json(await respond(db, pid, approved), 200);
});

// POST /api/portfolio/:id/trades/:tradeId/reject  (pm, versioned)
tradesWriteApp.post("/:id/trades/:tradeId/reject", requireRole("pm"), async (c) => {
  const pid = c.req.param("id");
  const tradeId = c.req.param("tradeId");
  const db = c.env.DB;
  const body = await parseBody(c.req.raw, rejectSchema);
  const userId = c.var.user.userId;
  await requirePortfolioBaseCurrency(db, pid);

  const rejected = await withGuardRetry(async () => {
    const cur = await loadTrade(db, pid, tradeId);
    if (cur.status !== "proposed") {
      throw new ApiError("conflict", `This trade is already ${cur.status}, so it cannot be rejected.`);
    }
    if (cur.version !== body.version) throw conflictError();
    const now = new Date().toISOString();
    const reason = body.reason || null;
    const next: StoredTrade = {
      ...cur,
      status: "rejected",
      rejected_by: userId,
      rejected_at: now,
      rejection_reason: reason,
      version: cur.version + 1,
    };
    const fp = await fingerprint(db, pid);
    await db.batch([
      snapshotGuard(db, pid, fp),
      versionedUpdateStatement(db, {
        table: "trades",
        pkColumn: "trade_id",
        id: cur.trade_id,
        expectedVersion: body.version,
        set: { status: "rejected", rejected_by: userId, rejected_at: now, rejection_reason: reason },
      }),
      updateGuard(db),
      auditStatement(db, {
        userId, feature: "trade", action: "reject", tableName: "trades", recordId: cur.trade_id,
        before: auditShape(cur), after: auditShape(next), requestId: c.var.requestId,
      }),
    ]);
    return next;
  });
  return c.json(await respond(db, pid, rejected), 200);
});

// POST /api/portfolio/:id/trades/:tradeId/amend  (pm, versioned)
// Only a booked trade can be amended. A cancelled, rejected, proposed or amended trade answers 409.
tradesWriteApp.post("/:id/trades/:tradeId/amend", requireRole("pm"), async (c) => {
  const pid = c.req.param("id");
  const oldId = c.req.param("tradeId");
  const db = c.env.DB;
  const body = await parseBody(c.req.raw, amendSchema);
  const userId = c.var.user.userId;
  const baseCurrency = await requirePortfolioBaseCurrency(db, pid);
  const sec = await requireActiveSecurity(db, body.securityId);

  const trade = await withGuardRetry(async () => {
    const old = await loadTrade(db, pid, oldId);
    assertBooked(old, body.version);
    if (old.linked_trade_id) throw new ApiError("bad_request", "Amend the parent trade instead.");
    const oldLinked = await loadLinkedBookedTrades(db, pid, old.trade_id);
    const t = buildTrade(body, pid, userId, old.trade_id, sec, baseCurrency, "booked");
    const fp = await fingerprint(db, pid);
    const cashLeg = await buildForeignCashLeg(db, t, sec, baseCurrency, userId, userId, t.approved_at!);
    const overrides = new Map<string, TradeStatus>([[old.trade_id, "amended"]]);
    for (const l of oldLinked) overrides.set(l.trade_id, "amended");
    const legs = await planCash(db, pid, [old, ...oldLinked], t, cashLeg);
    const extraInputs = [toInput(t), ...legs.map(toInput)];
    const rebuild = await rebuildPositionStatements(db, pid, extraInputs, overrides);
    const oldAfter: StoredTrade = { ...old, status: "amended", version: old.version + 1 };
    const batch: D1PreparedStatement[] = [
      snapshotGuard(db, pid, fp),
      versionedUpdateStatement(db, {
        table: "trades", pkColumn: "trade_id", id: old.trade_id, expectedVersion: body.version, set: { status: "amended" },
      }),
      updateGuard(db),
    ];
    for (const l of oldLinked) {
      batch.push(
        versionedUpdateStatement(db, {
          table: "trades", pkColumn: "trade_id", id: l.trade_id, expectedVersion: l.version, set: { status: "amended" },
        }),
        updateGuard(db),
      );
    }
    if (cashLeg?.createSecStmt && cashLeg.secAudit) {
      batch.push(
        cashLeg.createSecStmt,
        auditStatement(db, {
          userId, feature: "securities", action: "create", tableName: "securities", recordId: cashLeg.secAudit.id,
          after: cashLeg.secAudit.after, requestId: c.var.requestId,
        }),
      );
    }
    batch.push(insertTradeStatement(db, t));
    for (const leg of legs) batch.push(insertTradeStatement(db, leg));
    batch.push(
      ...rebuild,
      ...fillLogStatements(db, t, sec, baseCurrency),
      auditStatement(db, {
        userId, feature: "trade", action: "update", tableName: "trades", recordId: old.trade_id,
        before: auditShape(old), after: auditShape(oldAfter), requestId: c.var.requestId,
      }),
    );
    for (const l of oldLinked) {
      batch.push(
        auditStatement(db, {
          userId, feature: "trade", action: "update", tableName: "trades", recordId: l.trade_id,
          before: auditShape(l), after: auditShape({ ...l, status: "amended", version: l.version + 1 }), requestId: c.var.requestId,
        }),
      );
    }
    batch.push(
      auditStatement(db, {
        userId, feature: "trade", action: "create", tableName: "trades", recordId: t.trade_id,
        after: auditShape(t), requestId: c.var.requestId,
      }),
    );
    for (const leg of legs) {
      batch.push(
        auditStatement(db, {
          userId, feature: "trade", action: "create", tableName: "trades", recordId: leg.trade_id,
          after: auditShape(leg), requestId: c.var.requestId,
        }),
      );
    }
    await db.batch(batch);
    return t;
  });
  return c.json(await respond(db, pid, trade), 201);
});

// POST /api/portfolio/:id/trades/:tradeId/cancel  (trade can withdraw proposed; pm+ required for booked).
tradesWriteApp.post("/:id/trades/:tradeId/cancel", requireRole("trade"), async (c) => {
  const pid = c.req.param("id");
  const tradeId = c.req.param("tradeId");
  const db = c.env.DB;
  const body = await parseBody(c.req.raw, versionSchema);
  const userId = c.var.user.userId;
  const canSignOff = ROLE_ORDER[c.var.user.role] >= ROLE_ORDER.pm;
  await requirePortfolioBaseCurrency(db, pid);

  const old = await withGuardRetry(async () => {
    const cur = await loadTrade(db, pid, tradeId);
    if (cur.status === "proposed") {
      if (cur.version !== body.version) throw conflictError();
      const after: StoredTrade = { ...cur, status: "cancelled", version: cur.version + 1 };
      const fp = await fingerprint(db, pid);
      await db.batch([
        snapshotGuard(db, pid, fp),
        versionedUpdateStatement(db, {
          table: "trades", pkColumn: "trade_id", id: cur.trade_id, expectedVersion: body.version, set: { status: "cancelled" },
        }),
        updateGuard(db),
        auditStatement(db, {
          userId, feature: "trade", action: "cancel", tableName: "trades", recordId: cur.trade_id,
          before: auditShape(cur), after: auditShape(after), requestId: c.var.requestId,
        }),
      ]);
      return cur;
    }
    if (cur.status !== "booked") {
      throw new ApiError("conflict", `This trade is already ${cur.status}, so it cannot be changed.`);
    }
    if (!canSignOff) {
      throw new ApiError("forbidden", "Your role cannot do this. Needs pm.");
    }
    if (cur.version !== body.version) throw conflictError();
    if (cur.linked_trade_id) throw new ApiError("bad_request", "Cancel the parent trade instead.");
    const linked = await loadLinkedBookedTrades(db, pid, cur.trade_id);
    const overrides = new Map<string, TradeStatus>([[cur.trade_id, "cancelled"]]);
    for (const l of linked) overrides.set(l.trade_id, "cancelled");
    const fp = await fingerprint(db, pid);
    await planCash(db, pid, [cur, ...linked]);
    const rebuild = await rebuildPositionStatements(db, pid, [], overrides);
    const after: StoredTrade = { ...cur, status: "cancelled", version: cur.version + 1 };
    const batch: D1PreparedStatement[] = [
      snapshotGuard(db, pid, fp),
      versionedUpdateStatement(db, {
        table: "trades", pkColumn: "trade_id", id: cur.trade_id, expectedVersion: body.version, set: { status: "cancelled" },
      }),
      updateGuard(db),
    ];
    for (const l of linked) {
      batch.push(
        versionedUpdateStatement(db, {
          table: "trades", pkColumn: "trade_id", id: l.trade_id, expectedVersion: l.version, set: { status: "cancelled" },
        }),
        updateGuard(db),
      );
    }
    batch.push(
      ...rebuild,
      auditStatement(db, {
        userId, feature: "trade", action: "cancel", tableName: "trades", recordId: cur.trade_id,
        before: auditShape(cur), after: auditShape(after), requestId: c.var.requestId,
      }),
    );
    for (const l of linked) {
      batch.push(
        auditStatement(db, {
          userId, feature: "trade", action: "cancel", tableName: "trades", recordId: l.trade_id,
          before: auditShape(l), after: auditShape({ ...l, status: "cancelled", version: l.version + 1 }), requestId: c.var.requestId,
        }),
      );
    }
    await db.batch(batch);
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
