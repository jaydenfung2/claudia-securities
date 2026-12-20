import { useCallback, useEffect, useState } from "react";
import {
  api,
  type FilingsResponse,
  type HistoryResponse,
  type Listing,
  type Portfolio,
  type Position,
  type QuotesResponse,
  type Trade,
} from "@shared/api";
import { formatDay, formatPct, formatPrice, formatTime, formatTimestamp, todayUk } from "@shared/format";
import { getPlatform, openExternalUrl } from "@shared/platform";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  TickerLink,
  useOpenCommand,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import type { AlertEvent } from "@features/operations/alert/types";
import type { CustomCalEvent } from "@features/analytics/cal/types";
import type { MonList } from "@features/analytics/mon/types";
import {
  BRIEF_FX_PAIRS,
  buildBriefSummary,
  computeFxMove,
  computePctChange,
  extractPendingProposals,
  filterTodaysEvents,
  filterUnackedAlerts,
  parseYahooChartBars,
  pickUsHoldings,
  settleSection,
  sortMovers,
  type BriefFxSpec,
  type FxMoveRow,
  type MoverRow,
  type PendingProposalRow,
  type RecentFilingItem,
  type SectionState,
} from "../briefMath";
import "../brief.css";

interface BriefData {
  today: string;
  updatedAt: string;
  portfolioCount: number;
  movers: SectionState<MoverRow[]>;
  fx: SectionState<FxMoveRow[]>;
  calendar: SectionState<CustomCalEvent[]>;
  alerts: SectionState<AlertEvent[]>;
  proposals: SectionState<PendingProposalRow[]>;
  filings: SectionState<RecentFilingItem[]>;
}

const EMPTY_FX: FxMoveRow[] = BRIEF_FX_PAIRS.map((s) => computeFxMove(s, [], null, false));

