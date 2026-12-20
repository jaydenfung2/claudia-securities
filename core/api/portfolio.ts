import { Hono } from "hono";
import { z } from "zod";
import { requireRole } from "../../worker/auth/middleware";
import { versionedUpdate, writeWithAudit } from "../../worker/db/audit";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { isUniqueViolation, newId, parseBody, parseLimit } from "./http";
import { decimalField, isIsoDate, positionRowJson, TRADE_SELECT, tradeJson, tradesWriteApp, type TradeListRow, type PositionJoinRow } from "./trades";

export interface PortfolioRow {
  portfolio_id: string;
  name: string;
  base_currency: string;
  strategy: string | null;
  starting_capital: string;
  inception_date: string | null;
  benchmark_symbol: string;
  created_at: string;
  version: number;
}
export const portfolio = (r: PortfolioRow) => ({
  portfolioId: r.portfolio_id,
  name: r.name,
  baseCurrency: r.base_currency,
  strategy: r.strategy,
  startingCapital: r.starting_capital,
  inceptionDate: r.inception_date,
  benchmarkSymbol: r.benchmark_symbol,
  createdAt: r.created_at,
  version: r.version,
});

const dateField = z.string().trim().refine(isIsoDate, "Use a real date as YYYY-MM-DD");
const benchmarkField = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9._:/-]{1,20}$/, "Benchmark symbol must be 1 to 20 characters"));

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  baseCurrency: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/, "Currency is a 3-letter ISO code"))
    .default("GBP"),
  strategy: z.string().trim().max(500).nullish(),
  startingCapital: decimalField("positive").default("10000"),
  inceptionDate: dateField.nullish(),
  benchmarkSymbol: benchmarkField.default("SPY"),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    strategy: z.string().trim().max(500).nullable().optional(),
    startingCapital: decimalField("positive").optional(),
    inceptionDate: dateField.nullable().optional(),
    benchmarkSymbol: benchmarkField.optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const portfolioApp = new Hono<AppEnv>();

export const PORTFOLIO_COLUMNS =
  "portfolio_id, name, base_currency, strategy, starting_capital, inception_date, benchmark_symbol, created_at, version";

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
  const inceptionDate = body.inceptionDate ?? null;
  const duplicate = () => new ApiError("conflict", `A portfolio called "${body.name}" already exists.`);
  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            "INSERT INTO portfolios (portfolio_id, name, base_currency, strategy, starting_capital, inception_date, benchmark_symbol) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(id, body.name, body.baseCurrency, strategy, body.startingCapital, inceptionDate, body.benchmarkSymbol),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "portfolio",
        action: "create",
        tableName: "portfolios",
        recordId: id,
        after: {
          portfolioId: id,
          name: body.name,
          baseCurrency: body.baseCurrency,
          strategy,
          startingCapital: body.startingCapital,
          inceptionDate,
          benchmarkSymbol: body.benchmarkSymbol,
          version: 1,
        },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicate();
    throw e;
  }
  return c.json(portfolio(await requirePortfolio(db, id)), 201);
});

// PATCH /api/portfolio/:id  (pm, versioned)
portfolioApp.patch("/:id", requireRole("pm"), async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const beforeRow = await requirePortfolio(db, id);
  const before = portfolio(beforeRow);

  const set: Record<string, string | number | null> = {};
  if (body.name !== undefined) set["name"] = body.name;
  if (body.strategy !== undefined) set["strategy"] = body.strategy;
  if (body.startingCapital !== undefined) set["starting_capital"] = body.startingCapital;
  if (body.inceptionDate !== undefined) set["inception_date"] = body.inceptionDate;
  if (body.benchmarkSymbol !== undefined) set["benchmark_symbol"] = body.benchmarkSymbol;

  try {
    await versionedUpdate(
      db,
      { table: "portfolios", pkColumn: "portfolio_id", id, expectedVersion: body.version, set },
      {
        userId: c.var.user.userId,
        feature: "portfolio",
        action: "update",
        tableName: "portfolios",
        recordId: id,
        before,
        after: {
          ...before,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.strategy !== undefined ? { strategy: body.strategy } : {}),
          ...(body.startingCapital !== undefined ? { startingCapital: body.startingCapital } : {}),
          ...(body.inceptionDate !== undefined ? { inceptionDate: body.inceptionDate } : {}),
          ...(body.benchmarkSymbol !== undefined ? { benchmarkSymbol: body.benchmarkSymbol } : {}),
          version: body.version + 1,
        },
        requestId: c.var.requestId,
      },
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", `A portfolio called "${body.name}" already exists.`);
    throw e;
  }
  return c.json(portfolio(await requirePortfolio(db, id)));
});

