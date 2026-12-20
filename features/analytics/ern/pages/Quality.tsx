import { useEffect, useMemo, useState } from "react";
import { api, priceKeyOf, type FundamentalsResponse, type Listing } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { fetchCboeQuote, usePrices } from "@shared/market";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
  type XySeries,
} from "@shared/ui";
import { computeQualityScorecard } from "../ernMath";
import type { PiotroskiSignal } from "../types";
import { NotesPanel } from "./NotesPanel";

function fmtRatio(v: number | null, digits = 2, suffix = ""): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  return `${v.toFixed(digits)}${suffix}`;
}

const QUAL_PERIODS = [
  { key: "3Y", n: 3 },
  { key: "5Y", n: 5 },
  { key: "10Y", n: 10 },
  { key: "ALL", n: Infinity },
] as const;
type QualPeriodKey = (typeof QUAL_PERIODS)[number]["key"];

export default function Quality({ ticker }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();
  const symbol = ticker?.trim().toUpperCase() ?? null;

  const [listing, setListing] = useState<Listing | null>(null);
  const [fa, setFa] = useState<FundamentalsResponse | null>(null);
  const [qualPeriod, setQualPeriod] = useState<QualPeriodKey>("ALL");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!symbol) {
      setListing(null);
      setFa(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(symbol)}`)
      .then(async (listings) => {
        const hit = listings[0] ?? null;
        if (cancelled) return;
        setListing(hit);
        if (!hit) {
          setFa(null);
          setLoading(false);
          return;
        }
        const fundamentals = await api
          .get<FundamentalsResponse>(`/api/fundamentals/${encodeURIComponent(hit.listingId)}`)
          .catch(() => null);
        if (cancelled) return;
        setFa(fundamentals);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Could not load fundamentals.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, reloadTick]);

  const priceKeys = useMemo(() => (listing ? [priceKeyOf(listing)] : []), [listing]);
  const prices = usePrices(priceKeys);
  const tdPx = useMemo(() => {
    if (!listing) return null;
    const q = prices.quotes[priceKeyOf(listing)];
    const n = q ? Number(q.price) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [listing, prices.quotes]);

  const [cboePrice, setCboePrice] = useState<number | null>(null);
  useEffect(() => {
    if (!symbol || tdPx !== null) {
      setCboePrice(null);
      return;
    }
    let cancelled = false;
    fetchCboeQuote(symbol)
      .then((q) => {
        if (!cancelled) setCboePrice(q && q.price > 0 ? q.price : null);
      })
      .catch(() => {
        if (!cancelled) setCboePrice(null);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, tdPx]);

  const marketCap = useMemo(() => {
    if (!listing || !fa) return null;
    const px = tdPx ?? cboePrice;
    const lastAnnual = fa.annual.at(-1);
    const shares = fa.sharesOutstanding?.value ?? lastAnnual?.values.dilutedShares ?? null;
    if (px === null || !(px > 0) || shares === null || !(shares > 0)) return null;
    return px * shares;
  }, [listing, fa, tdPx, cboePrice]);

  const scorecard = useMemo(() => computeQualityScorecard(fa, marketCap), [fa, marketCap]);

  const annualSlice = useMemo(() => {
    if (!fa || fa.annual.length === 0) return [];
    const limit = QUAL_PERIODS.find((p) => p.key === qualPeriod)?.n ?? Infinity;
    return Number.isFinite(limit) ? fa.annual.slice(-limit) : fa.annual;
  }, [fa, qualPeriod]);

  const cashFlowSeries: XySeries[] = useMemo(() => {
    if (annualSlice.length === 0) return [];
    const niPts = annualSlice
      .map((p, i) => (typeof p.values.netIncome === "number" ? { x: i, y: p.values.netIncome / 1e9, label: p.label } : null))
      .filter((x): x is { x: number; y: number; label: string } => x !== null);
    const cfoPts = annualSlice
      .map((p, i) =>
        typeof p.values.operatingCashFlow === "number"
          ? { x: i, y: p.values.operatingCashFlow / 1e9, label: p.label }
          : null,
      )
      .filter((x): x is { x: number; y: number; label: string } => x !== null);
    const out: XySeries[] = [];
    if (cfoPts.length > 0) out.push({ label: "Operating CF ($B)", points: cfoPts, tone: "up", dots: true });
    if (niPts.length > 0) out.push({ label: "Net Income ($B)", points: niPts, tone: "primary", dots: true });
    return out;
  }, [annualSlice]);

  const xTicks = useMemo(
    () => annualSlice.map((p, i) => ({ x: i, label: p.label })),
    [annualSlice],
  );

  useWindowStatus({
    source: symbol ? "SEC EDGAR fundamentals + live quote" : "Earnings forensics",
    rows: scorecard.piotroski.signals.length,
    updatedAt: fa?.builtAt ?? null,
    stale: fa?.stale ?? false,
  });

  const cols: Column<PiotroskiSignal>[] = [
    { key: "sig", header: "Signal", sortValue: (s) => s.label, render: (s) => <strong>{s.label}</strong> },
    {
      key: "status",
      header: "Result",
      sortValue: (s) => (s.passed === true ? 1 : s.passed === false ? 0 : -1),
      csvValue: (s) => (s.passed === true ? "PASS" : s.passed === false ? "FAIL" : "N/A"),
      render: (s) =>
        s.passed === true ? (
          <span className="rs-tag rs-tag--up">PASS</span>
        ) : s.passed === false ? (
          <span className="rs-tag rs-tag--down">FAIL</span>
        ) : (
          <span className="rs-tag">N/A</span>
        ),
    },
    { key: "detail", header: "Detail", sortValue: (s) => s.detail, render: (s) => s.detail },
  ];

  const altmanClass =
    scorecard.altmanZone === "safe"
      ? "rs-up"
      : scorecard.altmanZone === "distress"
        ? "rs-down"
        : "";
  const beneishClass = scorecard.beneish?.flag === "elevated" ? "rs-down" : scorecard.beneish ? "rs-up" : "";

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Forensic Quality Scorecard{symbol ? ` — ${symbol}` : ""}</h2>
          <span className="rs-head__sub">
            {scorecard.periodLabel
              ? `${scorecard.periodLabel}${scorecard.prevPeriodLabel ? ` vs ${scorecard.prevPeriodLabel}` : ""}`
              : "Piotroski F-Score, Altman Z-Score, Beneish M-Score, accruals, and dilution."}
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>History</Button>
          <Button onClick={() => setSubpage("CAL")}>Calendar</Button>
        </div>
      </div>

      {!symbol ? (
        <div className="rs-card">
          <div className="rs-controls">
            <span className="rs-group__label">Quick load</span>
            {["NVDA", "AAPL", "MSFT", "AMZN", "META"].map((sym) => (
              <Button key={sym} onClick={() => setActiveTicker(sym)}>
                {sym}
              </Button>
            ))}
          </div>
          <EmptyState>Select a US filer ticker (for example ERN NVDA QUAL) to compute the forensic quality scorecard.</EmptyState>
        </div>
      ) : loading ? (
        <LoadingRows rows={6} />
      ) : error ? (
        <ErrorState message="Could not load fundamentals." details={error} onRetry={() => setReloadTick((n) => n + 1)} />
      ) : !fa || fa.annual.length === 0 ? (
        <EmptyState>No annual SEC EDGAR fundamentals available for {symbol}.</EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Piotroski F-Score</span>
              <span className={`rs-cell__value ${scorecard.piotroski.total >= 6 ? "rs-up" : scorecard.piotroski.total <= 3 ? "rs-down" : ""}`}>
                {scorecard.piotroski.total} / {scorecard.piotroski.maxAvailable}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Altman Z-Score{scorecard.altmanIsProxy ? " (proxy)" : ""}</span>
              <span className={`rs-cell__value ${altmanClass}`}>
                {scorecard.altmanZ !== null ? `${scorecard.altmanZ.toFixed(2)} (${scorecard.altmanZone?.toUpperCase()})` : "n/a"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Beneish M-Score</span>
              <span className={`rs-cell__value ${beneishClass}`}>
                {scorecard.beneish
                  ? `${scorecard.beneish.mScore.toFixed(2)} (${scorecard.beneish.flag === "elevated" ? "ELEVATED" : "LOW"})`
                  : "n/a"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Sloan Accrual</span>
              <span className="rs-cell__value">{fmtRatio(scorecard.sloanAccrual !== null ? scorecard.sloanAccrual * 100 : null, 2, "%")}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">FCF / Net Income</span>
              <span className="rs-cell__value">{fmtRatio(scorecard.fcfToNetIncome, 2, "x")}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Net Dilution YoY</span>
              <span className={`rs-cell__value ${scorecard.netShareDilutionPct !== null && scorecard.netShareDilutionPct > 0 ? "rs-down" : scorecard.netShareDilutionPct !== null ? "rs-up" : ""}`}>
                {scorecard.netShareDilutionPct !== null
                  ? `${scorecard.netShareDilutionPct >= 0 ? "+" : ""}${scorecard.netShareDilutionPct.toFixed(2)}%`
                  : "n/a"}
              </span>
            </div>
          </div>

          <DataTable
            label={`${symbol} Piotroski 9-signal breakdown`}
            columns={cols}
            rows={scorecard.piotroski.signals}
            rowKey={(s) => s.key}
            exportCsv={`ern-quality-${symbol.toLowerCase()}`}
          />

          {scorecard.altmanIsProxy && (
            <p className="rs-note">
              Note: SEC EDGAR summary omits working capital and retained earnings, so Altman Z uses cash and book equity as proxies. Beneish M uses neutral defaults for omitted line items.
            </p>
          )}

          {cashFlowSeries.length > 0 && (
            <div className="rs-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
                <h3 className="rs-card__title" style={{ margin: 0 }}>Cash Conversion: Operating Cash Flow vs Net Income ($B · {qualPeriod})</h3>
                <div className="rs-group" role="group" aria-label="Cash conversion period">
                  {QUAL_PERIODS.map((p) => (
                    <Button key={p.key} className={qualPeriod === p.key ? "rs-on" : ""} onClick={() => setQualPeriod(p.key)}>
                      {p.key}
                    </Button>
                  ))}
                </div>
              </div>
              <XyChart
                series={cashFlowSeries}
                height={220}
                xTicks={xTicks}
                yFormat={(y) => `$${y.toFixed(1)}B`}
                zeroLine
                ariaLabel={`${symbol} operating cash flow versus net income (${qualPeriod})`}
              />
            </div>
          )}

          <NotesPanel symbol={symbol} defaultPeriod={scorecard.periodLabel ?? ""} />
        </>
      )}
    </div>
  );
}
