import { derivePositions, type Side, type TradeInput, type TradeStatus } from "./positions";

interface TradeRow {
  trade_id: string;
  security_id: string;
  side: Side;
  quantity: string;
  price: string;
  fees: string | null;
  trade_date: string;
  status: TradeStatus;
  supersedes: string | null;
  created_at: string;
}

/** All trades of a portfolio, every status (cancelled and amended are needed to resolve supersedes). */
export async function loadTrades(db: D1Database, portfolioId: string): Promise<TradeInput[]> {
  const { results } = await db
    .prepare(
      `SELECT trade_id, security_id, side, quantity, price, fees, trade_date, status, supersedes, created_at
         FROM trades WHERE portfolio_id = ?`,
    )
    .bind(portfolioId)
    .all<TradeRow>();
  return results.map((r) => ({
    tradeId: r.trade_id,
    securityId: r.security_id,
    side: r.side,
    quantity: r.quantity,
    price: r.price,
    fees: r.fees,
    tradeDate: r.trade_date,
    status: r.status,
    supersedes: r.supersedes,
    createdAt: r.created_at,
  }));
}

/**
 * Statements that replace a portfolio's positions rows with the ones derived
 * from its trades: one DELETE, then one INSERT per security.
 *
 * Trade booking (step 4) uses this in ONE batch with the trade and its audit row:
 *   const rebuild = await rebuildPositionStatements(db, pid, [newTrade]);
 *   await writeWithAudit(db, { statements: [insertTrade, ...rebuild], audit });
 * `extraTrades` are trades that are in that same batch but not yet in the table,
 * so the derived rows already include them. Pass them with the same ids that the
 * insert statement uses. Trades that are already stored are not repeated: a trade
 * in `extraTrades` replaces a stored one with the same id.
 *
 * `statusOverrides` maps a stored trade id to the status it will have after the
 * same batch (amend: old trade -> "amended"; cancel: trade -> "cancelled"), so the
 * derived rows reflect status changes that are not in the table yet.
 */
export async function rebuildPositionStatements(
  db: D1Database,
  portfolioId: string,
  extraTrades: readonly TradeInput[] = [],
  statusOverrides: ReadonlyMap<string, TradeStatus> = new Map(),
): Promise<D1PreparedStatement[]> {
  const stored = await loadTrades(db, portfolioId);
  const extraIds = new Set(extraTrades.map((t) => t.tradeId));
  const trades = [
    ...stored
      .filter((t) => !extraIds.has(t.tradeId))
      .map((t) => ({ ...t, status: statusOverrides.get(t.tradeId) ?? t.status })),
    ...extraTrades,
  ];
  const positions = derivePositions(trades);
  const now = new Date().toISOString();
  return [
    db.prepare("DELETE FROM positions WHERE portfolio_id = ?").bind(portfolioId),
    ...positions.map((p) =>
      db
        .prepare(
          `INSERT INTO positions (portfolio_id, security_id, quantity, avg_cost, realised_pnl, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(portfolioId, p.securityId, p.quantity, p.avgCost, p.realisedPnl, now),
    ),
  ];
}

/**
 * Reads the portfolio's trades and rewrites its positions rows now, in one
 * batch. Returns the statements that were run (for tests and callers that want
 * to log them). Positions are a cache: running this twice changes nothing but
 * updated_at.
 */
export async function rebuildPositions(db: D1Database, portfolioId: string): Promise<D1PreparedStatement[]> {
  const statements = await rebuildPositionStatements(db, portfolioId);
  await db.batch(statements);
  return statements;
}
