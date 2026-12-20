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
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatMoneyShort, formatPct, formatTimestamp, todayUk } from "@shared/format";
import { fetchAssetProfile, usePrices } from "@shared/market";
import { getPlatform } from "@shared/platform";
import {
  buildHistoricalPortfolioCurve,
  effectiveBookedTrades,
  evaluatePortfolio,
} from "@shared/portfolio/valuation";
import { fixedFxToGbp } from "@features/analytics/pnl/pnlMath";
import { MARKET_PROXIES, resolveSectorEtf } from "@features/analytics/risk/factorMath";
import {
  Button,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  PriceChart,
  useSetOptions,
  useWindowStatus,
  type ChartSeries,
} from "@shared/ui";
import {
  buildHtmlTearsheet,
  buildMarkdownTearsheet,
  buildTearsheetData,
  buildTearsheetFactors,
  computeHoldingPeriodMoves,
  parseReportPeriod,
} from "../reportBuilder";
import {
  REPORT_PERIOD_LABELS,
  REPORT_PERIODS,
  type CommentaryNote,
  type CurvePoint,
  type HoldingSummary,
  type ReportPeriod,
} from "../types";
import "../report.css";

const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

interface RawNotesDoc {
  noteId: string;
  title: string;
  body: string;
  folder: string;
  updatedAt: string;
  updatedBy: string;
  createdBy: string;
}

function parseYahooBars(raw: unknown): Bar[] {
  const result = (
    raw as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{ open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }>;
          };
        }>;
      };
    } | null
  )?.chart?.result?.[0];
  const ts = result?.timestamp ?? [];
  const q = result?.indicators?.quote?.[0];
  const closes = q?.close ?? [];
  const out: Bar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    const c = closes[i];
    if (typeof t !== "number" || typeof c !== "number" || !Number.isFinite(c) || c <= 0) continue;
    const date = new Date(t * 1000).toISOString().slice(0, 10);
    out.push({
      date,
      open: typeof q?.open?.[i] === "number" ? q.open[i]! : c,
      high: typeof q?.high?.[i] === "number" ? q.high[i]! : c,
      low: typeof q?.low?.[i] === "number" ? q.low[i]! : c,
      close: c,
      volume: typeof q?.volume?.[i] === "number" ? q.volume[i]! : null,
    });
  }
  return out;
}

const MIC_TO_YAHOO_SUFFIX: Readonly<Record<string, string>> = {
  XLON: ".L",
  XFRA: ".F",
  XETR: ".DE",
  XTSE: ".TO",
  XHKG: ".HK",
  XASX: ".AX",
  XPAR: ".PA",
  XAMS: ".AS",
  XSWX: ".SW",
  XTKS: ".T",
};

const US_MICS = new Set(["XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"]);

function toYahooSymbolLocal(symbol: string, mic: string): string {
  const sym = symbol.trim().toUpperCase();
  const upperMic = mic.trim().toUpperCase();
  if (US_MICS.has(upperMic)) return sym.replace(/\./g, "-");
  const suffix = MIC_TO_YAHOO_SUFFIX[upperMic];
  if (suffix) {
    return sym.endsWith(suffix) ? sym : `${sym}${suffix}`;
  }
  return sym;
}

function lastCloseAtOrBefore(bars: readonly Bar[], date: string): number | null {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((bars[mid]?.date ?? "") <= date) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? bars[ans]!.close : null;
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
      // Fall through to Yahoo chart fallback.
    }
  }
  const yahooSym = ex ? toYahooSymbolLocal(sym, ex) : sym;
  try {
    const res = await getPlatform().external(
      "yahoo",
      `/v8/finance/chart/${encodeURIComponent(yahooSym)}?range=2y&interval=1d`,
    );
    if (res.status < 200 || res.status >= 300) return [];
    return parseYahooBars(JSON.parse(res.body));
  } catch {
    return [];
  }
}

async function fetchBenchmarkOrFactorBars(symbol: string): Promise<Bar[]> {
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
    // Fall through to Yahoo chart fallback.
  }
  try {
    const res = await getPlatform().external(
      "yahoo",
      `/v8/finance/chart/${encodeURIComponent(clean)}?range=2y&interval=1d`,
    );
    if (res.status < 200 || res.status >= 300) return [];
    return parseYahooBars(JSON.parse(res.body));
  } catch {
    return [];
  }
}

