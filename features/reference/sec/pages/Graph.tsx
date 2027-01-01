import { useMemo } from "react";
import { priceKeyOf, useApi, usePortfolio, type Bar, type HistoryResponse, type Listing, type Trade } from "@shared/api";
import { formatDay, todayUk } from "@shared/format";
import {
  aggregateBars,
  rangeAvailable,
  rangeStats,
  rebase,
  sliceRange,
  sma,
  useHistory,
  useListing,
  usePrices,
  type BarSize,
  type RangeKey,
} from "@shared/market";
import {
  Button,
  DateRangeInputs,
  EmptyState,
  ErrorState,
  LoadingRows,
  PriceChart,
  useSetOptions,
  useWindowStatus,
  type ChartBand,
  type ChartHorizontalLine,
  type ChartMarker,
  type ChartSeries,
} from "@shared/ui";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { fmtPx, signedPct, withLiveBar } from "../calc";
import { useGbp } from "../gbp";
import { bollingerBands, drawdownPct, macd, rollingVwap, rsi } from "../indicators";
import { ListingGate } from "./ListingGate";

export const RANGES: RangeKey[] = ["1W", "1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "10Y", "20Y", "MAX"];
export const BARS: BarSize[] = ["1D", "1W", "1M", "3M"];
const MAS = ["20", "50", "200"] as const;
const INDS = ["BB", "VWAP", "RSI", "MACD", "DD"] as const;
export type IndKey = (typeof INDS)[number];

/** Reads the window options, falling back to the defaults for anything invalid. */
export function readOptions(o: Record<string, string>) {
  const range = RANGES.find((r) => r === (o["range"] ?? "").toUpperCase()) ?? "1Y";
  const bar = BARS.find((b) => b === (o["bar"] ?? "").toUpperCase()) ?? "1D";
  const ma = MAS.find((m) => m === o["ma"]) ?? null;
  const ind = INDS.find((k) => k === (o["ind"] ?? "").toUpperCase()) ?? null;
  const scale: "linear" | "log" = (o["scale"] ?? "").toLowerCase() === "log" ? "log" : "linear";
  const rawTarget = Number(o["target"]);
  const target = o["target"] !== undefined && o["target"].trim() !== "" && Number.isFinite(rawTarget) && rawTarget > 0 ? rawTarget : null;
  const gbp = (o["ccy"] ?? "").toUpperCase() === "GBP";
  const vs = /^[A-Za-z0-9.:-]{1,20}$/.test((o["vs"] ?? "").trim()) ? (o["vs"] ?? "").trim().toUpperCase() : "";
  const from = /^\d{4}-\d{2}-\d{2}$/.test(o["from"] ?? "") ? o["from"]! : "";
  const to = /^\d{4}-\d{2}-\d{2}$/.test(o["to"] ?? "") ? o["to"]! : "";
  return { range, bar, ma, ind, scale, target, gbp, vs, from, to };
}

function reasonLine(h: HistoryResponse): string | null {
  switch (h.reason) {
    case null:
      return h.stale ? "Showing an older copy of the history." : null;
    case "budget":
      return h.retryAfterSeconds
        ? `History not loaded yet, provider limit reached. Retrying in ${h.retryAfterSeconds} s.`
        : "History not loaded yet, provider limit reached. Try again in a minute.";
    case "no_key":
      return "No provider key is set, so there is no history.";
    case "not_covered":
      return "The provider plan does not cover this market. History is typed-in closes only.";
    case "provider_error":
      return "The provider could not supply this history.";
  }
}

const startOf = (bars: Bar[]): string => bars[0]?.date ?? "";

function GraphBody({ listing, options }: { listing: Listing; options: Record<string, string> }) {
  const opt = readOptions(options);
  const setOptions = useSetOptions();
  const today = todayUk();
  const key = priceKeyOf(listing);

  const hist = useHistory(listing.listingId);
  const prices = usePrices([key]);
  const quote = prices.quotes[key];
  const gbp = useGbp(listing.currency, opt.gbp);

  const { portfolio } = usePortfolio();
  const base = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}` : null;
  const trades = useApi<Trade[]>(
    base && listing.securityId ? `${base}/trades?securityId=${encodeURIComponent(listing.securityId)}&limit=200` : null,
  );

  const vsRes = useListing(opt.vs || null);
  const vsHist = useHistory(vsRes.listing?.listingId ?? null);

  const live = useMemo(() => withLiveBar(hist.data?.bars ?? [], quote), [hist.data, quote]);

  const converted = useMemo(() => {
    if (!opt.gbp) return { bars: live, currency: listing.currency, notice: null as string | null };
    if (!gbp.supported) return { bars: live, currency: listing.currency, notice: `GBP is not available for ${listing.currency}. Showing ${listing.currency}.` };
    const out = gbp.bars(live);
    if (out === null) {
      return { bars: live, currency: listing.currency, notice: gbp.loading ? null : "No GBP/USD rates are available. Showing USD." };
    }
    return { bars: out, currency: "GBP", notice: null };
  }, [opt.gbp, gbp, live, listing.currency]);

  const available = useMemo(() => {
    const m = new Map<RangeKey, boolean>();
    for (const r of RANGES) m.set(r, rangeAvailable(converted.bars, r, today));
    return m;
  }, [converted.bars, today]);

  const hasCustomDates = Boolean(opt.from || opt.to);
  const customLo = opt.from && opt.to ? (opt.from <= opt.to ? opt.from : opt.to) : opt.from;
  const customHi = opt.from && opt.to ? (opt.from <= opt.to ? opt.to : opt.from) : opt.to;

  const shown = useMemo(() => {
    const base = hasCustomDates
      ? converted.bars.filter((b) => (!customLo || b.date >= customLo) && (!customHi || b.date <= customHi))
      : sliceRange(converted.bars, opt.range, today);
    return aggregateBars(base, opt.bar);
  }, [converted.bars, hasCustomDates, customLo, customHi, opt.range, opt.bar, today]);

  const vsShown = useMemo(() => {
    const bars = vsHist.data?.bars;
    if (!opt.vs || !bars) return null;
    const from = startOf(shown);
    const base = hasCustomDates
      ? bars.filter((b) => (!customLo || b.date >= customLo) && (!customHi || b.date <= customHi))
      : sliceRange(bars, opt.range, today);
    return aggregateBars(base.filter((b) => b.date >= from), opt.bar);
  }, [vsHist.data, opt.vs, hasCustomDates, customLo, customHi, opt.range, opt.bar, today, shown]);

  const vsUnknown = opt.vs !== "" && (vsRes.unknown || (vsHist.data !== null && vsHist.data.bars.length === 0 && !vsHist.loading));
  const overlay = opt.vs !== "" && vsShown !== null && vsShown.length > 0 && !vsUnknown;

  const series = useMemo<ChartSeries[]>(() => {
    if (shown.length === 0) return [];
    if (overlay && vsShown) {
      return [
        { label: listing.symbol, points: rebase(shown), tone: "primary" },
        { label: opt.vs, points: rebase(vsShown), tone: "secondary", dashed: true },
      ];
    }
    const out: ChartSeries[] = [{ label: listing.symbol, points: shown.map((b) => ({ date: b.date, value: b.close })), tone: "primary" }];
    if (opt.ma) {
      const n = Number(opt.ma);
      const avg = sma(shown.map((b) => b.close), n);
      out.push({
        label: `SMA ${n}`,
        points: shown.flatMap((b, i) => {
          const v = avg[i];
          return v === null || v === undefined ? [] : [{ date: b.date, value: v }];
        }),
        tone: "muted",
      });
    }
    if (!overlay && opt.ind === "VWAP") {
      const vwapPts = rollingVwap(shown, 20);
      if (vwapPts.length > 0) out.push({ label: "VWAP 20", points: vwapPts, tone: "secondary", dashed: true });
    }
    if (!overlay && opt.ind === "BB") {
      const bb = bollingerBands(shown, 20, 2);
      if (bb.middle.length > 0) out.push({ label: "BB Mid 20", points: bb.middle, tone: "muted", dashed: true });
    }
    return out;
  }, [shown, overlay, vsShown, listing.symbol, opt.vs, opt.ma, opt.ind]);

  const bands = useMemo<ChartBand[]>(() => {
    if (overlay || opt.ind !== "BB" || shown.length < 20) return [];
    const bb = bollingerBands(shown, 20, 2);
    return bb.upper.length > 0 ? [{ label: "BB (20,2)", upper: bb.upper, lower: bb.lower }] : [];
  }, [overlay, opt.ind, shown]);

  const hLines = useMemo<ChartHorizontalLine[]>(() => {
    if (overlay || opt.target === null) return [];
    return [{ value: opt.target, label: "Target", tone: "up" }];
  }, [overlay, opt.target]);

  const lowerPanel = useMemo(() => {
    if (overlay || !opt.ind || shown.length === 0) return null;
    if (opt.ind === "RSI") {
      const pts = rsi(shown, 14);
      if (pts.length === 0) return null;
      return {
        title: "RSI (14)",
        series: [{ label: "RSI 14", points: pts, tone: "primary" as const }],
        hLines: [
          { value: 70, label: "OB 70", tone: "down" as const },
          { value: 30, label: "OS 30", tone: "up" as const },
        ],
        fmt: (n: number) => n.toFixed(1),
      };
    }
    if (opt.ind === "MACD") {
      const pts = macd(shown, 12, 26, 9);
      if (pts.length === 0) return null;
      return {
        title: "MACD (12, 26, 9)",
        series: [
          { label: "MACD", points: pts.map((p) => ({ date: p.date, value: p.macd })), tone: "primary" as const },
          { label: "Signal", points: pts.map((p) => ({ date: p.date, value: p.signal })), tone: "secondary" as const, dashed: true },
        ],
        hLines: [{ value: 0, label: "0", tone: "muted" as const }],
        fmt: (n: number) => n.toFixed(2),
      };
    }
    if (opt.ind === "DD") {
      const pts = drawdownPct(shown);
      if (pts.length === 0) return null;
      return {
        title: "Drawdown from peak (%)",
        series: [{ label: "Drawdown %", points: pts, tone: "secondary" as const }],
        hLines: [{ value: 0, label: "Peak", tone: "muted" as const }],
        fmt: (n: number) => `${n.toFixed(1)}%`,
      };
    }
    return null;
  }, [overlay, opt.ind, shown]);

  const volume = useMemo(() => {
    if (overlay) return undefined;
    const v = shown.flatMap((b) => (b.volume !== null && b.volume > 0 ? [{ date: b.date, value: b.volume }] : []));
    return v.length > 0 ? v : undefined;
  }, [shown, overlay]);

  const markers = useMemo<ChartMarker[]>(() => {
    if (overlay || !listing.securityId || !trades.data || shown.length === 0) return [];
    const first = startOf(shown);
    const last = shown[shown.length - 1]?.date ?? "";
    const out: ChartMarker[] = [];
    for (const t of trades.data) {
      if (t.status !== "booked" || t.tradeDate < first || t.tradeDate > last) continue;
      const px = Number(t.price);
      if (!Number.isFinite(px)) continue;
      const value = converted.currency === "GBP" && listing.currency !== "GBP" ? gbp.value(px, t.tradeDate) : px;
      if (value === null) continue;
      const kind = t.side === "buy" || t.side === "cover" ? "buy" : "sell";
      out.push({
        date: t.tradeDate,
        value,
        kind,
        label: `${t.side} ${t.quantity} at ${t.price} on ${formatDay(t.tradeDate)}`,
      });
    }
    return out;
  }, [overlay, listing, trades.data, shown, converted.currency, gbp]);

  const stats = useMemo(() => rangeStats(shown), [shown]);
  const vsStats = useMemo(() => (vsShown ? rangeStats(vsShown) : null), [vsShown]);
  const source = hist.data?.source ?? null;

  useWindowStatus({
    source: source === "manual" ? "typed-in closes" : source === "twelvedata" ? "Twelve Data daily closes" : "provider",
    rows: shown.length,
    updatedAt: hist.data?.fetchedAt ?? null,
    stale: hist.data?.stale ?? false,
  });

  let body;
  if (hist.loading && !hist.data) body = <LoadingRows rows={8} />;
  else if (hist.error && !hist.data) body = <ErrorState message="Could not load the history." details={hist.error.message} onRetry={hist.reload} />;
  else if (shown.length === 0) body = <EmptyState>No price history for {listing.symbol} yet.</EmptyState>;
  else {
    const inGbp = converted.currency !== listing.currency ? ` (${converted.currency})` : "";
    const lead = overlay && vsStats ? ` ${listing.symbol} ${signedPct(stats?.changePct ?? 0)}, ${opt.vs} ${signedPct(vsStats.changePct)}, rebased to 100` : null;
    body = (
      <>
        <p className="sec-summary" data-testid="gp-summary">
          {stats
            ? lead
              ? `${opt.range}${lead}`
              : `${opt.range} ${signedPct(stats.changePct)}, high ${fmtPx(stats.high)}, low ${fmtPx(stats.low)}${inGbp}`
            : null}
        </p>
        <PriceChart
          series={series}
          {...(volume ? { volume } : {})}
          {...(markers.length > 0 ? { markers } : {})}
          {...(bands.length > 0 ? { bands } : {})}
          {...(hLines.length > 0 ? { horizontalLines: hLines } : {})}
          logScale={opt.scale === "log"}
          valueFormat={fmtPx}
          ariaLabel={`${listing.symbol} price chart, ${opt.range}`}
          height={lowerPanel ? 270 : 340}
        />
        {lowerPanel && (
          <div data-testid="gp-lower-panel">
            <p className="sec-note">{lowerPanel.title}</p>
            <PriceChart
              series={lowerPanel.series}
              horizontalLines={lowerPanel.hLines}
              valueFormat={lowerPanel.fmt}
              ariaLabel={`${listing.symbol} ${lowerPanel.title}`}
              height={150}
            />
          </div>
        )}
      </>
    );
  }

  const reason = hist.data ? reasonLine(hist.data) : null;
  const notices = [
    converted.notice,
    opt.vs !== "" && vsUnknown ? `No ticker ${opt.vs} to compare. Showing ${listing.symbol} alone.` : null,
    opt.vs !== "" && !vsUnknown && vsRes.error ? `Could not load ${opt.vs}.` : null,
    reason,
  ].filter((n): n is string => n !== null);

  return (
    <div className="page">
      <h2 className="page__subheading">{listing.symbol} {listing.exchange} price</h2>
      <div className="sec-controls">
        <div className="sec-group" role="group" aria-label="Range">
          {RANGES.map((r) => (
            <Button
              key={r}
              className={`${!hasCustomDates && r === opt.range ? "sec-on" : ""} ${available.get(r) ? "" : "sec-dim"}`.trim()}
              aria-pressed={!hasCustomDates && r === opt.range}
              onClick={() => setOptions(hasCustomDates ? { range: r, from: null, to: null } : { range: r })}
            >
              {r}
            </Button>
          ))}
        </div>
        <DateRangeInputs
          label="Dates"
          ariaLabelPrefix="Chart"
          from={opt.from || (shown[0]?.date ?? "")}
          to={opt.to || (shown[shown.length - 1]?.date ?? "")}
          active={hasCustomDates}
          max={today}
          onChange={(from, to) => setOptions({ from: from || null, to: to || null })}
          onClear={() => setOptions({ from: null, to: null })}
        />
        <div className="sec-group" role="group" aria-label="Bar size">
          <span className="sec-group__label">Bar</span>
          {BARS.map((b) => (
            <Button key={b} className={b === opt.bar ? "sec-on" : ""} aria-pressed={b === opt.bar} onClick={() => setOptions({ bar: b })}>
              {b}
            </Button>
          ))}
        </div>
        <div className="sec-group" role="group" aria-label="Average">
          <span className="sec-group__label">MA</span>
          <Button className={opt.ma === null ? "sec-on" : ""} aria-pressed={opt.ma === null} onClick={() => setOptions({ ma: null })}>
            Off
          </Button>
          {MAS.map((m) => (
            <Button key={m} className={m === opt.ma ? "sec-on" : ""} aria-pressed={m === opt.ma} onClick={() => setOptions({ ma: m })}>
              {m}
            </Button>
          ))}
        </div>
        <div className="sec-group" role="group" aria-label="Indicator">
          <span className="sec-group__label">Ind</span>
          <Button className={opt.ind === null ? "sec-on" : ""} aria-pressed={opt.ind === null} onClick={() => setOptions({ ind: null })}>
            Off
          </Button>
          {INDS.map((k) => (
            <Button key={k} className={k === opt.ind ? "sec-on" : ""} aria-pressed={k === opt.ind} onClick={() => setOptions({ ind: k })}>
              {k}
            </Button>
          ))}
        </div>
        <div className="sec-group" role="group" aria-label="Scale">
          <Button className={opt.scale === "linear" ? "sec-on" : ""} aria-pressed={opt.scale === "linear"} onClick={() => setOptions({ scale: null })}>
            Lin
          </Button>
          <Button className={opt.scale === "log" ? "sec-on" : ""} aria-pressed={opt.scale === "log"} onClick={() => setOptions({ scale: "log" })}>
            Log
          </Button>
        </div>
        <div className="sec-group" role="group" aria-label="Currency">
          <Button className={!opt.gbp ? "sec-on" : ""} aria-pressed={!opt.gbp} onClick={() => setOptions({ ccy: null })}>
            Local
          </Button>
          <Button className={opt.gbp ? "sec-on" : ""} aria-pressed={opt.gbp} onClick={() => setOptions({ ccy: "GBP" })}>
            GBP
          </Button>
        </div>
      </div>
      {body}
      {notices.map((n) => (
        <p key={n} className="sec-note">{n}</p>
      ))}
      <p className="sec-note">
        {source === "manual" ? "Typed-in closes only." : "Daily closes from Twelve Data, adjusted for splits, not dividends."}
      </p>
    </div>
  );
}

export default function Graph({ ticker, options }: FeaturePageProps) {
  return (
    <ListingGate ticker={ticker} usage="SEC <SYMBOL> GP">
      {(listing) => <GraphBody listing={listing} options={options} />}
    </ListingGate>
  );
}
