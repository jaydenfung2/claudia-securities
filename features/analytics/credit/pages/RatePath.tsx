import { useEffect, useMemo, useState } from "react";
import { formatDay } from "@shared/format";
import { openExternalUrl } from "@shared/platform";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  XyChart,
  useSetSubpage,
  useWindowStatus,
  type Column,
  type XySeries,
} from "@shared/ui";
import {
  FRONT_END_TENORS,
  fetchCentralBankRateMarkets,
  fetchFrontEndTreasury,
  type CentralBank,
  type RatePathMarket,
  type TreasuryFrontRow,
} from "../creditData";
import "../credit.css";

function fmtUsd(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "—";
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

const BANKS: readonly ("ALL" | CentralBank)[] = ["ALL", "Fed", "ECB", "BoE", "Other"];

export default function RatePath() {
  const setSubpage = useSetSubpage();
  const [treasury, setTreasury] = useState<TreasuryFrontRow[]>([]);
  const [markets, setMarkets] = useState<RatePathMarket[]>([]);
  const [bankFilter, setBankFilter] = useState<"ALL" | CentralBank>("ALL");
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.allSettled([fetchFrontEndTreasury(), fetchCentralBankRateMarkets()]).then(([tr, pm]) => {
      if (!alive) return;
      setTreasury(tr.status === "fulfilled" ? tr.value : []);
      setMarkets(pm.status === "fulfilled" ? pm.value : []);
      setUpdatedAt(new Date().toISOString());
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  const latest = treasury[0] ?? null;
  const monthAgo = treasury.length > 21 ? treasury[21]! : treasury.length > 1 ? treasury[treasury.length - 1]! : null;

  const curveSeries: XySeries[] = useMemo(() => {
    const out: XySeries[] = [];
    if (latest) {
      const pts = FRONT_END_TENORS.map((t) => ({ x: t.years, y: latest.rates[t.label] ?? NaN, label: t.label })).filter((p) =>
        Number.isFinite(p.y),
      );
      if (pts.length > 0) out.push({ label: `Latest (${formatDay(latest.date)})`, points: pts, tone: "primary", dots: true });
    }
    if (monthAgo && monthAgo.date !== latest?.date) {
      const pts = FRONT_END_TENORS.map((t) => ({ x: t.years, y: monthAgo.rates[t.label] ?? NaN, label: t.label })).filter((p) =>
        Number.isFinite(p.y),
      );
      if (pts.length > 0) {
        out.push({ label: `Prior (${formatDay(monthAgo.date)})`, points: pts, tone: "muted", dashed: true, dots: true });
      }
    }
    return out;
  }, [latest, monthAgo]);

  const filteredMarkets = useMemo(
    () => (bankFilter === "ALL" ? markets : markets.filter((m) => m.centralBank === bankFilter)),
    [markets, bankFilter],
  );

  const spread2s3m =
    latest?.rates["2Y"] !== undefined && latest?.rates["3M"] !== undefined
      ? (latest.rates["2Y"] - latest.rates["3M"]) * 100
      : null;

  useWindowStatus({
    source: `Central Bank Rate Path (${markets.length} markets)`,
    rows: filteredMarkets.length,
    updatedAt,
  });

  const columns: Column<RatePathMarket>[] = [
    {
      key: "bank",
      header: "Bank",
      sortValue: (m) => m.centralBank,
      render: (m) => (
        <span
          className={`cr-bank-badge ${
            m.centralBank === "Fed"
              ? "cr-bank-badge--fed"
              : m.centralBank === "ECB"
                ? "cr-bank-badge--ecb"
                : m.centralBank === "BoE"
                  ? "cr-bank-badge--boe"
                  : ""
          }`}
        >
          {m.centralBank}
        </span>
      ),
    },
    {
      key: "question",
      header: "Market Question",
      sortValue: (m) => m.question,
      render: (m) => (
        <button type="button" className="rs-link" onClick={() => void openExternalUrl(m.url)} title={`Open ${m.eventTitle} on Polymarket`}>
          {m.question}
        </button>
      ),
    },
    {
      key: "prob",
      header: "Implied Yes %",
      numeric: true,
      sortValue: (m) => m.yesProbPct ?? -1,
      render: (m) =>
        m.yesProbPct !== null ? (
          <div className="cr-prob-bar">
            <div className="cr-prob-bar__track">
              <div className="cr-prob-bar__fill" style={{ width: `${Math.max(0, Math.min(100, m.yesProbPct)).toFixed(1)}%` }} />
            </div>
            <span>{m.yesProbPct.toFixed(1)}%</span>
          </div>
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
    {
      key: "end",
      header: "Resolves",
      sortValue: (m) => m.endDate ?? "9999",
      render: (m) => (m.endDate ? formatDay(m.endDate) : <span className="rs-muted">—</span>),
    },
    {
      key: "v24",
      header: "24h Vol",
      numeric: true,
      sortValue: (m) => m.volume24h,
      render: (m) => fmtUsd(m.volume24h),
    },
    {
      key: "vol",
      header: "Total Vol",
      numeric: true,
      sortValue: (m) => m.volume,
      render: (m) => fmtUsd(m.volume),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Central Bank Rate Path</h2>
          <span className="rs-head__sub">US Treasury front-end curve (1M–2Y) paired with live Polymarket Fed / ECB / BoE decision odds</span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setReloadTick((n) => n + 1)}>Refresh</Button>
          <Button onClick={() => setSubpage("")}>Spreads</Button>
          <Button onClick={() => setSubpage("CALC")}>Bond Calc</Button>
        </div>
      </div>

      {loading && treasury.length === 0 && markets.length === 0 ? (
        <LoadingRows rows={6} />
      ) : (
        <>
          <div className="rs-card">
            <h3 className="rs-card__title">US Treasury Front-End Yields {latest ? `— ${formatDay(latest.date)}` : ""}</h3>
            {!latest ? (
              <EmptyState>US Treasury yield curve unavailable.</EmptyState>
            ) : (
              <>
                <div className="rs-strip">
                  {FRONT_END_TENORS.map((t) => {
                    const val = latest.rates[t.label];
                    const prev = monthAgo && monthAgo.date !== latest.date ? monthAgo.rates[t.label] : undefined;
                    const chgBps = val !== undefined && prev !== undefined ? (val - prev) * 100 : null;
                    return (
                      <div key={t.label} className="rs-cell">
                        <span className="rs-cell__label">UST {t.label}</span>
                        <span className="rs-cell__value">
                          {val !== undefined ? `${val.toFixed(2)}%` : "—"}
                          {chgBps !== null ? (
                            <span className={chgBps <= 0 ? "rs-up" : "rs-down"} style={{ marginLeft: 5, fontSize: 11 }}>
                              {`${chgBps >= 0 ? "+" : ""}${chgBps.toFixed(0)}bp`}
                            </span>
                          ) : null}
                        </span>
                      </div>
                    );
                  })}
                  <div className="rs-cell">
                    <span className="rs-cell__label">2Y − 3M Slope</span>
                    <span className={`rs-cell__value ${spread2s3m !== null ? (spread2s3m >= 0 ? "rs-up" : "rs-down") : ""}`}>
                      {spread2s3m !== null ? `${spread2s3m >= 0 ? "+" : ""}${spread2s3m.toFixed(0)} bps` : "—"}
                    </span>
                  </div>
                </div>
                <XyChart
                  series={curveSeries}
                  xTicks={FRONT_END_TENORS.map((t) => ({ x: t.years, label: t.label }))}
                  yFormat={(y) => `${y.toFixed(2)}%`}
                  xFormat={(x) => `${x.toFixed(2)}y`}
                  height={200}
                  ariaLabel="US Treasury front-end yield curve"
                />
              </>
            )}
          </div>

          <div className="rs-controls">
            <div className="rs-group">
              <span className="rs-group__label">Central Bank:</span>
              {BANKS.map((b) => (
                <Button key={b} className={bankFilter === b ? "rs-on" : ""} onClick={() => setBankFilter(b)}>
                  {b}
                </Button>
              ))}
            </div>
          </div>

          <DataTable
            columns={columns}
            rows={filteredMarkets}
            rowKey={(m) => m.marketId}
            label="Central bank rate decision markets"
            exportCsv="rate-path-markets"
            filterable
          />
        </>
      )}
    </div>
  );
}