/** Fetches direct FX bars expressed as GBP per 1 unit of `ccy` (e.g. USDGBP). */
async function fetchFxPairBars(ccy: string): Promise<{ pair: string; bars: Bar[] }> {
  const code = ccy.trim().toUpperCase();
  const pair = `${code}GBP`;
  try {
    const hist = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(`FX:${pair}`)}`);
    if (hist.bars.length > 0) {
      const sorted = [...hist.bars]
        .filter((b) => Number.isFinite(b.close) && b.close > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
      return { pair, bars: sorted };
    }
  } catch {
    // Fall through to Yahoo direct pair fallback.
  }
  try {
    const res = await getPlatform().external(
      "yahoo",
      `/v8/finance/chart/${encodeURIComponent(`${pair}=X`)}?range=2y&interval=1d`,
    );
    if (res.status >= 200 && res.status < 300) {
      const sorted = parseYahooBars(JSON.parse(res.body)).sort((a, b) => a.date.localeCompare(b.date));
      return { pair, bars: sorted };
    }
  } catch {
    // Fallback to live FX rate in caller.
  }
  return { pair, bars: [] };
}

export default function Tearsheet({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const [period, setPeriod] = useState<ReportPeriod>(() => parseReportPeriod(options["period"]));
  const [msg, setMsg] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  useEffect(() => {
    if (options["period"]) {
      setPeriod(parseReportPeriod(options["period"]));
    }
  }, [options["period"]]);

  const port = usePortfolio();
  const portfolio = port.portfolio;
  const posPath = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/positions` : null;
  const trPath = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades?limit=200` : null;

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

  // Gracefully load optional PM commentary from NOTES (empty if unmounted or none exist).
  const [notes, setNotes] = useState<CommentaryNote[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<string>("");
  useEffect(() => {
    let cancelled = false;
    void api
      .get<{ docs: RawNotesDoc[] }>("/api/notes/docs")
      .then((res) => {
        if (cancelled) return;
        const mapped = (res.docs ?? []).map((d) => ({
          noteId: d.noteId,
          title: d.title,
          body: d.body,
          updatedAt: d.updatedAt,
          author: d.updatedBy || d.createdBy,
        }));
        setNotes(mapped);
      })
      .catch(() => {
        if (!cancelled) setNotes([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Fetch historical daily bars for ALL traded securities (open & closed), FX pairs, benchmark & sector labels.
  const benchmarkSymbol = (portfolio?.benchmarkSymbol ?? "SPY").trim().toUpperCase();
  const bookedTrades = useMemo(() => effectiveBookedTrades(trades), [trades]);

  const tradedSecs = useMemo(() => {
    const map = new Map<string, { securityId: string; exchange: string; symbol: string }>();
    for (const t of bookedTrades) {
      const ex = t.exchange.trim().toUpperCase();
      if (ex === "CASH") continue;
      if (!map.has(t.securityId)) {
        map.set(t.securityId, {
          securityId: t.securityId,
          exchange: ex,
          symbol: t.symbol.trim().toUpperCase(),
        });
      }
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

  const tradedKey = useMemo(() => {
    const syms = tradedSecs.map((s) => `${s.securityId}:${s.exchange}:${s.symbol}`);
    const openSyms = valuation.openPositions
      .filter((p) => !p.isCash)
      .map((p) => p.symbol.toUpperCase())
      .sort();
    return `${benchmarkSymbol}|${syms.join(",")}|${tradedCcys.join(",")}|${openSyms.join(",")}`;
  }, [benchmarkSymbol, tradedSecs, tradedCcys, valuation.openPositions]);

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
        fetchBenchmarkOrFactorBars(benchmarkSymbol),
        Promise.all(
          tradedSecs.map(async (s) => ({
            securityId: s.securityId,
            bars: await fetchListingBars(s.exchange, s.symbol),
          })),
        ),
        Promise.all(
          openNonCash.slice(0, 20).map(async (p) => {
            try {
              const prof = await fetchAssetProfile(toYahooSymbolLocal(p.symbol, p.exchange));
              return [p.symbol.toUpperCase(), prof?.sector ?? undefined, prof?.industry ?? undefined] as const;
            } catch {
              return [p.symbol.toUpperCase(), undefined, undefined] as const;
            }
          }),
        ),
        Promise.all(
          tradedCcys.map(async (ccy) => ({ ccy, ...(await fetchFxPairBars(ccy)) })),
        ),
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

      const factorSyms = [...new Set([marketProxy, "TLT", ...neededEtfs])];
      const factorResults = await Promise.all(
        factorSyms.map(async (sym) => {
          if (sym === benchmarkSymbol && bBars.length > 0) return { sym, bars: bBars };
          return { sym, bars: await fetchBenchmarkOrFactorBars(sym) };
        }),
      );
      if (cancelled) return;

      const fMap: Record<string, Bar[]> = {};
      for (const r of factorResults) {
        if (r.bars.length > 0) fMap[r.sym] = r.bars;
      }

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
  }, [portfolio?.portfolioId, tradedKey, benchmarkSymbol, tradedSecs, tradedCcys]);

  const rawCurve: CurvePoint[] = useMemo(() => {
    if (!portfolio || bookedTrades.length === 0) return [];
    const dateSet = new Set<string>();
    for (const b of benchBars) dateSet.add(b.date);
    for (const bars of Object.values(posBarsBySecId)) {
      for (const b of bars) dateSet.add(b.date);
    }
    const earliestTrade = bookedTrades[0]?.tradeDate ?? null;
    const start = portfolio.inceptionDate ?? earliestTrade;
    const dates = [...dateSet]
      .filter((d) => !start || d >= start)
      .sort();
    if (dates.length === 0) return [];

    const fxBarsPlain: Record<string, Bar[]> = {};
    for (const [ccy, entry] of Object.entries(fxBarsByCcy)) {
      fxBarsPlain[ccy] = entry.bars;
    }

    const hist = buildHistoricalPortfolioCurve({
      startingCapital: portfolio.startingCapital ?? "10000",
      baseCurrency: portfolio.baseCurrency,
      inceptionDate: start,
      trades,
      dates,
      posBarsBySecId,
      fxBarsByCcy: fxBarsPlain,
      liveFx: prices.fx,
    });

    const sortedBench = [...benchBars]
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .sort((a, b) => a.date.localeCompare(b.date));

    const pts: CurvePoint[] = hist.map((h) => ({
      date: h.date,
      nav: h.navGbp,
      benchmark: lastCloseAtOrBefore(sortedBench, h.date),
    }));

    // Reconcile the tail point with the live portfolio valuation when available.
    if (pts.length > 0 && Number.isFinite(valuation.totalNavGbp) && valuation.totalNavGbp > 0) {
      let liveDate = "";
      for (const q of Object.values(prices.quotes)) {
        const d = q.asOf?.slice(0, 10) ?? "";
        if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > liveDate) liveDate = d;
      }
      const lastPt = pts[pts.length - 1]!;
      if (liveDate === lastPt.date) {
        pts[pts.length - 1] = { ...lastPt, nav: valuation.totalNavGbp };
      } else if (liveDate > lastPt.date) {
        pts.push({
          date: liveDate,
          nav: valuation.totalNavGbp,
          benchmark: lastCloseAtOrBefore(sortedBench, liveDate) ?? lastPt.benchmark ?? null,
        });
      }
    }

    return pts;
  }, [portfolio, bookedTrades, trades, benchBars, posBarsBySecId, fxBarsByCcy, prices.fx, prices.quotes, valuation.totalNavGbp]);

  const commentary = useMemo(
    () => notes.find((n) => n.noteId === selectedNoteId) ?? null,
    [notes, selectedNoteId],
  );

  const refDate = todayUk();

  const holdingMoves = useMemo(
    () =>
      computeHoldingPeriodMoves({
        positions: valuation.openPositions,
        navGbp: valuation.totalNavGbp,
        period,
        refDateIso: refDate,
        posBarsBySecId,
        fxBarsByCcy,
        trades,
      }),
    [valuation.openPositions, valuation.totalNavGbp, period, refDate, posBarsBySecId, fxBarsByCcy, trades],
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

  const tearsheet = useMemo(
    () =>
      buildTearsheetData({
        fundName: portfolio?.name ?? "Portfolio",
        strategy: portfolio?.strategy ?? null,
        baseCurrency: portfolio?.baseCurrency ?? "GBP",
        benchmarkSymbol,
        period,
        valuation,
        rawCurve,
        sectorBySymbol,
        holdingMoves,
        factors,
        commentary,
      }),
    [portfolio, benchmarkSymbol, period, valuation, rawCurve, sectorBySymbol, holdingMoves, factors, commentary],
  );

  const chartSeries: ChartSeries[] = useMemo(() => {
    const pts = tearsheet.curve;
    if (pts.length < 2) return [];
    const baseNav = pts[0]!.nav;
    const series: ChartSeries[] = [];
    if (baseNav > 0) {
      series.push({
        label: tearsheet.fundName,
        tone: "primary",
        points: pts.map((p) => ({
          date: p.date,
          value: (p.nav / baseNav) * 100,
        })),
      });
    }
    const benchPts = pts.filter((p) => p.benchmark !== null && p.benchmark !== undefined && p.benchmark > 0);
    if (benchPts.length >= 2) {
      const baseBench = benchPts[0]!.benchmark!;
      series.push({
        label: benchmarkSymbol,
        tone: "secondary",
        dashed: true,
        points: benchPts.map((p) => ({
          date: p.date,
          value: (p.benchmark! / baseBench) * 100,
        })),
      });
    }
    return series;
  }, [tearsheet.curve, tearsheet.fundName, benchmarkSymbol]);

  const loading = port.loading || posRes.loading || trRes.loading;
  const loadError = port.error ?? posRes.error ?? trRes.error;

  useWindowStatus({
    source: loadError ? "error" : `REPORT ${period}`,
    rows: tearsheet.topLongs.length + tearsheet.topShorts.length,
    updatedAt: tearsheet.generatedAtIso,
  });

  const changePeriod = (next: ReportPeriod) => {
    setPeriod(next);
    setOptions({ period: next });
  };

  const copyMarkdown = async () => {
    const md = buildMarkdownTearsheet(tearsheet);
    try {
      await navigator.clipboard.writeText(md);
      setMsg({ kind: "success", text: `Copied ${period} Markdown tearsheet to clipboard.` });
    } catch {
      setMsg({ kind: "error", text: "Clipboard copy failed." });
    }
  };

  const downloadHtml = () => {
    const html = buildHtmlTearsheet(tearsheet);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug = tearsheet.fundName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "fund";
    a.href = url;
    a.download = `${slug}-tearsheet-${period.toLowerCase()}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setMsg({ kind: "success", text: `Downloaded ${a.download}.` });
  };

  const renderHoldings = (rows: readonly HoldingSummary[]) => {
    if (rows.length === 0) return <EmptyState>No open positions.</EmptyState>;
    return (
      <div className="rp-table-wrap">
        <table className="rp-table">
          <thead>
            <tr>
              <th>Symbol</th>
              <th>Name</th>
              <th>Sector</th>
              <th className="rp-num">MV ({tearsheet.baseCurrency})</th>
              <th className="rp-num">Weight</th>
              <th className="rp-num">Unreal. %</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((h) => (
              <tr key={`${h.side}-${h.symbol}`}>
                <td><strong>{h.symbol}</strong></td>
                <td>{h.name}</td>
                <td className="rp-muted">{h.sector}</td>
                <td className="rp-num">{formatMoneyShort(h.marketValueGbp, tearsheet.baseCurrency)}</td>
                <td className="rp-num">{formatPct(h.weightNavPct)}</td>
                <td className={`rp-num ${h.unrealisedPnlPct >= 0 ? "rp-up" : "rp-down"}`}>
                  {formatPct(h.unrealisedPnlPct, { signed: true })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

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

  const m = tearsheet.metrics;
  const ccy = tearsheet.baseCurrency;

  return (
    <div className="rp-root">
      <div className="rp-toolbar">
        <div className="rp-group" role="tablist" aria-label="Reporting period">
          {REPORT_PERIODS.map((p) => (
            <Button
              key={p}
              primary={period === p}
              onClick={() => changePeriod(p)}
            >
              {REPORT_PERIOD_LABELS[p]}
            </Button>
          ))}
        </div>
        <div className="rp-group">
          <select
            className="rp-select"
            aria-label="PM commentary note"
            value={selectedNoteId}
            onChange={(e) => setSelectedNoteId(e.target.value)}
          >
            <option value="">
              {notes.length > 0 ? "No PM commentary attached" : "No notes available"}
            </option>
            {notes.map((n) => (
              <option key={n.noteId} value={n.noteId}>
                {n.title}
              </option>
            ))}
          </select>
          <Button onClick={() => void copyMarkdown()}>Copy Markdown</Button>
          <Button primary onClick={downloadHtml}>
            Download HTML
          </Button>
        </div>
      </div>

      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}

      <header className="rp-header">
        <div>
          <h1 className="rp-title">
            {tearsheet.fundName} — {period} Tearsheet
          </h1>
          {tearsheet.strategy && <div className="rp-sub">{tearsheet.strategy}</div>}
        </div>
        <div className="rp-sub">
          Window: {tearsheet.periodStart ?? "—"} to {tearsheet.periodEnd ?? "—"} · Bench: {benchmarkSymbol} ·{" "}
          {formatTimestamp(tearsheet.generatedAtIso)}
        </div>
      </header>

      <div className="rp-kpis">
        <div className="rp-kpi">
          <span className="rp-kpi__label">NAV</span>
          <span className="rp-kpi__val">{formatMoneyShort(m.navGbp, ccy)}</span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Period Return</span>
          <span
            className={`rp-kpi__val${m.periodReturnPct === null ? "" : m.periodReturnPct >= 0 ? " rp-up" : " rp-down"}`}
          >
            {m.periodReturnPct !== null ? formatPct(m.periodReturnPct, { signed: true }) : "—"}
          </span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Benchmark ({benchmarkSymbol})</span>
          <span className="rp-kpi__val">
            {m.benchmarkReturnPct !== null ? formatPct(m.benchmarkReturnPct, { signed: true }) : "—"}
          </span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Active Return</span>
          <span
            className={`rp-kpi__val${m.activeReturnPct === null ? "" : m.activeReturnPct >= 0 ? " rp-up" : " rp-down"}`}
          >
            {m.activeReturnPct !== null ? formatPct(m.activeReturnPct, { signed: true }) : "—"}
          </span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Ann. Vol</span>
          <span className="rp-kpi__val">
            {m.annualisedVolPct !== null ? formatPct(m.annualisedVolPct) : "—"}
          </span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Sharpe</span>
          <span className="rp-kpi__val">{m.sharpe !== null ? m.sharpe.toFixed(2) : "—"}</span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Max Drawdown</span>
          <span className="rp-kpi__val rp-down">
            {m.maxDrawdownPct !== null ? formatPct(m.maxDrawdownPct, { signed: true }) : "—"}
          </span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">10D VaR (95 / 99)</span>
          <span className="rp-kpi__val rp-down">
            {m.var10d95Pct !== null ? formatPct(m.var10d95Pct) : "—"} / {m.var10d99Pct !== null ? formatPct(m.var10d99Pct) : "—"}
          </span>
        </div>
        <div className="rp-kpi">
          <span className="rp-kpi__label">Gross / Net</span>
          <span className="rp-kpi__val">
            {formatPct(m.grossExposurePct)} / {formatPct(m.netExposurePct, { signed: true })}
          </span>
        </div>
      </div>

      <section className="rp-section">
        <div className="rp-section__title">
          NAV vs Benchmark (Rebased = 100){barsLoading ? " · Updating history..." : ""}
        </div>
        {chartSeries.length > 0 ? (
          <PriceChart
            series={chartSeries}
            height={240}
            horizontalLines={[{ value: 100, label: "Base", tone: "muted" }]}
            valueFormat={(v) => v.toFixed(1)}
            ariaLabel={`NAV vs ${benchmarkSymbol} rebased chart`}
          />
        ) : (
          <EmptyState>Insufficient price history to plot NAV curve.</EmptyState>
        )}
      </section>

      <section className="rp-section">
        <div className="rp-section__title">Monthly Return Matrix (%)</div>
        {tearsheet.monthlyReturns.length === 0 ? (
          <EmptyState>Insufficient history for monthly returns.</EmptyState>
        ) : (
          <div className="rp-table-wrap">
            <table className="rp-table">
              <thead>
                <tr>
                  <th>Year</th>
                  {MONTH_LABELS.map((lbl) => (
                    <th key={lbl} className="rp-num">{lbl}</th>
                  ))}
                  <th className="rp-num">YTD</th>
                </tr>
              </thead>
              <tbody>
                {tearsheet.monthlyReturns.map((yr) => (
                  <tr key={yr.year}>
                    <td><strong>{yr.year}</strong></td>
                    {yr.months.map((v, idx) => (
                      <td
                        key={idx}
                        className={`rp-num ${v === null ? "rp-muted" : v >= 0 ? "rp-up" : "rp-down"}`}
                      >
                        {v !== null ? formatPct(v, { signed: true }) : "—"}
                      </td>
                    ))}
                    <td
                      className={`rp-num ${
                        yr.ytdPct === null ? "rp-muted" : yr.ytdPct >= 0 ? "rp-up" : "rp-down"
                      }`}
                    >
                      <strong>{yr.ytdPct !== null ? formatPct(yr.ytdPct, { signed: true }) : "—"}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rp-section">
        <div className="rp-section__title">
          Period P&amp;L &amp; Holding Moves ({REPORT_PERIOD_LABELS[period]})
        </div>
        {tearsheet.holdingMoves.length === 0 ? (
          <EmptyState>No historical holding move data for this period.</EmptyState>
        ) : (
          <div className="rp-table-wrap">
            <table className="rp-table">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Side</th>
                  <th className="rp-num">Weight %</th>
                  <th className="rp-num">Start</th>
                  <th className="rp-num">End</th>
                  <th className="rp-num">Period Move %</th>
                  <th className="rp-num">Local P&amp;L ({ccy})</th>
                  <th className="rp-num">FX P&amp;L ({ccy})</th>
                  <th className="rp-num">Period P&amp;L ({ccy})</th>
                  <th className="rp-num">Contrib (bps)</th>
                </tr>
              </thead>
              <tbody>
                {tearsheet.holdingMoves.map((r) => (
                  <tr key={`mv-${r.side}-${r.symbol}`}>
                    <td><strong>{r.symbol}</strong></td>
                    <td>{r.side}</td>
                    <td className="rp-num">{formatPct(r.weightNavPct)}</td>
                    <td className="rp-num">{r.startPrice.toFixed(2)}</td>
                    <td className="rp-num">{r.endPrice.toFixed(2)}</td>
                    <td className={`rp-num ${r.periodMovePct === null ? "rp-muted" : r.periodMovePct >= 0 ? "rp-up" : "rp-down"}`}>
                      {r.periodMovePct !== null ? formatPct(r.periodMovePct, { signed: true }) : "—"}
                    </td>
                    <td className={`rp-num ${r.localPnlGbp >= 0 ? "rp-up" : "rp-down"}`}>
                      {formatMoneyShort(r.localPnlGbp, ccy)}
                    </td>
                    <td className={`rp-num ${r.fxPnlGbp >= 0 ? "rp-up" : "rp-down"}`}>
                      {formatMoneyShort(r.fxPnlGbp, ccy)}
                    </td>
                    <td className={`rp-num ${r.periodPnlGbp >= 0 ? "rp-up" : "rp-down"}`}>
                      <strong>{formatMoneyShort(r.periodPnlGbp, ccy)}</strong>
                    </td>
                    <td className={`rp-num ${r.periodPnlGbp >= 0 ? "rp-up" : "rp-down"}`}>
                      {r.contribBps !== null && Number.isFinite(r.contribBps)
                        ? `${r.contribBps >= 0 ? "+" : ""}${r.contribBps.toFixed(1)}`
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rp-section">
        <div className="rp-section__title">
          Multi-Factor Exposures{tearsheet.factors ? ` (vs ${tearsheet.factors.marketProxy} + Sector ETFs + TLT)` : ""}
        </div>
        {!tearsheet.factors ? (
          <EmptyState>Insufficient aligned price history to estimate multi-factor exposures.</EmptyState>
        ) : (
          <div className="rp-table-wrap">
            <table className="rp-table">
              <thead>
                <tr>
                  <th>Factor</th>
                  <th className="rp-num">Exposure / Value</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Market Beta ({tearsheet.factors.marketProxy})</td>
                  <td className="rp-num">{tearsheet.factors.marketBeta.toFixed(2)}</td>
                </tr>
                {tearsheet.factors.industryBetas.map((ib) => (
                  <tr key={ib.etf}>
                    <td>Industry {ib.etf} ({ib.sector})</td>
                    <td className="rp-num">{ib.beta.toFixed(2)}</td>
                  </tr>
                ))}
                <tr>
                  <td>Rates Beta (TLT ⊥ M,I)</td>
                  <td className="rp-num">
                    {tearsheet.factors.ratesBeta !== null ? tearsheet.factors.ratesBeta.toFixed(2) : "—"}
                  </td>
                </tr>
                <tr>
                  <td>R²</td>
                  <td className="rp-num">{formatPct(tearsheet.factors.r2 * 100)}</td>
                </tr>
                <tr>
                  <td>Systematic / Idiosyncratic Variance</td>
                  <td className="rp-num">
                    {formatPct(tearsheet.factors.systematicPct)} / {formatPct(tearsheet.factors.idioPct)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="rp-grid-2">
        <section className="rp-section">
          <div className="rp-section__title">Top Long Holdings</div>
          {renderHoldings(tearsheet.topLongs)}
        </section>
        <section className="rp-section">
          <div className="rp-section__title">Top Short Holdings</div>
          {renderHoldings(tearsheet.topShorts)}
        </section>
      </div>

      <div className="rp-grid-2">
        <section className="rp-section">
          <div className="rp-section__title">Exposure & Currency</div>
          <div className="rp-table-wrap">
            <table className="rp-table">
              <thead>
                <tr>
                  <th>Bucket</th>
                  <th className="rp-num">Value ({ccy})</th>
                  <th className="rp-num">% NAV</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Long</td>
                  <td className="rp-num">{formatMoneyShort(m.longExposureGbp, ccy)}</td>
                  <td className="rp-num">{formatPct(m.longExposurePct)}</td>
                </tr>
                <tr>
                  <td>Short</td>
                  <td className="rp-num">{formatMoneyShort(m.shortExposureGbp, ccy)}</td>
                  <td className="rp-num">{formatPct(m.shortExposurePct)}</td>
                </tr>
                <tr>
                  <td>Gross</td>
                  <td className="rp-num">{formatMoneyShort(m.grossExposureGbp, ccy)}</td>
                  <td className="rp-num">{formatPct(m.grossExposurePct)}</td>
                </tr>
                <tr>
                  <td>Net</td>
                  <td className="rp-num">{formatMoneyShort(m.netExposureGbp, ccy)}</td>
                  <td className="rp-num">{formatPct(m.netExposurePct, { signed: true })}</td>
                </tr>
                <tr>
                  <td>Cash</td>
                  <td className="rp-num">{formatMoneyShort(m.cashGbp, ccy)}</td>
                  <td className="rp-num">{formatPct(m.cashPct)}</td>
                </tr>
                {tearsheet.currencyExposure.map((c) => (
                  <tr key={`ccy-${c.label}`}>
                    <td>CCY: {c.label}</td>
                    <td className="rp-num">{formatMoneyShort(c.valueGbp, ccy)}</td>
                    <td className="rp-num">{formatPct(c.weightNavPct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rp-section">
          <div className="rp-section__title">Sector Exposure (Gross)</div>
          {tearsheet.sectorExposure.length === 0 ? (
            <EmptyState>No sector exposure data.</EmptyState>
          ) : (
            <div className="rp-table-wrap">
              <table className="rp-table">
                <thead>
                  <tr>
                    <th>Sector</th>
                    <th className="rp-num">Gross MV ({ccy})</th>
                    <th className="rp-num">% NAV</th>
                  </tr>
                </thead>
                <tbody>
                  {tearsheet.sectorExposure.map((s) => (
                    <tr key={s.label}>
                      <td>{s.label}</td>
                      <td className="rp-num">{formatMoneyShort(s.valueGbp, ccy)}</td>
                      <td className="rp-num">{formatPct(s.weightNavPct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {commentary && (
        <section className="rp-section">
          <div className="rp-section__title">
            PM Commentary — {commentary.title} ({commentary.author})
          </div>
          <div className="rp-commentary">{commentary.body}</div>
        </section>
      )}
    </div>
  );
}
