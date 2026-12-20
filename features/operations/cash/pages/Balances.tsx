import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useApi, usePortfolio, type Position, type Trade } from "@shared/api";
import { formatMoney, formatPct } from "@shared/format";
import { usePrices } from "@shared/market";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useOpenCommand,
  useSetSubpage,
  useWindowStatus,
  type Column,
  type TotalsRow,
} from "@shared/ui";
import { aggregateCashBalances, isCashPosition, type CashBalanceRow } from "../cashMath";
import "../cash.css";

const BUCKET_LABEL: Record<CashBalanceRow["bucket"], string> = {
  free: "FREE",
  short_proceeds: "SHORT",
  foreign_cash: "FX CASH",
};

const pnlClass = (n: number | null) =>
  n === null || Math.abs(n) < 1e-9 ? "rs-muted" : n > 0 ? "rs-up" : "rs-down";

const fmtSignedMoney = (n: number, ccy: string): string => {
  if (Math.abs(n) < 0.005) return formatMoney(0, ccy);
  const formatted = formatMoney(n, ccy);
  return n > 0 ? `+${formatted}` : formatted;
};

export default function Balances({ options }: FeaturePageProps) {
  const { portfolio, error: pError, retry } = usePortfolio();
  const openCommand = useOpenCommand();
  const setSubpage = useSetSubpage();

  const pid = portfolio?.portfolioId ?? null;
  const baseCcy = (portfolio?.baseCurrency ?? "GBP").toUpperCase();
  const startingCapital = portfolio?.startingCapital ?? "10000";

  const posRes = useApi<Position[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/positions?all=1` : null);
  const trRes = useApi<Trade[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/trades?limit=200` : null);

  const openPosRaw = useMemo(() => (posRes.data ?? []).filter((p) => Number(p.quantity) !== 0), [posRes.data]);
  const priceIds = useMemo(() => openPosRaw.map((p) => p.securityId), [openPosRaw]);
  const prices = usePrices(priceIds);

  const initialCcy = (options["ccy"] ?? "").trim().toUpperCase() || "ALL";
  const [ccyFilter, setCcyFilter] = useState<string>(initialCcy);

  const summary = useMemo(
    () =>
      aggregateCashBalances({
        startingCapital,
        baseCurrency: baseCcy,
        positions: posRes.data ?? [],
        trades: trRes.data ?? [],
        quotes: prices.quotes,
        fx: prices.fx,
      }),
    [startingCapital, baseCcy, posRes.data, trRes.data, prices.quotes, prices.fx],
  );

  const filteredRows = useMemo(() => {
    if (ccyFilter === "ALL") return summary.rows;
    return summary.rows.filter((r) => r.currency.toUpperCase() === ccyFilter);
  }, [summary.rows, ccyFilter]);

  const cashCount = useMemo(() => (posRes.data ?? []).filter(isCashPosition).length, [posRes.data]);
  const stale = useMemo(() => Object.values(prices.fx).some((r) => r.stale), [prices.fx]);

  useWindowStatus({
    source: `Cash ledger${cashCount > 0 ? ` · ${cashCount} FX` : ""}`,
    rows: filteredRows.length,
    updatedAt: prices.fetchedAt ?? posRes.updatedAt ?? trRes.updatedAt,
    stale,
  });

  const columns: Column<CashBalanceRow>[] = useMemo(
    () => [
      {
        key: "account",
        header: "Account",
        sortValue: (r) => r.account,
        render: (r) => <strong>{r.account}</strong>,
      },
      {
        key: "bucket",
        header: "Type",
        sortValue: (r) => (r.isNegative && r.isForeign ? "deficit" : r.bucket),
        render: (r) =>
          r.isNegative && r.isForeign ? (
            <span className="rs-tag rs-tag--down">DEFICIT</span>
          ) : (
            <span className={`rs-tag ${r.bucket === "free" ? "rs-tag--accent" : ""}`}>{BUCKET_LABEL[r.bucket]}</span>
          ),
      },
      {
        key: "currency",
        header: "Ccy",
        sortValue: (r) => r.currency,
        render: (r) => r.currency,
      },
      {
        key: "balanceLocal",
        header: "Balance (Local)",
        numeric: true,
        sortValue: (r) => r.balanceLocal,
        render: (r) => (
          <span className={r.isNegative ? "rs-down" : "cash-mono"}>
            {formatMoney(r.balanceLocal, r.currency)}
          </span>
        ),
      },
      {
        key: "fxToBase",
        header: `FX (→${baseCcy})`,
        numeric: true,
        sortValue: (r) => r.fxToBase,
        render: (r) => (
          <span title={`Source: ${r.fxSource}${r.fxToBase > 0 ? ` · 1 ${baseCcy} = ${(1 / r.fxToBase).toFixed(4)} ${r.currency}` : ""}`}>
            {r.fxToBase.toFixed(4)}
          </span>
        ),
      },
      {
        key: "valueBase",
        header: `Value (${baseCcy})`,
        numeric: true,
        sortValue: (r) => r.valueBase,
        render: (r) => (
          <span className={r.isNegative ? "rs-down" : "cash-mono"}>
            {formatMoney(r.valueBase, baseCcy)}
          </span>
        ),
      },
      {
        key: "weightCashPct",
        header: "% Cash",
        numeric: true,
        sortValue: (r) => r.weightCashPct,
        render: (r) => formatPct(r.weightCashPct),
      },
      {
        key: "weightNavPct",
        header: "% NAV",
        numeric: true,
        sortValue: (r) => r.weightNavPct,
        render: (r) => formatPct(r.weightNavPct),
      },
      {
        key: "fxPnlBase",
        header: `FX P&L (${baseCcy})`,
        numeric: true,
        sortValue: (r) => r.fxPnlBase,
        render: (r) =>
          r.fxPnlBase === null ? (
            <span className="rs-muted">–</span>
          ) : (
            <span className={pnlClass(r.fxPnlBase)}>{fmtSignedMoney(r.fxPnlBase, baseCcy)}</span>
          ),
      },
      {
        key: "action",
        header: "Action",
        render: (r) =>
          r.isNegative && r.isForeign ? (
            <Button onClick={() => setSubpage("SWEEP")}>Sweep</Button>
          ) : r.isForeign ? (
            <Button onClick={() => openCommand("TRADE", { subpage: "FX", options: { ccy: r.currency } })}>FX</Button>
          ) : null,
      },
    ],
    [baseCcy, openCommand, setSubpage],
  );

  const totals: TotalsRow[] = useMemo(() => {
    const sumBase = filteredRows.reduce((acc, r) => acc + r.valueBase, 0);
    const sumPctNav = Math.abs(summary.totalNavBase) > 1e-9 ? (sumBase / summary.totalNavBase) * 100 : 0;
    const sumPctCash = Math.abs(summary.totalCashBase) > 1e-9 ? (sumBase / summary.totalCashBase) * 100 : 0;
    return [
      {
        key: "total-cash",
        cells: {
          account: ccyFilter === "ALL" ? "Total Cash" : `Total (${ccyFilter})`,
          valueBase: formatMoney(sumBase, baseCcy),
          weightCashPct: formatPct(sumPctCash),
          weightNavPct: formatPct(sumPctNav),
        },
        accent: ["valueBase"],
      },
    ];
  }, [filteredRows, summary.totalCashBase, summary.totalNavBase, baseCcy, ccyFilter]);

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (posRes.error && !posRes.data) return <ErrorState message="Could not load positions." details={posRes.error.message} onRetry={posRes.reload} />;
  if (trRes.error && !trRes.data) return <ErrorState message="Could not load trades." details={trRes.error.message} onRetry={trRes.reload} />;
  if (!portfolio || !posRes.data || !trRes.data) return <LoadingRows />;

  const barDenom =
    Math.max(0, summary.freeCashBase) +
    Math.max(0, summary.shortProceedsBase) +
    Math.max(0, summary.positiveForeignCashBase) || 1;
  const barPct = (v: number) => `${Math.max(0, (v / barDenom) * 100).toFixed(1)}%`;
  const negativeFxCount = summary.rows.filter((r) => r.isForeign && r.isNegative).length;

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Cash Balances — {portfolio.name}</h2>
          <div className="rs-head__sub">
            Base {baseCcy} · NAV {formatMoney(summary.totalNavBase, baseCcy)}
            {negativeFxCount > 0 ? ` · ${negativeFxCount} negative FX leg${negativeFxCount === 1 ? "" : "s"}` : ""}
          </div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("SETTLE")}>Settlement</Button>
          <Button primary={negativeFxCount > 0} onClick={() => setSubpage("SWEEP")}>
            FX Sweep{negativeFxCount > 0 ? ` (${negativeFxCount})` : ""}
          </Button>
          <Button onClick={() => openCommand("TRADE", { subpage: "FX" })}>Trade FX</Button>
          <Button onClick={() => openCommand("PORT")}>Portfolio</Button>
        </div>
      </div>

      <div className="rs-strip" data-testid="cash-kpi-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Total Cash ({baseCcy})</span>
          <span className="rs-cell__value">{formatMoney(summary.totalCashBase, baseCcy)}</span>
          <span className="rs-muted" style={{ fontSize: 10 }}>{formatPct(summary.totalCashPctNav)} NAV</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Free Cash</span>
          <span className={`rs-cell__value ${summary.freeCashBase < 0 ? "rs-down" : ""}`}>
            {formatMoney(summary.freeCashBase, baseCcy)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Short Proceeds</span>
          <span className="rs-cell__value">{formatMoney(summary.shortProceedsBase, baseCcy)}</span>
          <span className="rs-muted" style={{ fontSize: 10 }}>segregated</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Foreign Cash</span>
          <span className={`rs-cell__value ${summary.foreignCashBase < 0 ? "rs-down" : ""}`}>
            {formatMoney(summary.foreignCashBase, baseCcy)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Gross Buffer</span>
          <span className="rs-cell__value">{formatMoney(summary.grossBufferBase, baseCcy)}</span>
          <span className="rs-muted" style={{ fontSize: 10 }}>{formatPct(summary.grossBufferPctNav)} NAV</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Net Buffer</span>
          <span className={`rs-cell__value ${summary.netBufferBase < 0 ? "rs-down" : ""}`}>
            {formatMoney(summary.netBufferBase, baseCcy)}
          </span>
          <span className="rs-muted" style={{ fontSize: 10 }}>{formatPct(summary.netBufferPctNav)} NAV</span>
        </div>
      </div>

      <div className="rs-card">
        <div className="cash-detail-head">
          <h3 className="rs-card__title" style={{ margin: 0 }}>Cash Composition</h3>
          <div className="rs-group" role="group" aria-label="Currency filter">
            <span className="rs-group__label">Ccy</span>
            <Button className={ccyFilter === "ALL" ? "rs-on" : ""} onClick={() => setCcyFilter("ALL")}>ALL</Button>
            {summary.currencies.map((ccy) => (
              <Button key={ccy} className={ccyFilter === ccy ? "rs-on" : ""} onClick={() => setCcyFilter(ccy)}>
                {ccy}
              </Button>
            ))}
          </div>
        </div>
        <div className="cash-bar" role="img" aria-label="Cash breakdown bar">
          <div
            className="cash-bar__seg--free"
            style={{ width: barPct(summary.freeCashBase) }}
            title={`Free Cash: ${formatMoney(summary.freeCashBase, baseCcy)}`}
          />
          <div
            className="cash-bar__seg--short"
            style={{ width: barPct(summary.shortProceedsBase) }}
            title={`Short Proceeds: ${formatMoney(summary.shortProceedsBase, baseCcy)}`}
          />
          <div
            className="cash-bar__seg--fx"
            style={{ width: barPct(summary.positiveForeignCashBase) }}
            title={`Positive Foreign Cash: ${formatMoney(summary.positiveForeignCashBase, baseCcy)}`}
          />
        </div>
        <div className="cash-legend">
          <span className="cash-legend__item">
            <span className="cash-legend__swatch cash-bar__seg--free" />
            Free {formatMoney(summary.freeCashBase, baseCcy)}
          </span>
          <span className="cash-legend__item">
            <span className="cash-legend__swatch cash-bar__seg--short" />
            Short proceeds {formatMoney(summary.shortProceedsBase, baseCcy)}
          </span>
          <span className="cash-legend__item">
            <span className="cash-legend__swatch cash-bar__seg--fx" />
            FX cash {formatMoney(summary.positiveForeignCashBase, baseCcy)}
          </span>
          {summary.negativeForeignCashBase < -1e-6 && (
            <span className="rs-down">
              FX overdraft {formatMoney(summary.negativeForeignCashBase, baseCcy)}
            </span>
          )}
        </div>
      </div>

      {filteredRows.length === 0 ? (
        <EmptyState>No cash rows match currency {ccyFilter}. Select ALL to view every account.</EmptyState>
      ) : (
        <DataTable
          label="Cash balances"
          columns={columns}
          rows={filteredRows}
          rowKey={(r) => r.key}
          totals={totals}
          exportCsv="cash-balances"
        />
      )}
    </div>
  );
}