async function fetchFxOne(spec: BriefFxSpec): Promise<FxMoveRow> {
  if (!spec.isIndex) {
    try {
      const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(`FX:${spec.pair}`)}`);
      if (res.bars.length > 0) {
        return computeFxMove(spec, res.bars, res.source, res.stale);
      }
    } catch {
      // Fall through to Yahoo Finance via platform bridge.
    }
  }
  try {
    const res = await getPlatform().external(
      "yahoo",
      `/v8/finance/chart/${encodeURIComponent(spec.yahooSymbol)}?range=5d&interval=1d`,
    );
    if (res.status >= 200 && res.status < 300) {
      const bars = parseYahooChartBars(res.body);
      if (bars.length > 0) return computeFxMove(spec, bars, "yahoo", false);
    }
  } catch {
    // Gracefully return empty row for this pair.
  }
  return computeFxMove(spec, [], null, false);
}

async function fetchMoversAndHoldings(
  portfolios: Portfolio[],
): Promise<{ movers: MoverRow[]; positions: Position[] }> {
  const [posSettled, listsSettled] = await Promise.allSettled([
    portfolios.length > 0
      ? Promise.allSettled(portfolios.map((pf) => api.get<Position[]>(`/api/portfolio/${encodeURIComponent(pf.portfolioId)}/positions`)))
      : Promise.resolve([] as PromiseSettledResult<Position[]>[]),
    api.get<{ lists: MonList[] }>("/api/mon/lists"),
  ]);

  const positions: Position[] = [];
  if (posSettled.status === "fulfilled") {
    for (const r of posSettled.value) {
      if (r.status === "fulfilled") positions.push(...r.value);
    }
  }

  const seenSym = new Set<string>();
  const candidates: Array<{
    key: string;
    quoteId: string;
    symbol: string;
    listingId: string | null;
    name: string;
    currency: string;
    source: "Portfolio" | "Watchlist";
    side: "LONG" | "SHORT" | "WATCH";
  }> = [];

  for (const p of positions) {
    const qty = Number(p.quantity);
    const ex = p.exchange.trim().toUpperCase();
    if (!Number.isFinite(qty) || qty === 0 || ex === "CASH") continue;
    const sym = p.symbol.trim().toUpperCase();
    const listingId = `${ex}:${sym}`;
    if (seenSym.has(sym)) continue;
    seenSym.add(sym);
    candidates.push({
      key: `pf:${p.securityId}`,
      quoteId: p.securityId,
      symbol: sym,
      listingId,
      name: p.name,
      currency: p.currency,
      source: "Portfolio",
      side: qty > 0 ? "LONG" : "SHORT",
    });
  }

  if (listsSettled.status === "fulfilled") {
    const watchSyms: string[] = [];
    for (const list of listsSettled.value.lists ?? []) {
      for (const raw of list.symbols ?? []) {
        const clean = raw.trim().toUpperCase();
        if (!clean || seenSym.has(clean)) continue;
        seenSym.add(clean);
        watchSyms.push(clean);
        if (watchSyms.length >= 15) break;
      }
      if (watchSyms.length >= 15) break;
    }

    const resolved = await Promise.allSettled(
      watchSyms.map(async (raw) => {
        if (raw.includes(":")) {
          const sym = raw.split(":")[1] ?? raw;
          return { raw, listingId: raw, symbol: sym, name: sym, currency: "USD" };
        }
        const matches = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(raw)}`);
        const pick = matches.find((l) => l.active) ?? matches[0];
        if (!pick) return null;
        return { raw, listingId: pick.listingId, symbol: pick.symbol, name: pick.name, currency: pick.currency };
      }),
    );

    for (const r of resolved) {
      if (r.status === "fulfilled" && r.value) {
        candidates.push({
          key: `wl:${r.value.listingId}`,
          quoteId: r.value.listingId,
          symbol: r.value.symbol,
          listingId: r.value.listingId,
          name: r.value.name,
          currency: r.value.currency,
          source: "Watchlist",
          side: "WATCH",
        });
      }
    }
  }

  if (candidates.length === 0) return { movers: [], positions };

  const ids = candidates.slice(0, 60).map((c) => c.quoteId).join(",");
  let quotes: QuotesResponse["quotes"] = {};
  try {
    const qr = await api.get<QuotesResponse>(`/api/market/quotes?ids=${encodeURIComponent(ids)}&base=GBP`);
    quotes = qr.quotes ?? {};
  } catch {
    quotes = {};
  }

  const rows: MoverRow[] = candidates.slice(0, 60).map((c) => {
    const q = quotes[c.quoteId];
    const price = q ? Number(q.price) : NaN;
    const prev = q?.previousClose ? Number(q.previousClose) : NaN;
    const pNum = Number.isFinite(price) && price > 0 ? price : null;
    const prevNum = Number.isFinite(prev) && prev > 0 ? prev : null;
    return {
      key: c.key,
      symbol: c.symbol,
      listingId: c.listingId,
      name: c.name,
      currency: q?.currency ?? c.currency,
      source: c.source,
      side: c.side,
      price: pNum,
      prevClose: prevNum,
      changePct: computePctChange(pNum, prevNum),
      stale: q?.stale ?? false,
    };
  });

  return { movers: sortMovers(rows, 20), positions };
}

async function fetchRecentFilings(positions: Position[]): Promise<RecentFilingItem[]> {
  const holdings = pickUsHoldings(positions, 5);
  if (holdings.length === 0) return [];
  const settled = await Promise.allSettled(
    holdings.map(async (h) => {
      const res = await api.get<FilingsResponse>(`/api/fundamentals/${encodeURIComponent(h.listingId)}/filings`);
      return res.filings.slice(0, 3).map(
        (f): RecentFilingItem => ({
          symbol: h.symbol,
          listingId: h.listingId,
          form: f.form,
          filed: f.filed,
          description: f.description,
          url: f.url,
          accession: f.accession,
        }),
      );
    }),
  );
  const items: RecentFilingItem[] = [];
  for (const r of settled) {
    if (r.status === "fulfilled") items.push(...r.value);
  }
  return items.sort((a, b) => b.filed.localeCompare(a.filed) || a.symbol.localeCompare(b.symbol)).slice(0, 15);
}

