import { Hono } from "hono";
import { z } from "zod";
import { requireRole } from "../../worker/auth/middleware";
import { writeWithAudit } from "../../worker/db/audit";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { isUniqueViolation, newId, parseBody, parseLimit } from "./http";

interface PortfolioRow {
  portfolio_id: string;
  name: string;
  base_currency: string;
  strategy: string | null;
  created_at: string;
  version: number;
}
const portfolio = (r: PortfolioRow) => ({
  portfolioId: r.portfolio_id,
  name: r.name,
  baseCurrency: r.base_currency,
  strategy: r.strategy,
  createdAt: r.created_at,
  version: r.version,
});

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  baseCurrency: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/, "Currency is a 3-letter ISO code"))
    .default("GBP"),
  strategy: z.string().trim().max(500).nullish(),
});

export const portfolioApp = new Hono<AppEnv>();

const PORTFOLIO_COLUMNS = "portfolio_id, name, base_currency, strategy, created_at, version";

async function requirePortfolio(db: D1Database, id: string): Promise<PortfolioRow> {
  const row = await db
    .prepare(`SELECT ${PORTFOLIO_COLUMNS} FROM portfolios WHERE portfolio_id = ?`)
    .bind(id)
    .first<PortfolioRow>();
  if (!row) throw new ApiError("not_found", "No such portfolio.");
  return row;
}

// GET /api/portfolio
portfolioApp.get("/", async (c) => {
  const { results } = await c.env.DB
    .prepare(`SELECT ${PORTFOLIO_COLUMNS} FROM portfolios ORDER BY name`)
    .all<PortfolioRow>();
  return c.json(results.map(portfolio));
});

// POST /api/portfolio  (admin)
portfolioApp.post("/", requireRole("admin"), async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("pf");
  const strategy = body.strategy ?? null;
  const duplicate = () => new ApiError("conflict", `A portfolio called "${body.name}" already exists.`);
  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare("INSERT INTO portfolios (portfolio_id, name, base_currency, strategy) VALUES (?, ?, ?, ?)")
          .bind(id, body.name, body.baseCurrency, strategy),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "portfolio",
        action: "create",
        tableName: "portfolios",
        recordId: id,
        after: { portfolioId: id, name: body.name, baseCurrency: body.baseCurrency, strategy, version: 1 },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicate();
    throw e;
  }
  return c.json(portfolio(await requirePortfolio(db, id)), 201);
});

interface PositionRow {
  security_id: string;
  symbol: string;
  exchange: string;
  name: string;
  asset_class: string;
  currency: string;
  quantity: string;
  avg_cost: string;
  realised_pnl: string;
  updated_at: string;
}

// GET /api/portfolio/:id/positions[?all=1]
// Non-zero quantity only unless all=1 (closed positions carry realised P&L).
// Quantity is stored in canonical form, so a closed position is exactly "0".
portfolioApp.get("/:id/positions", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  await requirePortfolio(db, id);
  const all = c.req.query("all") === "1";
  const { results } = await db
    .prepare(
      `SELECT p.security_id, s.symbol, s.exchange, s.name, s.asset_class, s.currency,
              p.quantity, p.avg_cost, p.realised_pnl, p.updated_at
         FROM positions p JOIN securities s ON s.security_id = p.security_id
        WHERE p.portfolio_id = ? ${all ? "" : "AND p.quantity <> '0'"}
        ORDER BY s.symbol, s.exchange`,
    )
    .bind(id)
    .all<PositionRow>();
  return c.json(
    results.map((r) => ({
      securityId: r.security_id,
      symbol: r.symbol,
      exchange: r.exchange,
      name: r.name,
      assetClass: r.asset_class,
      currency: r.currency,
      quantity: r.quantity,
      avgCost: r.avg_cost,
      realisedPnl: r.realised_pnl,
      updatedAt: r.updated_at,
    })),
  );
});

interface TradeListRow {
  trade_id: string;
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

// GET /api/portfolio/:id/trades?limit=&before=   newest first (trade date, then booking time).
// `before` is the tradeId of the last row of the previous page. Every status is listed.
portfolioApp.get("/:id/trades", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  await requirePortfolio(db, id);
  const limit = parseLimit(c.req.query("limit"), 50, 200);
  const before = c.req.query("before");

  let cursor: string[] = [];
  let where = "t.portfolio_id = ?";
  if (before) {
    const ref = await db
      .prepare("SELECT trade_date, created_at, trade_id FROM trades WHERE trade_id = ? AND portfolio_id = ?")
      .bind(before, id)
      .first<{ trade_date: string; created_at: string; trade_id: string }>();
    if (!ref) throw new ApiError("bad_request", "before is not a trade in this portfolio.");
    where += " AND (t.trade_date, t.created_at, t.trade_id) < (?, ?, ?)";
    cursor = [ref.trade_date, ref.created_at, ref.trade_id];
  }
  const { results } = await db
    .prepare(
      `SELECT t.trade_id, t.security_id, s.symbol, s.exchange, s.name, s.currency, t.side, t.quantity,
              t.price, t.fees, t.trade_date, t.settle_date, t.status, t.supersedes, t.note,
              t.created_by, u.initials, t.created_at, t.version
         FROM trades t
         JOIN securities s ON s.security_id = t.security_id
         LEFT JOIN users u ON u.user_id = t.created_by
        WHERE ${where}
        ORDER BY t.trade_date DESC, t.created_at DESC, t.trade_id DESC
        LIMIT ?`,
    )
    .bind(id, ...cursor, limit)
    .all<TradeListRow>();
  return c.json(
    results.map((r) => ({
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
    })),
  );
});
