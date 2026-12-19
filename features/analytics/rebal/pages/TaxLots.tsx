import { useMemo } from "react";
import { useApi, usePortfolio, type Trade } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay, todayUk } from "@shared/format";
import { usePrices } from "@shared/market";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { buildTaxLots } from "../rebalMath";
import type { LotMethod, TaxLot, TradeInput, WashSaleFlag } from "../types";

const METHODS: LotMethod[] = ["FIFO", "LIFO", "HIFO"];

const fmtMoney = (n: number, signed = false): string => {
  const sign = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  return `${sign}${Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export default function TaxLots({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const rawMethod = (options["method"] ?? "FIFO").toUpperCase();
  const method: LotMethod = METHODS.includes(rawMethod as LotMethod) ? (rawMethod as LotMethod) : "FIFO";

  const { portfolio, error: pError, retry } = usePortfolio();
  const tradesPath = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades?limit=500` : null;
  const tradesRes = useApi<Trade[]>(tradesPath);

  const uniqueSecIds = useMemo(() => {
    const ids = new Set<string>();
    for (const t of tradesRes.data ?? []) ids.add(t.securityId);
    return [...ids];
  }, [tradesRes.data]);
  const prices = usePrices(uniqueSecIds);

  const { lots, realisedSummary, washSales, washSymbols, totalUnrealised } = useMemo(() => {
    const tradeInputs: TradeInput[] = (tradesRes.data ?? []).map((t) => ({
      tradeId: t.tradeId,
      symbol: t.symbol,
      currency: t.currency,
      side: t.side,
      quantity: Number(t.quantity),
      price: Number(t.price),
      fees: Number(t.fees),
      tradeDate: t.tradeDate,
      status: t.status,
    }));

    const livePrices: Record<string, number> = {};
    for (const t of tradesRes.data ?? []) {
      const q = prices.quotes[t.securityId];
      if (q && Number.isFinite(Number(q.price))) {
        livePrices[t.symbol.toUpperCase()] = Number(q.price);
      }
    }

    const res = buildTaxLots(tradeInputs, method, livePrices, todayUk());
    const wsSyms = new Set(res.washSales.map((w) => w.symbol));
    const uSum = res.lots.reduce((acc, l) => acc + l.unrealisedPnl, 0);
    return {
      ...res,
      washSymbols: wsSyms,
      totalUnrealised: uSum,
    };
  }, [tradesRes.data, prices.quotes, method]);

  useWindowStatus({
    source: `Tax lots · ${method}`,
    rows: lots.length,
    updatedAt: tradesRes.updatedAt,
    stale: false,
  });

  const lotCols: Column<TaxLot>[] = [
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (l) => l.symbol,
      render: (l) => (
        <button type="button" className="rs-link" onClick={() => setActiveTicker(l.symbol)}>
          <strong>{l.symbol}</strong>
        </button>
      ),
    },
    { key: "date", header: "Acquired", sortValue: (l) => l.acquireDate, render: (l) => formatDay(l.acquireDate) },
    {
      key: "qty",
      header: "Qty Open",
      numeric: true,
      sortValue: (l) => l.remainingQty,
      render: (l) => l.remainingQty.toLocaleString("en-GB", { maximumFractionDigits: 4 }),
    },
    {
      key: "cost",
      header: "Cost / Sh",
      numeric: true,
      sortValue: (l) => l.costBasisPerShare,
      render: (l) => fmtMoney(l.costBasisPerShare),
    },
    {
      key: "px",
      header: "Live Px",
      numeric: true,
      sortValue: (l) => l.currentPrice,
      render: (l) => fmtMoney(l.currentPrice),
    },
    {
      key: "mv",
      header: "Mkt Value",
      numeric: true,
      sortValue: (l) => l.marketValue,
      render: (l) => fmtMoney(l.marketValue),
    },
    {
      key: "upnl",
      header: "Unrealised",
      numeric: true,
      sortValue: (l) => l.unrealisedPnl,
      render: (l) => (
        <span className={l.unrealisedPnl > 0 ? "rs-up" : l.unrealisedPnl < 0 ? "rs-down" : "rs-muted"}>
          {fmtMoney(l.unrealisedPnl, true)}
        </span>
      ),
    },
    { key: "days", header: "Days", numeric: true, sortValue: (l) => l.holdingDays, render: (l) => String(l.holdingDays) },
    {
      key: "term",
      header: "Term",
      sortValue: (l) => l.term,
      render: (l) => (
        <span className={`rs-tag ${l.term === "long" ? "rs-tag--up" : "rs-tag--accent"}`}>
          {l.term === "long" ? "Long" : "Short"}
        </span>
      ),
    },
    {
      key: "wash",
      header: "Flags",
      csvValue: (l) => (washSymbols.has(l.symbol) ? "WASH SALE" : ""),
      render: (l) =>
        washSymbols.has(l.symbol) ? (
          <span className="rs-tag rs-tag--down">Wash sale</span>
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
  ];

  const washCols: Column<WashSaleFlag>[] = [
    { key: "symbol", header: "Ticker", sortValue: (w) => w.symbol, render: (w) => <strong>{w.symbol}</strong> },
    { key: "sellDate", header: "Loss Sale", sortValue: (w) => w.sellDate, render: (w) => formatDay(w.sellDate) },
    { key: "buyDate", header: "Replacement Buy", sortValue: (w) => w.buyDate, render: (w) => formatDay(w.buyDate) },
    { key: "apart", header: "Days Apart", numeric: true, sortValue: (w) => w.daysApart, render: (w) => String(w.daysApart) },
    {
      key: "loss",
      header: "Loss Flagged",
      numeric: true,
      sortValue: (w) => w.lossAmount,
      render: (w) => <span className="rs-down">{fmtMoney(-w.lossAmount)}</span>,
    },
  ];

  if (pError) {
    return <ErrorState message="Could not load portfolio." details={pError.message} onRetry={retry} />;
  }

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Tax Lots — {method}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Drift</Button>
          <Button onClick={() => setSubpage("OPT")}>Optimizer</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Lot accounting method">
          <span className="rs-group__label">Method</span>
          {METHODS.map((m) => (
            <Button key={m} className={method === m ? "rs-on" : ""} onClick={() => setOptions({ method: m })}>
              {m}
            </Button>
          ))}
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Open Lots</span>
          <span className="rs-cell__value">{lots.length}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Short-Term Realised</span>
          <span className={`rs-cell__value ${realisedSummary.shortTerm > 0 ? "rs-up" : realisedSummary.shortTerm < 0 ? "rs-down" : ""}`}>
            {fmtMoney(realisedSummary.shortTerm, true)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Long-Term Realised</span>
          <span className={`rs-cell__value ${realisedSummary.longTerm > 0 ? "rs-up" : realisedSummary.longTerm < 0 ? "rs-down" : ""}`}>
            {fmtMoney(realisedSummary.longTerm, true)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Unrealised P&L</span>
          <span className={`rs-cell__value ${totalUnrealised > 0 ? "rs-up" : totalUnrealised < 0 ? "rs-down" : ""}`}>
            {fmtMoney(totalUnrealised, true)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Wash-Sale Flags</span>
          <span className={`rs-cell__value ${washSales.length > 0 ? "rs-down" : ""}`}>{washSales.length}</span>
        </div>
      </div>

      {washSales.length > 0 && (
        <FormMessage kind="error">
          {`${washSales.length} potential wash-sale event${washSales.length === 1 ? "" : "s"} detected (loss sale within 30 days of a buy in the same symbol).`}
        </FormMessage>
      )}

      {tradesRes.loading && !tradesRes.data ? (
        <LoadingRows rows={6} />
      ) : tradesRes.error && !tradesRes.data ? (
        <ErrorState message="Could not load trades." details={tradesRes.error.message} onRetry={tradesRes.reload} />
      ) : lots.length === 0 ? (
        <EmptyState>No open tax lots. Book a buy trade with TRADE to populate lots.</EmptyState>
      ) : (
        <DataTable
          label="Open tax lots"
          columns={lotCols}
          rows={lots}
          rowKey={(l) => l.lotId}
          initialSort={{ key: "date", dir: "asc" }}
          exportCsv={`rebal-tax-lots-${method.toLowerCase()}`}
        />
      )}

      {washSales.length > 0 && (
        <div className="rs-card">
          <h3 className="rs-card__title">Wash-Sale Alerts (30-Day Window)</h3>
          <DataTable
            label="Wash-sale alerts"
            columns={washCols}
            rows={washSales}
            rowKey={(w) => `${w.sellTradeId}:${w.buyTradeId}`}
            exportCsv="rebal-wash-sales"
          />
        </div>
      )}
    </div>
  );
}
