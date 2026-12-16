import { useMemo, useState } from "react";
import { api, errorText, priceKeyOf, useApi, usePortfolio, type Position } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import { useHistory, useListing, usePrices } from "@shared/market";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import type { HedgeScenario } from "../types";
import { alignReturns, dailyReturns, regressReturns } from "../math";

const BENCHMARKS = ["SPY", "QQQ", "IWM", "SMH", "XLK", "XLF", "XLE", "XLV", "TLT"] as const;
const WINDOWS = [60, 126, 252] as const;
const SHOCKS = [-0.3, -0.2, -0.1, -0.05, 0.05, 0.1, 0.2] as const;

const fmtMoney = (n: number) =>
  `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-GB", { maximumFractionDigits: 0 })}`;

function TickerHedge({ ticker, options }: { ticker: string; options: Record<string, string> }) {
  const bench = (options["bench"] ?? "SPY").trim().toUpperCase();
  const days = WINDOWS.find((w) => String(w) === options["days"]) ?? 252;
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const [notionalStr, setNotionalStr] = useState(options["notional"] ?? "100000");
  const [customBench, setCustomBench] = useState(bench);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const assetListing = useListing(ticker);
  const benchListing = useListing(bench);
  const assetHist = useHistory(assetListing.listing?.listingId ?? null);
  const benchHist = useHistory(benchListing.listing?.listingId ?? null);

  const priceKeys = useMemo(() => {
    const keys: string[] = [];
    if (assetListing.listing) keys.push(priceKeyOf(assetListing.listing));
    if (benchListing.listing) keys.push(priceKeyOf(benchListing.listing));
    return keys;
  }, [assetListing.listing, benchListing.listing]);
  const prices = usePrices(priceKeys);

  const scenarios = useApi<{ scenarios: HedgeScenario[] }>(`/api/hedge/scenarios?ticker=${encodeURIComponent(ticker)}`);

  const stats = useMemo(() => {
    const aBars = assetHist.data?.bars ?? [];
    const bBars = benchHist.data?.bars ?? [];
    if (aBars.length < 10 || bBars.length < 10) return null;
    const aligned = alignReturns(dailyReturns(aBars), dailyReturns(bBars), days);
    return regressReturns(aligned.x, aligned.y);
  }, [assetHist.data, benchHist.data, days]);

  useWindowStatus({
    source: `Hedge regression vs ${bench} (${days}d)`,
    rows: stats?.n ?? null,
    updatedAt: assetHist.data?.fetchedAt ?? null,
    stale: false,
  });

  const notional = Math.max(0, Number(notionalStr) || 0);
  const benchSpot = benchListing.listing
    ? Number(prices.quotes[priceKeyOf(benchListing.listing)]?.price ?? benchHist.data?.bars.at(-1)?.close ?? 0)
    : 0;
  const hedgeNotional = stats ? notional * stats.beta : 0;
  const hedgeShares = benchSpot > 0 ? hedgeNotional / benchSpot : null;

  const saveScenario = async () => {
    if (!stats) return;
    setMsg(null);
    try {
      await api.post("/api/hedge/scenarios", {
        ticker,
        name: `${ticker} vs ${bench} (${days}d beta ${stats.beta.toFixed(2)})`,
        kind: "beta_etf",
        hedgeSymbol: bench,
        notional: notional || 100000,
        hedgeRatio: Number(stats.beta.toFixed(4)),
        params: { days, corr: stats.corr, r2: stats.r2, efficiency: stats.efficiency },
        note: note.trim() || null,
      });
      setNote("");
      setMsg({ kind: "success", text: "Saved hedge scenario for the team." });
      scenarios.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const stressRows = stats
    ? SHOCKS.map((shock) => {
        const expectedAsset = shock * stats.beta;
        const unhedged = notional * expectedAsset;
        const hedgePnl = -hedgeNotional * shock;
        const hedged = unhedged + hedgePnl;
        return { shock, expectedAsset, unhedged, hedgePnl, hedged };
      })
    : [];

  const stressCols: Column<(typeof stressRows)[number]>[] = [
    { key: "shock", header: `${bench} Move`, numeric: true, render: (r) => `${(r.shock * 100).toFixed(0)}%` },
    { key: "exp", header: `Implied ${ticker}`, numeric: true, render: (r) => `${(r.expectedAsset * 100).toFixed(1)}%` },
    {
      key: "unh",
      header: "Unhedged P&L",
      numeric: true,
      render: (r) => <span className={r.unhedged >= 0 ? "rs-up" : "rs-down"}>{fmtMoney(r.unhedged)}</span>,
    },
    {
      key: "hdg",
      header: `${bench} Short P&L`,
      numeric: true,
      render: (r) => <span className={r.hedgePnl >= 0 ? "rs-up" : "rs-down"}>{fmtMoney(r.hedgePnl)}</span>,
    },
    { key: "net", header: "Net Beta-Hedged", numeric: true, render: (r) => fmtMoney(r.hedged) },
  ];

  const loading = assetListing.loading || benchListing.loading || assetHist.loading || benchHist.loading;

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Hedge Sizing — {ticker} vs {bench}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("CORR")}>Correlation Matrix</Button>
          <Button onClick={() => setSubpage("PAYOFF")}>Put / Collar Payoff</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Benchmark">
          <span className="rs-group__label">Hedge ETF</span>
          {BENCHMARKS.map((b) => (
            <Button key={b} className={bench === b ? "rs-on" : ""} onClick={() => { setCustomBench(b); setOptions({ bench: b }); }}>
              {b}
            </Button>
          ))}
        </div>
        <div className="rs-group" role="group" aria-label="Window">
          <span className="rs-group__label">Window</span>
          {WINDOWS.map((w) => (
            <Button key={w} className={days === w ? "rs-on" : ""} onClick={() => setOptions({ days: String(w) })}>
              {w}d
            </Button>
          ))}
        </div>
      </div>

      <form
        className="rs-controls"
        onSubmit={(e) => {
          e.preventDefault();
          if (customBench.trim()) setOptions({ bench: customBench.trim().toUpperCase() });
        }}
      >
        <TextField label="Custom hedge ticker" value={customBench} onChange={setCustomBench} maxLength={12} />
        <NumberField label="Position notional ($)" value={notionalStr} onChange={setNotionalStr} />
        <Button type="submit">Apply</Button>
      </form>

      {loading && !stats ? (
        <LoadingRows rows={6} />
      ) : !stats ? (
        <EmptyState>
          Not enough overlapping daily history between {ticker} and {bench}. Ensure your Twelve Data key is configured in Settings.
        </EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Beta ({days}d)</span>
              <span className="rs-cell__value">{stats.beta.toFixed(2)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Correlation (R)</span>
              <span className="rs-cell__value">{stats.corr.toFixed(2)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">R² (Variance Expl.)</span>
              <span className="rs-cell__value">{(stats.r2 * 100).toFixed(1)}%</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">{ticker} Ann. Vol</span>
              <span className="rs-cell__value">{(stats.assetVol * 100).toFixed(1)}%</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Hedged Resid. Vol</span>
              <span className="rs-cell__value">{(stats.hedgedVol * 100).toFixed(1)}%</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Vol Reduction</span>
              <span className="rs-cell__value">{(stats.efficiency * 100).toFixed(1)}%</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Short {bench} Notional</span>
              <span className="rs-cell__value">{fmtMoney(hedgeNotional)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Est. {bench} Shares</span>
              <span className="rs-cell__value">{hedgeShares !== null ? `${Math.round(hedgeShares)} sh` : "n/a"}</span>
            </div>
          </div>

          <p className="rs-note">
            Based on {stats.n} common trading days. Residual (idiosyncratic) annualised risk remains {(stats.hedgedVol * 100).toFixed(1)}% — use PAYOFF for tail-risk puts/collars.
          </p>

          <DataTable label="Beta shock stress test" columns={stressCols} rows={stressRows} rowKey={(r) => String(r.shock)} />

          <div className="rs-card">
            <h3 className="rs-card__title">Save hedge scenario to team book</h3>
            <div className="ui-form">
              <TextField label="Note" value={note} onChange={setNote} placeholder="e.g. Hedge semiconductor beta ahead of CPI" />
              <div className="rs-actions">
                <Button primary onClick={() => void saveScenario()}>Save scenario</Button>
              </div>
              {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
            </div>
          </div>
        </>
      )}

      <SavedScenariosList rows={scenarios.data?.scenarios ?? []} onReload={scenarios.reload} />
    </div>
  );
}

function SavedScenariosList({ rows, onReload }: { rows: HedgeScenario[]; onReload: () => void }) {
  if (rows.length === 0) return null;
  const cols: Column<HedgeScenario>[] = [
    { key: "t", header: "Target", render: (s) => s.ticker ?? "BOOK" },
    { key: "k", header: "Type", render: (s) => <span className="rs-tag rs-tag--accent">{s.kind.toUpperCase()}</span> },
    { key: "n", header: "Scenario", render: (s) => <strong>{s.name}</strong> },
    { key: "h", header: "Hedge", render: (s) => s.hedgeSymbol },
    { key: "not", header: "Notional", numeric: true, render: (s) => fmtMoney(s.notional) },
    { key: "rat", header: "Ratio", numeric: true, render: (s) => `${s.hedgeRatio.toFixed(2)}x` },
    { key: "note", header: "Note", render: (s) => s.note ?? <span className="rs-muted">—</span> },
    { key: "by", header: "Saved", render: (s) => `${s.createdBy} · ${formatDay(s.createdAt.slice(0, 10))}` },
    {
      key: "del",
      header: "",
      render: (s) => (
        <Button
          onClick={async () => {
            await api.delete(`/api/hedge/scenarios/${encodeURIComponent(s.scenarioId)}`);
            onReload();
          }}
        >
          Remove
        </Button>
      ),
    },
  ];
  return (
    <div className="rs-card">
      <h3 className="rs-card__title">Saved team hedge scenarios ({rows.length})</h3>
      <DataTable label="Saved hedge scenarios" columns={cols} rows={rows} rowKey={(s) => s.scenarioId} />
    </div>
  );
}

function BookHedge() {
  const pf = usePortfolio();
  const posPath = pf.portfolio ? `/api/portfolio/${encodeURIComponent(pf.portfolio.portfolioId)}/positions` : null;
  const pos = useApi<Position[]>(posPath);
  const scenarios = useApi<{ scenarios: HedgeScenario[] }>("/api/hedge/scenarios");
  const setSubpage = useSetSubpage();

  const openPositions = useMemo(() => (pos.data ?? []).filter((p) => Number(p.quantity) !== 0), [pos.data]);
  const priceKeys = useMemo(() => openPositions.map((p) => p.securityId), [openPositions]);
  const prices = usePrices(priceKeys);

  useWindowStatus({
    source: "Book positions + saved hedge scenarios",
    rows: openPositions.length,
    updatedAt: null,
    stale: false,
  });

  if (pf.loading || (pos.loading && !pos.data)) return <LoadingRows rows={6} />;
  if (pf.error) return <ErrorState message="Could not load portfolio." details={pf.error.message} onRetry={pf.retry} />;

  let grossLong = 0;
  let grossShort = 0;
  const rows = openPositions.map((p) => {
    const qty = Number(p.quantity);
    const px = Number(prices.quotes[p.securityId]?.price ?? p.avgCost);
    const mv = qty * px;
    if (mv >= 0) grossLong += mv;
    else grossShort += Math.abs(mv);
    return { ...p, px, mv };
  });
  const net = grossLong - grossShort;

  const cols: Column<(typeof rows)[number]>[] = [
    { key: "sym", header: "Symbol", render: (r) => <strong>{r.symbol}</strong> },
    { key: "ex", header: "Exchange", render: (r) => r.exchange },
    { key: "qty", header: "Qty", numeric: true, render: (r) => r.quantity },
    { key: "px", header: "Price", numeric: true, render: (r) => `${r.px.toFixed(2)} ${r.currency}` },
    { key: "mv", header: "Local Notional", numeric: true, render: (r) => fmtMoney(r.mv) },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Book Hedge Overview</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("CORR")}>Correlation Matrix</Button>
          <Button onClick={() => setSubpage("PAYOFF")}>Option Payoff Modeler</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Open Names</span>
          <span className="rs-cell__value">{rows.length}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Gross Long (local)</span>
          <span className="rs-cell__value">{fmtMoney(grossLong)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Gross Short (local)</span>
          <span className="rs-cell__value">{fmtMoney(grossShort)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Net Exposure</span>
          <span className="rs-cell__value">{fmtMoney(net)}</span>
        </div>
      </div>

      <p className="rs-note">
        Type <code>HEDGE &lt;TICKER&gt;</code> (e.g. <code>HEDGE NVDA bench=SMH</code>) to compute rolling beta, hedge shares, and stress scenarios against any ETF or pair.
      </p>

      {rows.length === 0 ? (
        <EmptyState>No open positions in the book. Type HEDGE &lt;TICKER&gt; to analyse any ticker.</EmptyState>
      ) : (
        <DataTable label="Book exposures" columns={cols} rows={rows} rowKey={(r) => r.securityId} />
      )}

      <SavedScenariosList rows={scenarios.data?.scenarios ?? []} onReload={scenarios.reload} />
    </div>
  );
}

export default function Overview({ ticker, options }: FeaturePageProps) {
  return ticker ? <TickerHedge ticker={ticker} options={options} /> : <BookHedge />;
}