async function loadBrief(): Promise<BriefData> {
  const today = todayUk();
  let portfolios: Portfolio[];
  try {
    portfolios = await api.get<Portfolio[]>("/api/portfolio");
  } catch {
    portfolios = [];
  }

  const [moversAndPosRes, fxRes, calRes, alertRes, propRes] = await Promise.allSettled([
    fetchMoversAndHoldings(portfolios),
    Promise.all(BRIEF_FX_PAIRS.map(fetchFxOne)),
    api.get<{ events: CustomCalEvent[] }>(`/api/cal/events?from=${today}&to=${today}`),
    api.get<{ events: AlertEvent[] }>("/api/alert/events?unacked=1"),
    Promise.all(
      portfolios.map(async (pf) => ({
        portfolioId: pf.portfolioId,
        portfolioName: pf.name,
        trades: await api.get<Trade[]>(`/api/portfolio/${encodeURIComponent(pf.portfolioId)}/trades?status=proposed&limit=100`),
      })),
    ),
  ]);

  const positions = moversAndPosRes.status === "fulfilled" ? moversAndPosRes.value.positions : [];
  const filingsSettled = await Promise.allSettled([fetchRecentFilings(positions)]);
  const filingsRes = filingsSettled[0]!;

  return {
    today,
    updatedAt: new Date().toISOString(),
    portfolioCount: portfolios.length,
    movers:
      moversAndPosRes.status === "fulfilled"
        ? { data: moversAndPosRes.value.movers, ok: true, error: null }
        : settleSection(moversAndPosRes, [], "Movers") as unknown as SectionState<MoverRow[]>,
    fx: settleSection(fxRes, EMPTY_FX, "FX"),
    calendar:
      calRes.status === "fulfilled"
        ? { data: filterTodaysEvents(calRes.value.events ?? [], today), ok: true, error: null }
        : { data: [], ok: false, error: calRes.reason instanceof Error ? calRes.reason.message : "Calendar unavailable." },
    alerts:
      alertRes.status === "fulfilled"
        ? { data: filterUnackedAlerts(alertRes.value.events ?? []), ok: true, error: null }
        : { data: [], ok: false, error: alertRes.reason instanceof Error ? alertRes.reason.message : "Alerts unavailable." },
    proposals:
      propRes.status === "fulfilled"
        ? { data: extractPendingProposals(propRes.value), ok: true, error: null }
        : { data: [], ok: false, error: propRes.reason instanceof Error ? propRes.reason.message : "Proposals unavailable." },
    filings: settleSection(filingsRes, [], "SEC filings"),
  };
}

function fmtSignedPct(v: number | null) {
  if (v === null || !Number.isFinite(v)) return <span className="rs-muted">—</span>;
  return <span className={v >= 0 ? "rs-up" : "rs-down"}>{formatPct(v, { signed: true })}</span>;
}

