import { useEffect, useMemo, useState } from "react";
import {
  api,
  errorText,
  useApi,
  usePortfolio,
  type Bar,
  type HistoryResponse,
  type Listing,
  type Position,
  type Trade,
} from "@shared/api";
import { formatMoneyShort, formatPct, formatTimestamp, todayUk } from "@shared/format";
import { fetchAssetProfile, fetchYahooChart, lastCloseAtOrBefore, toYahooSymbol, usePrices } from "@shared/market";
import {
  buildHistoricalPortfolioCurve,
  effectiveBookedTrades,
  evaluatePortfolio,
} from "@shared/portfolio/valuation";
import { fixedFxToGbp } from "@features/analytics/pnl/pnlMath";
import { MARKET_PROXIES, resolveSectorEtf } from "@features/analytics/risk/factorMath";
import { computeFactorAttribution } from "@features/analytics/attr/factorAttrMath";
import {
  Button,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  useSetSubpage,
  useWindowStatus,
} from "@shared/ui";
import { buildWeeklyInvestorPdf } from "../pdf";
import {
  buildTearsheetFactors,
  buildWeeklyInvestorReportData,
  buildWeeklyMarkdown,
  computeHoldingPeriodMoves,
} from "../reportBuilder";
import type { CommentaryNote, CurvePoint } from "../types";
import "../report.css";

interface RawNotesDoc {
  noteId: string;
  title: string;
  body: string;
  updatedAt: string;
  updatedBy: string;
  createdBy: string;
}

function addDaysIso(iso: string, delta: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + delta));
  return d.toISOString().slice(0, 10);
}

async function fetchListingBars(exchange: string, symbol: string): Promise<Bar[]> {
  const ex = exchange.trim().toUpperCase();
  const sym = symbol.trim().toUpperCase();
  if (!sym) return [];
  if (ex && ex !== "CASH") {
    try {
      const hist = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(`${ex}:${sym}`)}`);
      if (hist.bars.length > 0) return hist.bars;
    } catch {
      // Fallback to Yahoo chart
    }
  }
  const yahooSym = ex ? toYahooSymbol(sym, ex) : sym;
  return (await fetchYahooChart(yahooSym, { range: "2y" }))?.bars ?? [];
}

async function fetchBenchBars(symbol: string): Promise<Bar[]> {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return [];
  try {
    const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(clean)}`);
    const picked = listings.find((l) => l.active) ?? listings[0];
    if (picked?.listingId) {
      const hist = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(picked.listingId)}`);
      if (hist.bars.length > 0) return hist.bars;
    }
  } catch {
    // Fallback to Yahoo chart
  }
  return (await fetchYahooChart(clean, { range: "2y" }))?.bars ?? [];
}

async function fetchFxPairBars(ccy: string): Promise<{ pair: string; bars: Bar[] }> {
  const pair = `${ccy.trim().toUpperCase()}GBP`;
  try {
    const hist = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(`FX:${pair}`)}`);
    if (hist.bars.length > 0) {
      return { pair, bars: [...hist.bars].filter((b) => b.close > 0).sort((a, b) => a.date.localeCompare(b.date)) };
    }
  } catch {
    // Fallback to Yahoo
  }
  const chart = await fetchYahooChart(`${pair}=X`, { range: "2y" });
  return { pair, bars: chart?.bars ?? [] };
}

