import { useMemo } from "react";
import { useApi, usePortfolio, type Position, type QuotesResponse } from "@shared/api";
import { formatDay, formatMoney, formatQty } from "@shared/format";
import { DataTable, EmptyState, ErrorState, LoadingRows, useWindowStatus, type Column, type TotalsRow } from "@shared/ui";
import { projectDividendSchedule, type CorporateActionDto, type DividendScheduleRow } from "../corpMath";

export default function Dividends() {
  const { portfolio, error: pError, retry: pRetry } = usePortfolio();
  const { data: actionsResp, updatedAt, error: aError, reload: aReload } = useApi<{ actions: CorporateActionDto[] }>(
    "/api/corp/actions",
  );
  const { data: positions, error: posError, reload: posReload } = useApi<Position[]>(
    portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/positions` : null,
  );

  const positionsBySecurityId = useMemo(() => {
    const map: Record<string, { quantity: string }> = {};
    for (const p of positions ?? []) {
      map[p.securityId] = { quantity: p.quantity };
    }
    return map;
  }, [positions]);

  const fxQueryIds = useMemo(() => {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const a of actionsResp?.actions ?? []) {
      if (a.type !== "dividend") continue;
      const ccy = a.currency.toUpperCase();
      if (ccy === "GBP" || ccy === "GBX") continue;
      if (!positionsBySecurityId[a.securityId]) continue;
      if (seen.has(a.securityId)) continue;
      seen.add(a.securityId);
      ids.push(a.securityId);
    }
    return ids.slice(0, 100);
  }, [actionsResp, positionsBySecurityId]);

  const { data: quotes } = useApi<QuotesResponse>(
    fxQueryIds.length > 0 ? `/api/market/quotes?ids=${encodeURIComponent(fxQueryIds.join(","))}&base=GBP` : null,
  );

  const fxToGbp = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [ccy, rateObj] of Object.entries(quotes?.fx ?? {})) {
      const n = Number(rateObj.rate);
      if (Number.isFinite(n) && n > 0) out[ccy.toUpperCase()] = n;
    }
    return out;
  }, [quotes]);

  const schedule = useMemo(
    () => projectDividendSchedule(actionsResp?.actions ?? [], positionsBySecurityId, fxToGbp),
    [actionsResp, positionsBySecurityId, fxToGbp],
  );

  const unpricedCount = useMemo(
    () => schedule.rows.filter((r) => r.amountGbp === null).length,
    [schedule.rows],
  );

  const maxMonthlyGbp = useMemo(
    () => Math.max(0, ...schedule.monthlyTotalsGbp.map((m) => m.amountGbp)),
    [schedule.monthlyTotalsGbp],
  );

  useWindowStatus({
    source: "corp-div",
    rows: actionsResp && positions ? schedule.rows.length : null,
    updatedAt,
  });

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={pRetry} />;
  if (aError && !actionsResp) {
    return <ErrorState message="Could not load corporate actions." details={aError.message} onRetry={aReload} />;
  }
  if (posError && !positions) {
    return <ErrorState message="Could not load positions." details={posError.message} onRetry={posReload} />;
  }
  if (!portfolio || !actionsResp || !positions) return <LoadingRows rows={5} />;

  const columns: Column<DividendScheduleRow>[] = [
    {
      key: "effectiveDate",
      header: "Effective",
      render: (r) => formatDay(r.effectiveDate),
      sortValue: (r) => r.effectiveDate,
      csvValue: (r) => r.effectiveDate,
    },
    {
      key: "symbol",
      header: "Symbol",
      render: (r) => (
        <span>
          <strong>{r.symbol}</strong> <span className="rs-muted">{r.exchange}</span>
        </span>
      ),
      sortValue: (r) => r.symbol,
      csvValue: (r) => `${r.symbol} ${r.exchange}`,
    },
    {
      key: "name",
      header: "Security",
      render: (r) => r.name,
      sortValue: (r) => r.name,
      csvValue: (r) => r.name,
    },
    {
      key: "quantity",
      header: "Shares",
      numeric: true,
      render: (r) => formatQty(r.quantity),
      sortValue: (r) => r.quantity,
      csvValue: (r) => r.quantity,
    },
    {
      key: "perShare",
      header: "Per share",
      numeric: true,
      render: (r) => formatMoney(r.perShare, r.currency),
      sortValue: (r) => r.perShare,
      csvValue: (r) => r.perShare,
    },
    {
      key: "amountNative",
      header: "Gross (native)",
      numeric: true,
      render: (r) => formatMoney(r.amountNative, r.currency),
      sortValue: (r) => r.amountNative,
      csvValue: (r) => r.amountNative,
    },
    {
      key: "fxRate",
      header: "FX to GBP",
      numeric: true,
      render: (r) => (r.fxRate === null ? "—" : r.fxRate.toFixed(4)),
      sortValue: (r) => r.fxRate,
      csvValue: (r) => r.fxRate,
    },
    {
      key: "amountGbp",
      header: "Projected GBP",
      numeric: true,
      render: (r) => (r.amountGbp === null ? "—" : formatMoney(r.amountGbp, "GBP")),
      sortValue: (r) => r.amountGbp,
      csvValue: (r) => r.amountGbp,
    },
  ];

  const totals: TotalsRow[] = [
    {
      key: "total",
      cells: {
        effectiveDate: "Total",
        amountGbp: formatMoney(schedule.totalAnnualGbp, "GBP"),
      },
      accent: ["amountGbp"],
    },
  ];

  return (
    <div className="page">
      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Projected annual</span>
          <span className="rs-cell__value">{formatMoney(schedule.totalAnnualGbp, "GBP")}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Payments</span>
          <span className="rs-cell__value">{schedule.rows.length}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Months</span>
          <span className="rs-cell__value">{schedule.monthlyTotalsGbp.length}</span>
        </div>
        {unpricedCount > 0 && (
          <div className="rs-cell">
            <span className="rs-cell__label">Missing FX</span>
            <span className="rs-cell__value">{unpricedCount}</span>
          </div>
        )}
      </div>

      {schedule.monthlyTotalsGbp.length > 0 && (
        <div className="rs-card">
          <h2 className="rs-card__title">Monthly GBP totals</h2>
          {schedule.monthlyTotalsGbp.map((m) => {
            const pct = maxMonthlyGbp > 0 ? Math.max(2, (m.amountGbp / maxMonthlyGbp) * 100) : 0;
            return (
              <div key={m.month} className="ui-form-row">
                <span className="ui-form-row__label">{m.month}</span>
                <div className="rs-actions">
                  <div className="rs-bar" style={{ flex: 1 }}>
                    <div className="rs-bar__fill rs-bar__fill--up" style={{ width: `${pct.toFixed(1)}%` }} />
                  </div>
                  <span style={{ minWidth: 96, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                    {formatMoney(m.amountGbp, "GBP")}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {unpricedCount > 0 && (
        <p className="rs-note">
          {unpricedCount} payment{unpricedCount === 1 ? "" : "s"} had no live FX rate to GBP and {unpricedCount === 1 ? "is" : "are"} excluded from GBP totals.
        </p>
      )}

      <h2 className="page__subheading">Projected dividend schedule</h2>
      {schedule.rows.length === 0 ? (
        <EmptyState>No dividend actions match currently held positive positions.</EmptyState>
      ) : (
        <DataTable
          label="Projected dividend schedule"
          columns={columns}
          rows={schedule.rows}
          rowKey={(r) => r.actionId}
          initialSort={{ key: "effectiveDate", dir: "asc" }}
          totals={totals}
          exportCsv="corp-dividends"
        />
      )}
    </div>
  );
}