export default function MorningBrief() {
  const openCommand = useOpenCommand();
  const [data, setData] = useState<BriefData | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void loadBrief().then((next) => {
      if (cancelled) return;
      setData(next);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  const summary = data ? buildBriefSummary(data) : null;

  useWindowStatus({
    source: summary
      ? summary.failedSections.length > 0
        ? `Morning Brief (partial: ${summary.failedSections.join(", ")} offline)`
        : "Morning Brief (all sections)"
      : "Morning Brief",
    rows: summary ? summary.moversCount + summary.eventsCount + summary.alertsCount + summary.filingsCount : null,
    updatedAt: data?.updatedAt ?? null,
    stale: Boolean(summary && summary.failedSections.length > 0),
  });

  const moverColumns: Column<MoverRow>[] = [
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (r) => r.symbol,
      render: (r) => (
        <span className="rs-actions">
          <TickerLink symbol={r.symbol} />
          {r.stale ? <span className="rs-tag">stale</span> : null}
        </span>
      ),
    },
    {
      key: "name",
      header: "Name",
      sortValue: (r) => r.name,
      render: (r) => <span className="rs-muted">{r.name}</span>,
    },
    {
      key: "source",
      header: "Book",
      sortValue: (r) => `${r.source}:${r.side}`,
      render: (r) => (
        <span className={`rs-tag${r.side === "SHORT" ? " rs-tag--down" : r.side === "LONG" ? " rs-tag--accent" : ""}`}>
          {r.side === "WATCH" ? "WATCH" : r.side}
        </span>
      ),
    },
    {
      key: "price",
      header: "Last",
      numeric: true,
      sortValue: (r) => r.price,
      render: (r) => (r.price !== null ? `${formatPrice(r.price, r.currency === "GBX" ? 2 : 2)} ${r.currency}` : <span className="rs-muted">—</span>),
    },
    {
      key: "changePct",
      header: "1D %",
      numeric: true,
      sortValue: (r) => r.changePct,
      render: (r) => fmtSignedPct(r.changePct),
    },
  ];

  if (loading && !data) {
    return (
      <div className="page">
        <div className="rs-head">
          <div>
            <h2 className="rs-head__title">Morning Brief</h2>
            <span className="rs-head__sub">Loading pre-market desk digest…</span>
          </div>
        </div>
        <LoadingRows rows={10} />
      </div>
    );
  }

  const todayLabel = data ? formatDay(data.today) : formatDay(todayUk());
  const updatedLabel = data ? formatTimestamp(data.updatedAt) : "";

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Morning Brief — {todayLabel}</h2>
          <span className="rs-head__sub">
            Pre-market desk digest · Updated {updatedLabel}
            {summary && summary.failedSections.length > 0 ? ` · Partial (${summary.failedSections.join(", ")})` : ""}
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={reload} disabled={loading}>{loading ? "Refreshing…" : "Refresh"}</Button>
          <Button onClick={() => openCommand("PNL", { mode: "split" })}>PNL</Button>
          <Button onClick={() => openCommand("PORT", { mode: "split" })}>PORT</Button>
          <Button onClick={() => openCommand("TRADE", { subpage: "SIGN", mode: "split" })}>
            SIGN{summary && summary.proposalsCount > 0 ? ` (${summary.proposalsCount})` : ""}
          </Button>
        </div>
      </div>

      {summary && (
        <div className="rs-strip">
          <div className="rs-cell">
            <span className="rs-cell__label">Movers Tracked</span>
            <span className="rs-cell__value">{summary.moversCount}</span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">FX Benchmarks</span>
            <span className="rs-cell__value">{summary.fxLoaded}/{summary.fxTotal}</span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">Today&apos;s Events</span>
            <span className="rs-cell__value">{summary.eventsCount}</span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">Unacked Alerts</span>
            <span className={`rs-cell__value${summary.alertsCount > 0 ? " rs-down" : ""}`}>{summary.alertsCount}</span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">Pending Sign-Off</span>
            <span className="rs-cell__value">{summary.proposalsCount}</span>
          </div>
          <div className="rs-cell">
            <span className="rs-cell__label">Recent Filings</span>
            <span className="rs-cell__value">{summary.filingsCount}</span>
          </div>
        </div>
      )}

      <div className="brf-grid">
        {/* Section 2: GBP FX Benchmarks */}
        <section className="brf-card brf-card--wide">
          <div className="brf-card__head">
            <h3 className="brf-card__title">Key GBP FX &amp; Dollar Moves</h3>
            <div className="rs-actions">
              <Button onClick={() => openCommand("FX", { mode: "split" })}>Open FX</Button>
              <Button onClick={() => openCommand("MACRO", { mode: "split" })}>MACRO</Button>
            </div>
          </div>
          {data?.fx.error && <p className="brf-card__err">Partial FX load: {data.fx.error}</p>}
          <div className="brf-fx-grid">
            {(data?.fx.data ?? EMPTY_FX).map((row) => (
              <div key={row.pair} className="brf-fx-tile">
                <span className="brf-fx-tile__pair">
                  {row.label}
                  {row.stale ? " (stale)" : ""}
                </span>
                <span className="brf-fx-tile__spot">
                  {row.spot !== null ? formatPrice(row.spot, row.decimals) : "—"}
                </span>
                <span className="brf-fx-tile__chg">{fmtSignedPct(row.changePct)}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Section 1: Overnight Movers */}
        <section className="brf-card brf-card--wide">
          <div className="brf-card__head">
            <h3 className="brf-card__title">Overnight Movers (Portfolio &amp; Watchlists)</h3>
            <div className="rs-actions">
              <Button onClick={() => openCommand("MON", { mode: "split" })}>Open MON</Button>
              <Button onClick={() => openCommand("PNL", { mode: "split" })}>Open PNL</Button>
            </div>
          </div>
          {data?.movers.error && <p className="brf-card__err">Movers section degraded: {data.movers.error}</p>}
          {data && data.movers.data.length > 0 ? (
            <DataTable
              label="Overnight movers"
              columns={moverColumns}
              rows={data.movers.data}
              rowKey={(r) => r.key}
            />
          ) : (
            <EmptyState>No holdings or watchlist movers loaded. Add positions in TRADE or symbols in MON.</EmptyState>
          )}
        </section>

        {/* Section 3: Today's Calendar Events */}
        <section className="brf-card">
          <div className="brf-card__head">
            <h3 className="brf-card__title">Today&apos;s Calendar ({todayLabel})</h3>
            <Button onClick={() => openCommand("CAL", { mode: "split" })}>Open CAL</Button>
          </div>
          {data?.calendar.error && <p className="brf-card__err">Calendar unavailable: {data.calendar.error}</p>}
          {data && data.calendar.data.length > 0 ? (
            <ul className="brf-list">
              {data.calendar.data.map((ev) => (
                <li key={ev.eventId} className="brf-list__item">
                  <span className="brf-list__main">
                    {ev.symbol ? (
                      <>
                        <TickerLink symbol={ev.symbol} />{" "}
                      </>
                    ) : null}
                    <span>{ev.title}</span>
                  </span>
                  <span className="rs-actions">
                    <span className={`rs-tag${ev.impact === "high" ? " brf-tag-high" : ev.impact === "medium" ? " brf-tag-med" : ""}`}>
                      {ev.impact.toUpperCase()}
                    </span>
                    <span className="brf-list__meta">{ev.timeUk ? `${ev.timeUk} UK` : "All day"}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState>No scheduled calendar events for today. Open CAL to add desk events.</EmptyState>
          )}
        </section>

        {/* Section 4: Unacknowledged Alerts */}
        <section className="brf-card">
          <div className="brf-card__head">
            <h3 className="brf-card__title">Unacknowledged Alerts</h3>
            <Button onClick={() => openCommand("ALERT", { mode: "split" })}>Open ALERT</Button>
          </div>
          {data?.alerts.error && <p className="brf-card__err">Alerts unavailable: {data.alerts.error}</p>}
          {data && data.alerts.data.length > 0 ? (
            <ul className="brf-list">
              {data.alerts.data.slice(0, 10).map((al) => (
                <li key={al.eventId} className="brf-list__item">
                  <span className="brf-list__main">
                    {al.symbol ? (
                      <>
                        <TickerLink symbol={al.symbol} />{" "}
                      </>
                    ) : null}
                    <span>{al.message}</span>
                  </span>
                  <span className="brf-list__meta">{formatTime(al.triggeredAt)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState>All clear — no unacknowledged alerts.</EmptyState>
          )}
        </section>

        {/* Section 5: Pending Trade Sign-Off Proposals */}
        <section className="brf-card">
          <div className="brf-card__head">
            <h3 className="brf-card__title">Pending TRADE SIGN Proposals</h3>
            <Button onClick={() => openCommand("TRADE", { subpage: "SIGN", mode: "split" })}>Open SIGN</Button>
          </div>
          {data?.proposals.error && <p className="brf-card__err">Proposals unavailable: {data.proposals.error}</p>}
          {data && data.proposals.data.length > 0 ? (
            <ul className="brf-list">
              {data.proposals.data.slice(0, 10).map((p) => (
                <li key={p.trade.tradeId} className="brf-list__item">
                  <span className="brf-list__main">
                    <span className={`rs-tag${p.trade.side === "sell" || p.trade.side === "short" ? " rs-tag--down" : " rs-tag--up"}`}>
                      {p.trade.side.toUpperCase()}
                    </span>{" "}
                    <TickerLink symbol={p.trade.symbol} />{" "}
                    <span className="rs-muted">
                      {p.trade.quantity} @ {p.trade.price} {p.trade.currency}
                    </span>
                  </span>
                  <span className="brf-list__meta">
                    {p.portfolioName} · {p.trade.proposedBy ?? p.trade.createdBy}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState>No trade proposals awaiting PM sign-off.</EmptyState>
          )}
        </section>

        {/* Section 6: Recent SEC Filings on Held US Tickers */}
        <section className="brf-card">
          <div className="brf-card__head">
            <h3 className="brf-card__title">Recent SEC Filings (Held US Names)</h3>
            <Button onClick={() => openCommand("NEWS", { mode: "split" })}>Open NEWS</Button>
          </div>
          {data?.filings.error && <p className="brf-card__err">Filings unavailable: {data.filings.error}</p>}
          {data && data.filings.data.length > 0 ? (
            <ul className="brf-list">
              {data.filings.data.map((f) => (
                <li key={`${f.symbol}:${f.accession}`} className="brf-list__item">
                  <span className="brf-list__main">
                    <TickerLink symbol={f.symbol} />{" "}
                    <span className="rs-tag">{f.form}</span>{" "}
                    <button
                      type="button"
                      className="brf-link-btn"
                      onClick={() => void openExternalUrl(f.url)}
                      title={`Open ${f.form} on sec.gov`}
                    >
                      {f.description || `Filing ${f.accession}`}
                    </button>
                  </span>
                  <span className="brf-list__meta">{formatDay(f.filed)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState>No recent SEC filings for held US tickers (up to 5 holdings checked).</EmptyState>
          )}
        </section>
      </div>
    </div>
  );
}