// GET /api/portfolio/:id/positions[?all=1]
// Non-zero quantity only unless all=1 (closed positions carry realised P&L).
// Quantity is stored in canonical form, so a closed position is exactly "0".
portfolioApp.get("/:id/positions", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const all = c.req.query("all") === "1";
  // One round trip: the existence check and the rows do not depend on each other.
  const [exists, rows] = await db.batch<PositionJoinRow>([
    db.prepare(`SELECT ${PORTFOLIO_COLUMNS} FROM portfolios WHERE portfolio_id = ?`).bind(id),
    db
      .prepare(
        `SELECT p.security_id, s.symbol, s.exchange, s.name, s.asset_class, s.currency,
                p.quantity, p.avg_cost, p.realised_pnl, p.updated_at
           FROM positions p JOIN securities s ON s.security_id = p.security_id
          WHERE p.portfolio_id = ? ${all ? "" : "AND p.quantity <> '0'"}
          ORDER BY s.symbol, s.exchange`,
      )
      .bind(id),
  ]);
  if (!exists || exists.results.length === 0) throw new ApiError("not_found", "No such portfolio.");
  return c.json((rows?.results ?? []).map(positionRowJson));
});

// GET /api/portfolio/:id/trades?limit=&before=&securityId=&date=&status=
// Newest first (trade date, then booking time). `before` is the tradeId of the last row of the
// previous page. Every status is listed unless status= is given. date= is an exact trade date.
portfolioApp.get("/:id/trades", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  await requirePortfolio(db, id);
  const limit = parseLimit(c.req.query("limit"), 50, 200);
  const before = c.req.query("before");
  const securityId = c.req.query("securityId");
  const date = c.req.query("date");
  const status = c.req.query("status");
  if (date !== undefined && date !== "" && !isIsoDate(date)) throw new ApiError("bad_request", "date must be YYYY-MM-DD.");
  if (status !== undefined && status !== "" && !["proposed", "booked", "rejected", "cancelled", "amended"].includes(status)) {
    throw new ApiError("bad_request", "status must be proposed, booked, rejected, cancelled or amended.");
  }

  let where = "t.portfolio_id = ?";
  const params: (string | number)[] = [id];
  if (securityId) {
    where += " AND t.security_id = ?";
    params.push(securityId);
  }
  if (date) {
    where += " AND t.trade_date = ?";
    params.push(date);
  }
  if (status) {
    where += " AND t.status = ?";
    params.push(status);
  }
  if (before) {
    const ref = await db
      .prepare("SELECT trade_date, created_at, trade_id FROM trades WHERE trade_id = ? AND portfolio_id = ?")
      .bind(before, id)
      .first<{ trade_date: string; created_at: string; trade_id: string }>();
    if (!ref) throw new ApiError("bad_request", "before is not a trade in this portfolio.");
    where += " AND (t.trade_date, t.created_at, t.trade_id) < (?, ?, ?)";
    params.push(ref.trade_date, ref.created_at, ref.trade_id);
  }
  const { results } = await db
    .prepare(
      `${TRADE_SELECT}
        WHERE ${where}
        ORDER BY t.trade_date DESC, t.created_at DESC, t.trade_id DESC
        LIMIT ?`,
    )
    .bind(...params, limit)
    .all<TradeListRow>();
  return c.json(results.map(tradeJson));
});

portfolioApp.route("/", tradesWriteApp);