export default function WeeklyReport() {
  const setSubpage = useSetSubpage();
  const today = todayUk();
  const [fromDate, setFromDate] = useState(() => addDaysIso(today, -7));
  const [toDate, setToDate] = useState(today);
  const [notes, setNotes] = useState<CommentaryNote[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState("");
  const [commentaryText, setCommentaryText] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  const port = usePortfolio();
  const portfolio = port.portfolio;
  const posPath = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/positions` : null;
  const trPath = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades?limit=500` : null;

  const posRes = useApi<Position[]>(posPath);
  const trRes = useApi<Trade[]>(trPath);

  const positions = useMemo(() => posRes.data ?? [], [posRes.data]);
  const trades = useMemo(() => trRes.data ?? [], [trRes.data]);
  const secIds = useMemo(() => positions.map((p) => p.securityId), [positions]);
  const prices = usePrices(secIds);

  const valuation = useMemo(
    () =>
      evaluatePortfolio({
        startingCapital: portfolio?.startingCapital ?? "10000",
        baseCurrency: portfolio?.baseCurrency ?? "GBP",
        trades,
        quotes: prices.quotes,
        fx: prices.fx,
      }),
    [portfolio?.startingCapital, portfolio?.baseCurrency, trades, prices.quotes, prices.fx],
  );

  useEffect(() => {
    let cancelled = false;
    void api
      .get<{ docs: RawNotesDoc[] }>("/api/notes/docs")
      .then((res) => {
        if (cancelled) return;
        setNotes(
          (res.docs ?? []).map((d) => ({
            noteId: d.noteId,
            title: d.title,
            body: d.body,
            updatedAt: d.updatedAt,
            author: d.updatedBy || d.createdBy,
          })),
        );
      })
      .catch(() => {
        if (!cancelled) setNotes([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const benchmarkSymbol = (portfolio?.benchmarkSymbol ?? "SPY").trim().toUpperCase();
  const bookedTrades = useMemo(() => effectiveBookedTrades(trades), [trades]);

  const tradedSecs = useMemo(() => {
    const map = new Map<string, { securityId: string; exchange: string; symbol: string }>();
    for (const t of bookedTrades) {
      const ex = t.exchange.trim().toUpperCase();
      if (ex === "CASH" || map.has(t.securityId)) continue;
      map.set(t.securityId, { securityId: t.securityId, exchange: ex, symbol: t.symbol.trim().toUpperCase() });
    }
    return [...map.values()].sort((a, b) => a.securityId.localeCompare(b.securityId));
  }, [bookedTrades]);

  const tradedCcys = useMemo(() => {
    const set = new Set<string>();
    for (const t of bookedTrades) {
      const ccy = (t.exchange.trim().toUpperCase() === "CASH" ? t.symbol : t.currency).trim().toUpperCase();
      if (ccy && fixedFxToGbp(ccy) === null) set.add(ccy);
    }
    return [...set].sort();
  }, [bookedTrades]);

  const dataKey = useMemo(
    () =>
      `${benchmarkSymbol}|${tradedSecs.map((s) => `${s.securityId}:${s.exchange}:${s.symbol}`).join(",")}|${tradedCcys.join(",")}`,
    [benchmarkSymbol, tradedSecs, tradedCcys],
  );

  const [barsLoading, setBarsLoading] = useState(false);
  const [posBarsBySecId, setPosBarsBySecId] = useState<Record<string, Bar[]>>({});
  const [benchBars, setBenchBars] = useState<Bar[]>([]);
  const [sectorBySymbol, setSectorBySymbol] = useState<Record<string, string | undefined>>({});
  const [factorBarsBySymbol, setFactorBarsBySymbol] = useState<Record<string, Bar[]>>({});
  const [fxBarsByCcy, setFxBarsByCcy] = useState<Record<string, { pair: string; bars: Bar[] }>>({});

  useEffect(() => {
    if (!portfolio) return;
    let cancelled = false;
    setBarsLoading(true);
    const openNonCash = valuation.openPositions.filter((p) => !p.isCash);
    const marketProxy = (MARKET_PROXIES as readonly string[]).includes(benchmarkSymbol) ? benchmarkSymbol : "SPY";
    void (async () => {
      const [bBars, secResults, sectorResults, fxResults] = await Promise.all([
        fetchBenchBars(benchmarkSymbol),
        Promise.all(tradedSecs.map(async (s) => ({ securityId: s.securityId, bars: await fetchListingBars(s.exchange, s.symbol) }))),
        Promise.all(
          openNonCash.slice(0, 20).map(async (p) => {
            try {
              const prof = await fetchAssetProfile(toYahooSymbol(p.symbol, p.exchange));
              return [p.symbol.toUpperCase(), prof?.sector ?? undefined, prof?.industry ?? undefined] as const;
            } catch {
              return [p.symbol.toUpperCase(), undefined, undefined] as const;
            }
          }),
        ),
        Promise.all(tradedCcys.map(async (ccy) => ({ ccy, ...(await fetchFxPairBars(ccy)) }))),
      ]);
      if (cancelled) return;
      const bySec: Record<string, Bar[]> = {};
      for (const r of secResults) bySec[r.securityId] = r.bars;
      const sectors: Record<string, string | undefined> = {};
      const neededEtfs = new Set<string>();
      for (const [sym, sec, ind] of sectorResults) {
        if (sec) sectors[sym] = sec;
        neededEtfs.add(resolveSectorEtf(sec, ind));
      }
      const fxMap: Record<string, { pair: string; bars: Bar[] }> = {};
      for (const f of fxResults) fxMap[f.ccy] = { pair: f.pair, bars: f.bars };
      const factorSyms = [...new Set([marketProxy, "TLT", "SHY", "IEF", "DX-Y.NYB", "HYG", "LQD", ...neededEtfs])];
      const fResults = await Promise.all(
        factorSyms.map(async (sym) => (sym === benchmarkSymbol && bBars.length > 0 ? { sym, bars: bBars } : { sym, bars: await fetchBenchBars(sym) })),
      );
      if (cancelled) return;
      const fMap: Record<string, Bar[]> = {};
      for (const r of fResults) if (r.bars.length > 0) fMap[r.sym] = r.bars;
      setBenchBars(bBars);
      setPosBarsBySecId(bySec);
      setSectorBySymbol(sectors);
      setFxBarsByCcy(fxMap);
      setFactorBarsBySymbol(fMap);
      setBarsLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [portfolio?.portfolioId, dataKey, benchmarkSymbol]);

  const rawCurve: CurvePoint[] = useMemo(() => {
    if (!portfolio || bookedTrades.length === 0) return [];
    const dateSet = new Set<string>();
    for (const b of benchBars) dateSet.add(b.date);
    for (const bars of Object.values(posBarsBySecId)) for (const b of bars) dateSet.add(b.date);
    const start = portfolio.inceptionDate ?? bookedTrades[0]?.tradeDate ?? null;
    const dates = [...dateSet].filter((d) => !start || d >= start).sort();
    if (dates.length === 0) return [];
    const fxPlain: Record<string, Bar[]> = {};
    for (const [ccy, entry] of Object.entries(fxBarsByCcy)) fxPlain[ccy] = entry.bars;
    const hist = buildHistoricalPortfolioCurve({
      startingCapital: portfolio.startingCapital ?? "10000",
      baseCurrency: portfolio.baseCurrency,
      inceptionDate: start,
      trades,
      dates,
      posBarsBySecId,
      fxBarsByCcy: fxPlain,
      liveFx: prices.fx,
    });
    const sortedBench = [...benchBars].filter((b) => b.close > 0).sort((a, b) => a.date.localeCompare(b.date));
    return hist.map((h) => ({ date: h.date, nav: h.navGbp, benchmark: lastCloseAtOrBefore(sortedBench, h.date) }));
  }, [portfolio, bookedTrades, trades, benchBars, posBarsBySecId, fxBarsByCcy, prices.fx]);

  const movers = useMemo(
    () =>
      computeHoldingPeriodMoves({
        positions: valuation.openPositions,
        navGbp: valuation.totalNavGbp,
        period: "1W",
        refDateIso: toDate,
        posBarsBySecId,
        fxBarsByCcy,
        trades,
      }),
    [valuation.openPositions, valuation.totalNavGbp, toDate, posBarsBySecId, fxBarsByCcy, trades],
  );

  const factors = useMemo(
    () =>
      buildTearsheetFactors({
        positions: valuation.openPositions,
        sectorBySymbol,
        posBarsBySecId,
        factorBarsBySymbol,
        navGbp: valuation.totalNavGbp,
        benchmarkSymbol,
      }),
    [valuation.openPositions, sectorBySymbol, posBarsBySecId, factorBarsBySymbol, valuation.totalNavGbp, benchmarkSymbol],
  );

  const factorPnlBreakdown = useMemo(() => {
    const equities = valuation.openPositions.filter((p) => !p.isCash && p.side !== "FLAT");
    if (equities.length === 0) return null;
    const proxy = (MARKET_PROXIES as readonly string[]).includes(benchmarkSymbol) ? benchmarkSymbol : "SPY";
    const riskPos = equities.map((p) => ({
      symbol: p.symbol.toUpperCase(),
      name: p.name,
      exchange: p.exchange,
      sector: sectorBySymbol[p.symbol.toUpperCase()] ?? null,
      currency: p.currency,
      quantity: p.quantity,
      priceLocal: p.livePriceLocal,
      marketValueGbp: p.marketValueGbp,
    }));
    const pSeries: Record<string, { date: string; close: number }[]> = {};
    for (const p of equities) pSeries[p.symbol.toUpperCase()] = (posBarsBySecId[p.securityId] ?? []).map((b) => ({ date: b.date, close: b.close }));
    const fSeries: Record<string, { date: string; close: number }[]> = {};
    for (const [k, bars] of Object.entries(factorBarsBySymbol)) fSeries[k.toUpperCase()] = bars.map((b) => ({ date: b.date, close: b.close }));

    const attr = computeFactorAttribution({
      positions: riskPos,
      positionSeries: pSeries,
      factorSeries: fSeries,
      navGbp: valuation.totalNavGbp,
      marketProxy: proxy as "SPY" | "VTI" | "QQQ",
      enabledMacros: ["rates", "usd", "credit"],
      period: "CUSTOM",
      customFrom: fromDate,
      customTo: toDate,
    });
    if (attr.periodObs === 0) return null;
    const localTotal = movers.reduce((s, m) => s + m.localPnlGbp, 0);
    const scale = Math.abs(attr.totalReturnPct) > 1e-6 ? localTotal / attr.totalReturnPct : valuation.totalNavGbp / 100;
    return {
      marketPnlGbp: attr.marketContribPct * scale,
      industryPnlGbp: attr.industryContribPct * scale,
      macroPnlGbp: attr.macroContribPct * scale,
      alphaPnlGbp: attr.alphaPct * scale,
    };
  }, [valuation.openPositions, valuation.totalNavGbp, benchmarkSymbol, sectorBySymbol, posBarsBySecId, factorBarsBySymbol, fromDate, toDate, movers]);

  const report = useMemo(
    () =>
      buildWeeklyInvestorReportData({
        fundName: portfolio?.name ?? "Portfolio",
        strategy: portfolio?.strategy ?? null,
        baseCurrency: portfolio?.baseCurrency ?? "GBP",
        benchmarkSymbol,
        fromDate,
        toDate,
        valuation,
        trades,
        rawCurve,
        sectorBySymbol,
        movers,
        factors,
        factorPnlBreakdown,
        commentaryText,
        liveFx: prices.fx,
      }),
    [portfolio, benchmarkSymbol, fromDate, toDate, valuation, trades, rawCurve, sectorBySymbol, movers, factors, factorPnlBreakdown, commentaryText, prices.fx],
  );

  const loading = port.loading || posRes.loading || trRes.loading;
  const loadError = port.error ?? posRes.error ?? trRes.error;

  useWindowStatus({
    source: loadError ? "error" : `REPORT WEEKLY (${fromDate} to ${toDate})`,
    rows: report.trades.length,
    updatedAt: report.generatedAtIso,
  });

  if (loading && !portfolio) return <LoadingRows rows={6} />;
  if (loadError) {
    return (
      <ErrorState
        message={errorText(loadError)}
        onRetry={() => {
          port.retry();
          posRes.reload();
          trRes.reload();
        }}
      />
    );
  }

  const ccy = report.baseCurrency;

  const setPreset = (daysBack: number, endOffset = 0) => {
    const end = addDaysIso(today, endOffset);
    setFromDate(addDaysIso(end, -daysBack));
    setToDate(end);
  };

  const loadNote = (noteId: string) => {
    setSelectedNoteId(noteId);
    const hit = notes.find((n) => n.noteId === noteId);
    if (hit) setCommentaryText(`${hit.title}\n\n${hit.body}`);
  };

  const downloadPdf = (doc: Document) => {
    try {
      const pdf = buildWeeklyInvestorPdf(doc, report);
      const url = URL.createObjectURL(pdf);
      const a = doc.createElement("a");
      const slug = report.fundName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "fund";
      a.href = url;
      a.download = `${slug}-weekly-report-${toDate}.pdf`;
      doc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setMsg({ kind: "success", text: `Downloaded ${a.download}.` });
    } catch {
      setMsg({ kind: "error", text: "Could not create the Weekly Investor Report PDF. Refresh and retry." });
    }
  };

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(buildWeeklyMarkdown(report));
      setMsg({ kind: "success", text: "Copied Weekly Investor Report Markdown to clipboard." });
    } catch {
      setMsg({ kind: "error", text: "Clipboard copy failed." });
    }
  };

  return (
    <div className="rp-root">
      <div className="rp-toolbar">
        <div className="rp-group">
          <Button onClick={() => setPreset(7, 0)}>This Week (7D)</Button>
          <Button onClick={() => setPreset(7, -7)}>Last Week</Button>
          <Button onClick={() => setPreset(14, 0)}>14D</Button>
          <input type="date" className="rp-date" aria-label="From date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <span className="rp-muted">to</span>
          <input type="date" className="rp-date" aria-label="To date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
        </div>
        <div className="rp-group">
          <Button onClick={() => setSubpage("")}>Tearsheet</Button>
          <Button onClick={() => void copyMarkdown()}>Copy Markdown</Button>
          <Button primary onClick={(e) => downloadPdf(e.currentTarget.ownerDocument)}>
            Download Weekly PDF
          </Button>
        </div>
      </div>

      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}

      <header className="rp-header">
        <div>
          <h1 className="rp-title">{report.fundName} — Weekly Investor Report</h1>
          <div className="rp-sub">
            Complete investor pack in one downloadable PDF: P&amp;L, factor drivers, executed trades, movers, holdings &amp; commentary
            {barsLoading ? " · Updating history..." : ""}
          </div>
        </div>
        <div className="rp-sub">
          {fromDate} to {toDate} · Bench: {benchmarkSymbol} · {formatTimestamp(report.generatedAtIso)}
        </div>
      </header>

      <div className="rp-kpis">
        <div className="rp-kpi">
          <span className="rp-kpi__label">Ending NAV</span>
          <span className="rp-kpi__val">{formatMoneyShort(report.navGbp, ccy)}</span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Weekly Return</span>
          <span className={`rp-kpi__val${report.weeklyReturnPct === null ? "" : report.weeklyReturnPct >= 0 ? " rp-up" : " rp-down"}`}>
            {report.weeklyReturnPct !== null ? formatPct(report.weeklyReturnPct, { signed: true }) : "—"}
          </span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Weekly P&amp;L</span>
          <span className={`rp-kpi__val${report.pnl.totalPnlGbp >= 0 ? " rp-up" : " rp-down"}`}>
            {formatMoneyShort(report.pnl.totalPnlGbp, ccy)}
          </span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Current Sharpe</span>
          <span className="rp-kpi__val">{report.currentSharpe !== null ? report.currentSharpe.toFixed(2) : "—"}</span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Current Alpha (Ann.)</span>
          <span className={`rp-kpi__val${report.currentAlphaAnnPct === null ? "" : report.currentAlphaAnnPct >= 0 ? " rp-up" : " rp-down"}`}>
            {report.currentAlphaAnnPct !== null ? formatPct(report.currentAlphaAnnPct, { signed: true }) : "—"}
          </span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Current Drawdown</span>
          <span className="rp-kpi__val rp-down">
            {report.currentDrawdownPct !== null ? formatPct(report.currentDrawdownPct) : "—"}
          </span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Trades Executed</span>
          <span className="rp-kpi__val">{report.activity.tradeCount}</span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Turnover % NAV</span>
          <span className="rp-kpi__val">{formatPct(report.activity.turnoverPctNav)}</span>
        </div>
      </div>

      <section className="rp-section">
        <div className="rp-section__title">Weekly P&amp;L &amp; Factor Driver Breakdown ({ccy})</div>
        <div className="rp-kpis">
          <div className="rp-kpi"><span className="rp-kpi__label">Local Return P&amp;L</span><span className={`rp-kpi__val${report.pnl.localPnlGbp >= 0 ? " rp-up" : " rp-down"}`}>{formatMoneyShort(report.pnl.localPnlGbp, ccy)}</span></div>
          <div className="rp-kpi"><span className="rp-kpi__label">FX Translation</span><span className={`rp-kpi__val${report.pnl.fxPnlGbp >= 0 ? " rp-up" : " rp-down"}`}>{formatMoneyShort(report.pnl.fxPnlGbp, ccy)}</span></div>
          <div className="rp-kpi"><span className="rp-kpi__label">Long P&amp;L</span><span className={`rp-kpi__val${report.pnl.longPnlGbp >= 0 ? " rp-up" : " rp-down"}`}>{formatMoneyShort(report.pnl.longPnlGbp, ccy)}</span></div>
          <div className="rp-kpi"><span className="rp-kpi__label">Short P&amp;L</span><span className={`rp-kpi__val${report.pnl.shortPnlGbp >= 0 ? " rp-up" : " rp-down"}`}>{formatMoneyShort(report.pnl.shortPnlGbp, ccy)}</span></div>
          <div className="rp-kpi"><span className="rp-kpi__label">Market Factor</span><span className="rp-kpi__val">{report.pnl.marketPnlGbp !== null ? formatMoneyShort(report.pnl.marketPnlGbp, ccy) : "—"}</span></div>
          <div className="rp-kpi"><span className="rp-kpi__label">Industry Factor</span><span className="rp-kpi__val">{report.pnl.industryPnlGbp !== null ? formatMoneyShort(report.pnl.industryPnlGbp, ccy) : "—"}</span></div>
          <div className="rp-kpi"><span className="rp-kpi__label">Macro Factors</span><span className="rp-kpi__val">{report.pnl.macroPnlGbp !== null ? formatMoneyShort(report.pnl.macroPnlGbp, ccy) : "—"}</span></div>
          <div className="rp-kpi"><span className="rp-kpi__label">Selection Alpha</span><span className="rp-kpi__val">{report.pnl.alphaPnlGbp !== null ? formatMoneyShort(report.pnl.alphaPnlGbp, ccy) : "—"}</span></div>
        </div>
      </section>

      <section className="rp-section">
        <div className="rp-section__title">
          All Trades Executed ({report.activity.tradeCount} · Notional {formatMoneyShort(report.activity.totalNotionalGbp, ccy)} · Fees {formatMoneyShort(report.activity.totalFeesGbp, ccy)})
        </div>
        {report.trades.length === 0 ? (
          <EmptyState>No booked trades executed between {fromDate} and {toDate}.</EmptyState>
        ) : (
          <div className="rp-table-wrap">
            <table className="rp-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Side</th>
                  <th>Ticker</th>
                  <th className="rp-num">Qty</th>
                  <th className="rp-num">Price</th>
                  <th className="rp-num">FX</th>
                  <th className="rp-num">Notional ({ccy})</th>
                  <th className="rp-num">Fees ({ccy})</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {report.trades.map((t) => (
                  <tr key={t.tradeId}>
                    <td>{t.tradeDate}</td>
                    <td className={t.side === "SHORT" || t.side === "SELL" ? "rp-down" : "rp-up"}><strong>{t.side}</strong></td>
                    <td><strong>{t.symbol}</strong></td>
                    <td className="rp-num">{t.quantity.toLocaleString("en-GB", { maximumFractionDigits: 4 })}</td>
                    <td className="rp-num">{t.priceLocal.toFixed(2)} {t.currency}</td>
                    <td className="rp-num">{t.fxToGbp.toFixed(4)}</td>
                    <td className="rp-num">{formatMoneyShort(t.notionalGbp, ccy)}</td>
                    <td className="rp-num rp-muted">{formatMoneyShort(t.feesGbp, ccy)}</td>
                    <td className="rp-muted">{t.note ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rp-section">
        <div className="rp-section__title">Top Weekly Movers ({report.movers.length})</div>
        {report.movers.length === 0 ? (
          <EmptyState>No holding move history available for this window.</EmptyState>
        ) : (
          <div className="rp-table-wrap">
            <table className="rp-table">
              <thead>
                <tr>
                  <th>Ticker</th>
                  <th>Side</th>
                  <th className="rp-num">Weight %</th>
                  <th className="rp-num">Move %</th>
                  <th className="rp-num">Local P&amp;L ({ccy})</th>
                  <th className="rp-num">FX P&amp;L ({ccy})</th>
                  <th className="rp-num">Total P&amp;L ({ccy})</th>
                  <th className="rp-num">bps</th>
                </tr>
              </thead>
              <tbody>
                {report.movers.map((m) => (
                  <tr key={`${m.side}-${m.symbol}`}>
                    <td><strong>{m.symbol}</strong></td>
                    <td>{m.side}</td>
                    <td className="rp-num">{formatPct(m.weightNavPct)}</td>
                    <td className={`rp-num ${m.periodMovePct === null ? "rp-muted" : m.periodMovePct >= 0 ? "rp-up" : "rp-down"}`}>
                      {m.periodMovePct !== null ? formatPct(m.periodMovePct, { signed: true }) : "—"}
                    </td>
                    <td className={`rp-num ${m.localPnlGbp >= 0 ? "rp-up" : "rp-down"}`}>{formatMoneyShort(m.localPnlGbp, ccy)}</td>
                    <td className={`rp-num ${m.fxPnlGbp >= 0 ? "rp-up" : "rp-down"}`}>{formatMoneyShort(m.fxPnlGbp, ccy)}</td>
                    <td className={`rp-num ${m.periodPnlGbp >= 0 ? "rp-up" : "rp-down"}`}><strong>{formatMoneyShort(m.periodPnlGbp, ccy)}</strong></td>
                    <td className={`rp-num ${m.periodPnlGbp >= 0 ? "rp-up" : "rp-down"}`}>
                      {m.contribBps !== null ? `${m.contribBps >= 0 ? "+" : ""}${m.contribBps.toFixed(1)}` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rp-section">
        <div className="rp-section__title">PM Weekly Commentary &amp; Investor Notes</div>
        <div className="rp-group">
          <select
            className="rp-select"
            aria-label="Load note into commentary"
            value={selectedNoteId}
            onChange={(e) => loadNote(e.target.value)}
          >
            <option value="">{notes.length > 0 ? "Import from NOTES..." : "No saved notes"}</option>
            {notes.map((n) => (
              <option key={n.noteId} value={n.noteId}>{n.title}</option>
            ))}
          </select>
        </div>
        <textarea
          className="rp-textarea"
          aria-label="PM Weekly Commentary"
          placeholder="Write market overview, key trades rationale, risks, and outlook for investors. Included directly inside the exported Weekly PDF."
          value={commentaryText}
          onChange={(e) => setCommentaryText(e.target.value)}
        />
      </section>
    </div>
  );
}
