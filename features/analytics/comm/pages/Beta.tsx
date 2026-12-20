import { useEffect, useMemo, useState } from "react";
import { api, useApi, usePortfolio, type Bar, type HistoryResponse, type Trade } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { usePrices } from "@shared/market";
import { evaluatePortfolio, type ValuatedPosition } from "@shared/portfolio/valuation";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  BETA_FACTORS,
  aggregatePortfolioCommodityExposure,
  computeCommodityBetas,
  fetchCommoditySeries,
  type BetaFactorSymbol,
  type HoldingCommodityBeta,
} from "../commData";
import "../comm.css";

const MIC_TO_SUFFIX: Record<string, string> = {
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

function toYahooEquitySymbol(pos: ValuatedPosition): string {
  const sym = pos.symbol.trim().toUpperCase();
  const mic = pos.exchange.trim().toUpperCase();
  const suffix = MIC_TO_SUFFIX[mic];
  if (suffix && !sym.endsWith(suffix)) return `${sym}${suffix}`;
  if (["XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"].includes(mic)) return sym.replace(/\./g, "-");
  return sym;
}

interface BetaRow {
  securityId: string;
  symbol: string;
  name: string;
  weightNavPct: number;
  beta: HoldingCommodityBeta | null;
}

function fmtBeta(v: number | undefined | null) {
  if (v === undefined || v === null || !Number.isFinite(v)) return <span className="rs-muted">—</span>;
  const cls = Math.abs(v) < 0.05 ? "rs-muted" : v > 0 ? "rs-up" : "rs-down";
  return <span className={cls}>{`${v >= 0 ? "+" : ""}${v.toFixed(2)}`}</span>;
}

export default function Beta({ ticker }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const port = usePortfolio();
  const [showUni, setShowUni] = useState(false);

  const tradesPath = port.portfolio
    ? `/api/portfolio/${encodeURIComponent(port.portfolio.portfolioId)}/trades?limit=500`
    : null;
  const tradesRes = useApi<Trade[]>(tradesPath);

  const securityIds = useMemo(() => {
    const ids = new Set<string>();
    for (const t of tradesRes.data ?? []) ids.add(t.securityId);
    return [...ids];
  }, [tradesRes.data]);

  const prices = usePrices(securityIds);

  const valuation = useMemo(
    () =>
      evaluatePortfolio({
        startingCapital: port.portfolio?.startingCapital ?? "10000",
        baseCurrency: port.portfolio?.baseCurrency ?? "GBP",
        trades: tradesRes.data ?? [],
        quotes: prices.quotes,
        fx: prices.fx,
      }),
    [port.portfolio?.startingCapital, port.portfolio?.baseCurrency, tradesRes.data, prices.quotes, prices.fx],
  );

  const positionsKey = valuation.openPositions.map((p) => p.securityId).sort().join(",");
  const [factorBars, setFactorBars] = useState<Record<BetaFactorSymbol, Bar[]>>({
    "CL=F": [],
    "GC=F": [],
    "HG=F": [],
  });
  const [holdingBars, setHoldingBars] = useState<Record<string, Bar[]>>({});
  const [loadingHist, setLoadingHist] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoadingHist(true);

    const loadFactors = Promise.allSettled(
      BETA_FACTORS.map(async (f) => ({ sym: f.symbol, parsed: await fetchCommoditySeries(f.symbol, "2y") })),
    );

    const loadHoldings = Promise.allSettled(
      valuation.openPositions.map(async (pos) => {
        // Try local market history endpoint first; fallback to Yahoo chart via platform bridge.
        try {
          const hist = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(pos.securityId)}`);
          if (hist.bars && hist.bars.length >= 20) return { id: pos.securityId, bars: hist.bars };
        } catch {
          // Fall through to direct Yahoo chart fetch.
        }
        const y = await fetchCommoditySeries(toYahooEquitySymbol(pos), "2y").catch(() => null);
        return { id: pos.securityId, bars: y?.bars ?? [] };
      }),
    );

    Promise.all([loadFactors, loadHoldings]).then(([fRes, hRes]) => {
      if (!alive) return;
      const nextFactors: Record<BetaFactorSymbol, Bar[]> = { "CL=F": [], "GC=F": [], "HG=F": [] };
      for (const r of fRes) {
        if (r.status === "fulfilled" && r.value.parsed) nextFactors[r.value.sym] = r.value.parsed.bars;
      }
      const nextHoldings: Record<string, Bar[]> = {};
      for (const r of hRes) {
        if (r.status === "fulfilled") nextHoldings[r.value.id] = r.value.bars;
      }
      setFactorBars(nextFactors);
      setHoldingBars(nextHoldings);
      setUpdatedAt(new Date().toISOString());
      setLoadingHist(false);
    });

    return () => {
      alive = false;
    };
  }, [positionsKey, reloadTick]);

  const rows: BetaRow[] = useMemo(
    () =>
      valuation.openPositions.map((pos) => ({
        securityId: pos.securityId,
        symbol: pos.symbol,
        name: pos.name,
        weightNavPct: pos.weightNavPct,
        beta: holdingBars[pos.securityId] ? computeCommodityBetas(holdingBars[pos.securityId]!, factorBars) : null,
      })),
    [valuation.openPositions, holdingBars, factorBars],
  );

  const summary = useMemo(() => aggregatePortfolioCommodityExposure(rows), [rows]);

  useWindowStatus({
    source: port.portfolio ? `Commodity Betas (${port.portfolio.name})` : "Commodity Betas",
    rows: rows.length,
    updatedAt,
  });

  if (port.error) return <ErrorState message="Could not load portfolio." details={port.error.message} onRetry={port.retry} />;
  if (tradesRes.error) return <ErrorState message="Could not load portfolio trades." details={tradesRes.error.message} onRetry={tradesRes.reload} />;

  const highlightSym = ticker ? ticker.trim().toUpperCase() : null;

  const columns: Column<BetaRow>[] = [
    {
      key: "sym",
      header: "Symbol",
      sortValue: (r) => r.symbol,
      render: (r) => (
        <span className={highlightSym && r.symbol.toUpperCase() === highlightSym ? "rs-tag rs-tag--accent" : ""}>
          <strong>{r.symbol}</strong>
        </span>
      ),
    },
    { key: "name", header: "Name", sortValue: (r) => r.name, render: (r) => r.name },
    {
      key: "wt",
      header: "Weight %",
      numeric: true,
      sortValue: (r) => r.weightNavPct,
      render: (r) => `${r.weightNavPct >= 0 ? "+" : ""}${r.weightNavPct.toFixed(1)}%`,
    },
    { key: "n", header: "Obs", numeric: true, sortValue: (r) => r.beta?.n ?? 0, render: (r) => (r.beta ? r.beta.n : "—") },
    {
      key: "r2",
      header: "Multi R²",
      numeric: true,
      sortValue: (r) => r.beta?.r2 ?? null,
      render: (r) => (r.beta ? `${(r.beta.r2 * 100).toFixed(1)}%` : <span className="rs-muted">—</span>),
    },
    {
      key: "wti",
      header: showUni ? "WTI β (Uni)" : "WTI β (CL=F)",
      numeric: true,
      sortValue: (r) => (showUni ? r.beta?.factors["CL=F"].uniBeta : r.beta?.factors["CL=F"].beta) ?? null,
      render: (r) => fmtBeta(showUni ? r.beta?.factors["CL=F"].uniBeta : r.beta?.factors["CL=F"].beta),
    },
    ...(showUni
      ? [
          {
            key: "wtiR2",
            header: "WTI R²",
            numeric: true,
            sortValue: (r: BetaRow) => r.beta?.factors["CL=F"].uniR2 ?? null,
            render: (r: BetaRow) => (r.beta ? `${(r.beta.factors["CL=F"].uniR2 * 100).toFixed(1)}%` : "—"),
          },
        ]
      : []),
    {
      key: "gc",
      header: showUni ? "Gold β (Uni)" : "Gold β (GC=F)",
      numeric: true,
      sortValue: (r) => (showUni ? r.beta?.factors["GC=F"].uniBeta : r.beta?.factors["GC=F"].beta) ?? null,
      render: (r) => fmtBeta(showUni ? r.beta?.factors["GC=F"].uniBeta : r.beta?.factors["GC=F"].beta),
    },
    ...(showUni
      ? [
          {
            key: "gcR2",
            header: "Gold R²",
            numeric: true,
            sortValue: (r: BetaRow) => r.beta?.factors["GC=F"].uniR2 ?? null,
            render: (r: BetaRow) => (r.beta ? `${(r.beta.factors["GC=F"].uniR2 * 100).toFixed(1)}%` : "—"),
          },
        ]
      : []),
    {
      key: "hg",
      header: showUni ? "Copper β (Uni)" : "Copper β (HG=F)",
      numeric: true,
      sortValue: (r) => (showUni ? r.beta?.factors["HG=F"].uniBeta : r.beta?.factors["HG=F"].beta) ?? null,
      render: (r) => fmtBeta(showUni ? r.beta?.factors["HG=F"].uniBeta : r.beta?.factors["HG=F"].beta),
    },
    ...(showUni
      ? [
          {
            key: "hgR2",
            header: "Copper R²",
            numeric: true,
            sortValue: (r: BetaRow) => r.beta?.factors["HG=F"].uniR2 ?? null,
            render: (r: BetaRow) => (r.beta ? `${(r.beta.factors["HG=F"].uniR2 * 100).toFixed(1)}%` : "—"),
          },
        ]
      : []),
    {
      key: "dom",
      header: "Dominant",
      sortValue: (r) => r.beta?.dominant ?? "",
      render: (r) =>
        r.beta?.dominant ? (
          <span className="rs-tag">{BETA_FACTORS.find((f) => f.symbol === r.beta!.dominant)?.label ?? r.beta.dominant}</span>
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Portfolio Commodity Betas (OLS)</h2>
          <span className="rs-head__sub">Holdings sensitivity &amp; R² to WTI (CL=F), Gold (GC=F), and Copper (HG=F) daily returns</span>
        </div>
        <div className="rs-actions">
          <Button className={!showUni ? "rs-on" : ""} onClick={() => setShowUni(false)}>
            Multivariate
          </Button>
          <Button className={showUni ? "rs-on" : ""} onClick={() => setShowUni(true)}>
            Univariate + R²
          </Button>
          <Button onClick={() => setReloadTick((n) => n + 1)}>Refresh</Button>
          <Button onClick={() => setSubpage("")}>Board</Button>
          <Button onClick={() => setSubpage("RATIOS")}>Ratios</Button>
        </div>
      </div>

      {port.loading || (tradesRes.loading && !tradesRes.data) || (loadingHist && rows.length === 0) ? (
        <LoadingRows rows={6} />
      ) : valuation.openPositions.length === 0 ? (
        <EmptyState>No open equity positions found. Book a trade with TRADE to analyse commodity betas.</EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Weighted WTI β (CL=F)</span>
              <span className="rs-cell__value">{fmtBeta(summary.weightedWtiBeta)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Weighted Gold β (GC=F)</span>
              <span className="rs-cell__value">{fmtBeta(summary.weightedGoldBeta)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Weighted Copper β (HG=F)</span>
              <span className="rs-cell__value">{fmtBeta(summary.weightedCopperBeta)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Weighted Avg R²</span>
              <span className="rs-cell__value">{`${(summary.avgR2 * 100).toFixed(1)}%`}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">NAV Coverage</span>
              <span className="rs-cell__value">
                {`${summary.coveredWeightPct.toFixed(1)}% (${summary.count}/${rows.length})`}
              </span>
            </div>
          </div>

          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => r.securityId}
            label="Portfolio commodity betas"
            exportCsv="comm-portfolio-betas"
            filterable
          />
        </>
      )}
    </div>
  );
}
