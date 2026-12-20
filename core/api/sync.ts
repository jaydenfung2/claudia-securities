import { Hono } from "hono";
import type { SyncResponse, SyncUser } from "../../shared/api/sync";
import type { AppEnv } from "../../worker/types";
import { portfolio, PORTFOLIO_COLUMNS, type PortfolioRow } from "./portfolio";
import { detail as securityJson, SECURITY_COLUMNS, type SecurityRow } from "./securities";
import { positionRowJson, TRADE_SELECT, tradeJson, type PositionJoinRow, type TradeListRow } from "./trades";
import { detail as userJson, USER_COLUMNS, type UserRow } from "./users";

/** More changed audit rows than this and a full copy is cheaper than replaying. */
const MAX_INCREMENTAL = 2000;

interface PositionSyncRow extends PositionJoinRow {
  portfolio_id: string;
}
interface PriceSyncRow {
  security_id: string;
  date: string;
  close: string;
  source: string;
}
interface AuditRow {
  audit_id: number;
  table_name: string;
  record_id: string;
}

const POSITION_SELECT = `SELECT p.portfolio_id, p.security_id, s.symbol, s.exchange, s.name, s.asset_class, s.currency,
              p.quantity, p.avg_cost, p.realised_pnl, p.updated_at
         FROM positions p JOIN securities s ON s.security_id = p.security_id`;

// Ids travel as one JSON array parameter (D1 allows only 100 bound values per query).
const IDS = "(SELECT value FROM json_each(?))";

export const syncApp = new Hono<AppEnv>();

