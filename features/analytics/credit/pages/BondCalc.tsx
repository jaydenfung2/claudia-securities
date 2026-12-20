import { useMemo, useState } from "react";
import {
  Button,
  DataTable,
  FormMessage,
  NumberField,
  Select,
  XyChart,
  useSetSubpage,
  useWindowStatus,
  type Column,
  type XySeries,
} from "@shared/ui";
import {
  bondAnalytics,
  priceFromYtm,
  spreadShiftTable,
  ytmFromPrice,
  type BondCashflow,
  type CouponFrequency,
  type SpreadShiftRow,
} from "../bondMath";
import "../credit.css";

type SolveMode = "ytm" | "price";

function fmtSigned(n: number, decimals = 2): string {
  const s = Math.abs(n).toFixed(decimals);
  return n < 0 ? `−${s}` : `+${s}`;
}

export default function BondCalc() {
  const setSubpage = useSetSubpage();
  const [faceStr, setFaceStr] = useState("100");
  const [couponStr, setCouponStr] = useState("5.00");
  const [maturityStr, setMaturityStr] = useState("10");
  const [freqStr, setFreqStr] = useState<string>("2");
  const [accruedStr, setAccruedStr] = useState("0");
  const [mode, setMode] = useState<SolveMode>("ytm");
  const [targetYtmStr, setTargetYtmStr] = useState("5.25");
  const [cleanPriceStr, setCleanPriceStr] = useState("98.08");

  const computed = useMemo(() => {
    const face = Number(faceStr);
    const couponRatePct = Number(couponStr);
    const maturityYears = Number(maturityStr);
    const frequency = Number(freqStr) as CouponFrequency;
    const accruedInterest = Number(accruedStr || "0");
    if (!Number.isFinite(face) || face <= 0) return { error: "Face value must be > 0." };
    if (!Number.isFinite(couponRatePct) || couponRatePct < 0) return { error: "Coupon % must be >= 0." };
    if (!Number.isFinite(maturityYears) || maturityYears <= 0) return { error: "Maturity (years) must be > 0." };
    if (frequency !== 1 && frequency !== 2 && frequency !== 4) return { error: "Frequency must be 1, 2, or 4." };
    if (!Number.isFinite(accruedInterest) || accruedInterest < 0) return { error: "Accrued interest must be >= 0." };

    const params = { face, couponRatePct, maturityYears, frequency, accruedInterest };
    try {
      const ytmPct =
        mode === "ytm"
          ? Number(targetYtmStr)
          : ytmFromPrice(params, Number(cleanPriceStr));
      if (!Number.isFinite(ytmPct)) return { error: "Enter a valid numeric yield or price." };
      const analytics = bondAnalytics(params, ytmPct);
      const shifts = spreadShiftTable(params, ytmPct);

      // Price-yield convexity curve vs linear duration tangent around current YTM.
      const curveExact = [];
      const curveDur = [];
      const minY = Math.max(-frequency * 95, ytmPct - 4);
      const maxY = ytmPct + 4;
      const steps = 32;
      for (let i = 0; i <= steps; i++) {
        const y = minY + ((maxY - minY) * i) / steps;
        const p = priceFromYtm(params, y).cleanPrice;
        const dy = (y - ytmPct) / 100;
        const pLin = analytics.cleanPrice - analytics.modifiedDuration * analytics.dirtyPrice * dy;
        curveExact.push({ x: y, y: p, label: `${y.toFixed(2)}%` });
        curveDur.push({ x: y, y: pLin, label: `${y.toFixed(2)}%` });
      }
      const chartSeries: XySeries[] = [
        { label: "Exact Price", points: curveExact, tone: "primary" },
        { label: "Duration Approx (Linear)", points: curveDur, tone: "muted", dashed: true },
      ];
      return { error: null, analytics, shifts, chartSeries };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "Invalid bond inputs." };
    }
  }, [faceStr, couponStr, maturityStr, freqStr, accruedStr, mode, targetYtmStr, cleanPriceStr]);

  useWindowStatus({
    source: "Bond Pricing Calculator",
    rows: computed.shifts?.length ?? 0,
  });

  const shiftColumns: Column<SpreadShiftRow>[] = [
    {
      key: "shift",
      header: "Yield Shift",
      numeric: true,
      render: (r) => <strong>{`${r.shiftBps >= 0 ? "+" : ""}${r.shiftBps} bps`}</strong>,
    },
    { key: "newY", header: "New YTM", numeric: true, render: (r) => `${r.newYtmPct.toFixed(2)}%` },
    { key: "newP", header: "Clean Price", numeric: true, render: (r) => r.newPrice.toFixed(4) },
    {
      key: "exact",
      header: "Exact P&L",
      numeric: true,
      render: (r) => <span className={r.exactPnl >= 0 ? "rs-up" : "rs-down"}>{fmtSigned(r.exactPnl, 4)}</span>,
    },
    {
      key: "exactPct",
      header: "Exact %",
      numeric: true,
      render: (r) => <span className={r.exactPnlPct >= 0 ? "rs-up" : "rs-down"}>{`${fmtSigned(r.exactPnlPct, 2)}%`}</span>,
    },
    { key: "dur", header: "Dur Approx", numeric: true, render: (r) => fmtSigned(r.durApproxPnl, 4) },
    { key: "durConv", header: "Dur+Conv", numeric: true, render: (r) => fmtSigned(r.durConvApproxPnl, 4) },
    {
      key: "convErr",
      header: "Convexity Gain",
      numeric: true,
      render: (r) => <span className={r.convError >= 0 ? "rs-up" : "rs-down"}>{fmtSigned(r.convError, 4)}</span>,
    },
  ];

  const cfColumns: Column<BondCashflow>[] = [
    { key: "p", header: "#", numeric: true, render: (c) => c.period },
    { key: "t", header: "Time (Y)", numeric: true, render: (c) => c.timeYears.toFixed(3) },
    { key: "cpn", header: "Coupon", numeric: true, render: (c) => c.coupon.toFixed(3) },
    { key: "prin", header: "Principal", numeric: true, render: (c) => c.principal.toFixed(2) },
    { key: "tot", header: "Total CF", numeric: true, render: (c) => c.total.toFixed(3) },
    { key: "pv", header: "PV", numeric: true, render: (c) => c.pv.toFixed(4) },
    { key: "w", header: "Weight %", numeric: true, render: (c) => `${(c.weight * 100).toFixed(2)}%` },
  ];

  const switchMode = (next: SolveMode) => {
    if (next === mode) return;
    if (computed.analytics) {
      if (next === "price") setCleanPriceStr(computed.analytics.cleanPrice.toFixed(4));
      else setTargetYtmStr(computed.analytics.ytmPct.toFixed(4));
    }
    setMode(next);
  };

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Bond Pricing Calculator</h2>
          <span className="rs-head__sub">Newton-Raphson YTM solver with bisection fallback, duration, convexity, DV01 &amp; shift P&amp;L</span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Spreads</Button>
          <Button onClick={() => setSubpage("PATH")}>Rate Path</Button>
        </div>
      </div>

      <div className="cr-calc-layout">
        <div className="cr-panel">
          <h3 className="cr-panel__title">Bond Parameters</h3>
          <div className="rs-group" style={{ marginBottom: 10 }}>
            <span className="rs-group__label">Solve from:</span>
            <Button className={mode === "ytm" ? "rs-on" : ""} onClick={() => switchMode("ytm")}>
              Target YTM
            </Button>
            <Button className={mode === "price" ? "rs-on" : ""} onClick={() => switchMode("price")}>
              Clean Price
            </Button>
          </div>
          <NumberField label="Face Value" value={faceStr} onChange={setFaceStr} />
          <NumberField label="Coupon (%)" value={couponStr} onChange={setCouponStr} />
          <NumberField label="Maturity (Years)" value={maturityStr} onChange={setMaturityStr} />
          <Select
            label="Coupon Frequency"
            value={freqStr}
            onChange={setFreqStr}
            options={[
              { value: "1", label: "Annual (1/yr)" },
              { value: "2", label: "Semi-Annual (2/yr)" },
              { value: "4", label: "Quarterly (4/yr)" },
            ]}
          />
          <NumberField label="Accrued Interest" value={accruedStr} onChange={setAccruedStr} />
          {mode === "ytm" ? (
            <NumberField label="Target YTM (%)" value={targetYtmStr} onChange={setTargetYtmStr} allowNegative />
          ) : (
            <NumberField label="Clean Price" value={cleanPriceStr} onChange={setCleanPriceStr} />
          )}
          {computed.error ? <FormMessage kind="error">{computed.error}</FormMessage> : null}
        </div>

        <div>
          {computed.analytics && computed.shifts && computed.chartSeries && (
            <>
              <div className="rs-strip">
                <div className="rs-cell">
                  <span className="rs-cell__label">Clean Price</span>
                  <span className="rs-cell__value">{computed.analytics.cleanPrice.toFixed(4)}</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Dirty Price</span>
                  <span className="rs-cell__value">{computed.analytics.dirtyPrice.toFixed(4)}</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">YTM</span>
                  <span className="rs-cell__value">{computed.analytics.ytmPct.toFixed(4)}%</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Current Yield</span>
                  <span className="rs-cell__value">{computed.analytics.currentYieldPct.toFixed(2)}%</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Macaulay Dur</span>
                  <span className="rs-cell__value">{computed.analytics.macaulayDuration.toFixed(4)}y</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Modified Dur</span>
                  <span className="rs-cell__value">{computed.analytics.modifiedDuration.toFixed(4)}y</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">Convexity</span>
                  <span className="rs-cell__value">{computed.analytics.convexity.toFixed(2)}</span>
                </div>
                <div className="rs-cell">
                  <span className="rs-cell__label">DV01 / 100</span>
                  <span className="rs-cell__value">{computed.analytics.dv01Per100.toFixed(4)}</span>
                </div>
              </div>

              <div className="rs-card">
                <h3 className="rs-card__title">Price vs Yield Curve</h3>
                <XyChart
                  series={computed.chartSeries}
                  xFormat={(y) => `${y.toFixed(1)}%`}
                  yFormat={(p) => p.toFixed(2)}
                  refX={{ x: computed.analytics.ytmPct, label: `YTM ${computed.analytics.ytmPct.toFixed(2)}%` }}
                  height={220}
                  ariaLabel="Bond price-yield curve"
                />
              </div>

              <div className="rs-card">
                <h3 className="rs-card__title">Spread / Yield Shift P&amp;L Sensitivity</h3>
                <DataTable
                  columns={shiftColumns}
                  rows={computed.shifts}
                  rowKey={(r) => String(r.shiftBps)}
                  label="Spread and yield shift P&L sensitivity"
                  exportCsv="bond-shift-pnl"
                />
              </div>

              <div className="rs-card">
                <h3 className="rs-card__title">Cashflow Schedule ({computed.analytics.cashflows.length} flows)</h3>
                <DataTable
                  columns={cfColumns}
                  rows={computed.analytics.cashflows}
                  rowKey={(c) => String(c.period)}
                  label="Bond cashflow schedule"
                  exportCsv="bond-cashflows"
                />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