// GET /api/sync?since=<cursor>  (any signed-in role). See shared/api/sync.ts.
syncApp.get("/", async (c) => {
  const db = c.env.DB;
  const isAdmin = c.var.user.role === "admin";
  const raw = c.req.query("since");
  const since = raw !== undefined && /^\d{1,15}$/.test(raw) ? Number(raw) : 0;

  const toUser = (r: UserRow): SyncUser => {
    const { email, ...rest } = userJson(r);
    return isAdmin ? { ...rest, email } : rest;
  };

  const full = async (): Promise<SyncResponse> => {
    // Cursor first in the same batch (one transaction), so it cannot be newer than the data.
    const [cur, pf, sec, tr, pos, us, pr] = await db.batch([
      db.prepare("SELECT COALESCE(MAX(audit_id), 0) AS m FROM audit_log"),
      db.prepare(`SELECT ${PORTFOLIO_COLUMNS} FROM portfolios ORDER BY name`),
      db.prepare(`SELECT ${SECURITY_COLUMNS} FROM securities ORDER BY symbol, exchange`),
      db.prepare(`${TRADE_SELECT} ORDER BY t.trade_date, t.created_at, t.trade_id`),
      db.prepare(`${POSITION_SELECT} ORDER BY p.portfolio_id, s.symbol, s.exchange`),
      db.prepare(`SELECT ${USER_COLUMNS} FROM users ORDER BY active DESC, username COLLATE NOCASE`),
      db.prepare("SELECT security_id, date, close, source FROM prices_daily ORDER BY security_id, date"),
    ]);
    return build({
      cursor: Number((cur?.results[0] as { m: number } | undefined)?.m ?? 0),
      full: true,
      portfolios: (pf?.results ?? []) as unknown as PortfolioRow[],
      securities: (sec?.results ?? []) as unknown as SecurityRow[],
      trades: (tr?.results ?? []) as unknown as TradeListRow[],
      positions: (pos?.results ?? []) as unknown as PositionSyncRow[],
      users: (us?.results ?? []) as unknown as UserRow[],
      prices: (pr?.results ?? []) as unknown as PriceSyncRow[],
    });
  };

  const build = (d: {
    cursor: number;
    full: boolean;
    portfolios: PortfolioRow[];
    securities: SecurityRow[];
    trades: TradeListRow[];
    positions: PositionSyncRow[];
    users: UserRow[];
    prices: PriceSyncRow[];
  }): SyncResponse => ({
    cursor: d.cursor,
    full: d.full,
    portfolios: d.portfolios.map(portfolio),
    securities: d.securities.map((r) => ({ ...securityJson(r) })),
    trades: d.trades.map((r) => ({ ...tradeJson(r), portfolioId: r.portfolio_id }) as SyncResponse["trades"][number]),
    positions: d.positions.map((r) => ({ ...positionRowJson(r), portfolioId: r.portfolio_id })),
    users: d.users.map(toUser),
    pricesDaily: d.prices.map((r) => ({ securityId: r.security_id, date: r.date, close: r.close, source: r.source })),
    serverTime: new Date().toISOString(),
  });

  if (since <= 0) return c.json(await full());

  // One round trip: the changed audit rows (one indexed query) plus the newest id, to spot a
  // cursor from the future (for example after a database restore), which also gets a full copy.
  const [changes, newest] = await db.batch([
    db
      .prepare("SELECT audit_id, table_name, record_id FROM audit_log WHERE audit_id > ? ORDER BY audit_id LIMIT ?")
      .bind(since, MAX_INCREMENTAL + 1),
    db.prepare("SELECT COALESCE(MAX(audit_id), 0) AS m FROM audit_log"),
  ]);
  const audit = (changes?.results ?? []) as unknown as AuditRow[];
  const max = Number((newest?.results[0] as { m: number } | undefined)?.m ?? 0);
  if (since > max || audit.length > MAX_INCREMENTAL) return c.json(await full());
  if (audit.length === 0) return c.json(build({ ...EMPTY, cursor: since, full: false }));

  // The cursor is the newest audit row we saw BEFORE reading the data. Writes that land in
  // between are re-sent next time, never skipped.
  const cursor = audit[audit.length - 1]?.audit_id ?? since;
  const ids = (table: string) => [...new Set(audit.filter((a) => a.table_name === table).map((a) => a.record_id))];
  const tradeIds = JSON.stringify(ids("trades"));
  const securityIds = JSON.stringify(ids("securities"));
  const userIds = JSON.stringify(ids("users"));
  const portfolioIds = JSON.stringify(ids("portfolios"));
  // prices_daily record ids are "<securityId>:<date>"; dates have no colon.
  const priceKeys = JSON.stringify(
    ids("prices_daily").flatMap((k) => {
      const i = k.lastIndexOf(":");
      return i > 0 ? [[k.slice(0, i), k.slice(i + 1)]] : [];
    }),
  );

  const [pf, sec, tr, pos, us, pr] = await db.batch([
    db.prepare(`SELECT ${PORTFOLIO_COLUMNS} FROM portfolios WHERE portfolio_id IN ${IDS} ORDER BY name`).bind(portfolioIds),
    db.prepare(`SELECT ${SECURITY_COLUMNS} FROM securities WHERE security_id IN ${IDS} ORDER BY symbol, exchange`).bind(securityIds),
    // Trades also carry the security's name and proposer/approver/rejecter usernames, so those edits resend them.
    db
      .prepare(
        `${TRADE_SELECT} WHERE t.trade_id IN ${IDS} OR t.security_id IN ${IDS} OR t.created_by IN ${IDS} OR t.approved_by IN ${IDS} OR t.rejected_by IN ${IDS}
          ORDER BY t.trade_date, t.created_at, t.trade_id`,
      )
      .bind(tradeIds, securityIds, userIds, userIds, userIds),
    // Every (portfolio, security) touched by a changed trade or a changed security. A pair the
    // rebuild left without a row is reported flat (quantity "0"), as the trade routes do.
    db
      .prepare(
        `SELECT DISTINCT t.portfolio_id, s.security_id, s.symbol, s.exchange, s.name, s.asset_class, s.currency,
                p.quantity, p.avg_cost, p.realised_pnl, p.updated_at
           FROM trades t
           JOIN securities s ON s.security_id = t.security_id
           LEFT JOIN positions p ON p.portfolio_id = t.portfolio_id AND p.security_id = t.security_id
          WHERE t.trade_id IN ${IDS} OR t.security_id IN ${IDS}
          ORDER BY t.portfolio_id, s.symbol, s.exchange`,
      )
      .bind(tradeIds, securityIds),
    db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE user_id IN ${IDS} ORDER BY username COLLATE NOCASE`).bind(userIds),
    db
      .prepare(
        `SELECT p.security_id, p.date, p.close, p.source
           FROM json_each(?) j
           JOIN prices_daily p ON p.security_id = json_extract(j.value, '$[0]') AND p.date = json_extract(j.value, '$[1]')
          ORDER BY p.security_id, p.date`,
      )
      .bind(priceKeys),
  ]);
  return c.json(
    build({
      cursor,
      full: false,
      portfolios: (pf?.results ?? []) as unknown as PortfolioRow[],
      securities: (sec?.results ?? []) as unknown as SecurityRow[],
      trades: (tr?.results ?? []) as unknown as TradeListRow[],
      positions: (pos?.results ?? []) as unknown as PositionSyncRow[],
      users: (us?.results ?? []) as unknown as UserRow[],
      prices: (pr?.results ?? []) as unknown as PriceSyncRow[],
    }),
  );
});

const EMPTY = { portfolios: [], securities: [], trades: [], positions: [], users: [], prices: [] };
