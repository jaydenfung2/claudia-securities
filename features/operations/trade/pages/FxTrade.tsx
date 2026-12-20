import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { api, errorText, useApi, usePortfolio, type Position, type QuotesResponse, type TradeResult } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { todayUk } from "@shared/format";
import { Button, DateField, ErrorState, FormMessage, LoadingRows, NumberField, Select, TextField, useWindowStatus } from "@shared/ui";

const CCY_OPTIONS = [
  { value: "USD", label: "USD" },
  { value: "EUR", label: "EUR" },
  { value: "HKD", label: "HKD" },
  { value: "JPY", label: "JPY" },
  { value: "CHF", label: "CHF" },
  { value: "CAD", label: "CAD" },
  { value: "AUD", label: "AUD" },
];

export default function FxTrade(_props: FeaturePageProps) {
  void _props;
  const canTrade = useHasRole("trade");
  const canApprove = useHasRole("pm");
  const { portfolio, error: pError, retry } = usePortfolio();
  const pid = portfolio?.portfolioId ?? null;
  const baseCcy = portfolio?.baseCurrency ?? "GBP";
  const posRes = useApi<Position[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/positions` : null);

  const [currency, setCurrency] = useState("USD");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [fxAmount, setFxAmount] = useState("");
  const [gbpAmount, setGbpAmount] = useState("");
  const [fxRate, setFxRate] = useState("");
  const [tradeDate, setTradeDate] = useState(todayUk());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  const fetchRate = useCallback(async (ccy: string) => {
    try {
      const res = await api.get<QuotesResponse>(`/api/market/quotes?ids=${encodeURIComponent(`CASH:${ccy}`)}&base=${encodeURIComponent(baseCcy)}`);
      const r = res?.fx?.[ccy]?.rate ?? res?.quotes?.[`CASH:${ccy}`]?.price;
      if (r && Number(r) > 0) setFxRate(r);
    } catch {
      // Allow manual entry.
    }
  }, [baseCcy]);

  useEffect(() => {
    void fetchRate(currency);
  }, [currency, fetchRate]);

  useWindowStatus({ source: "FX trade", rows: null, updatedAt: posRes.updatedAt });

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (!portfolio) return <LoadingRows />;

  const cashBal = Number(posRes.data?.find((p) => p.exchange === "CASH" && p.symbol.toUpperCase() === currency)?.quantity ?? 0);
  const rateNum = Number(fxRate);
  const inverse = rateNum > 0 ? (1 / rateNum).toFixed(4) : null;

  const onFxChange = (v: string) => {
    setFxAmount(v);
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0 && rateNum > 0) setGbpAmount((n * rateNum).toFixed(2));
  };
  const onGbpChange = (v: string) => {
    setGbpAmount(v);
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0 && rateNum > 0) setFxAmount((n / rateNum).toFixed(2));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!(Number(fxAmount) > 0)) {
      setMsg({ kind: "error", text: `Enter a ${currency} amount above zero.` });
      return;
    }
    if (!(rateNum > 0)) {
      setMsg({ kind: "error", text: `Enter a valid ${currency}/${baseCcy} FX rate.` });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const sec = await api.post<{ securityId: string }>("/api/securities/promote", {
        symbol: currency,
        exchange: "CASH",
        name: `${currency} Cash`,
        assetClass: "cash",
        currency: baseCcy,
      });
      const r = await api.post<TradeResult>(`/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades`, {
        securityId: sec.securityId,
        side,
        quantity: fxAmount.trim(),
        price: fxRate.trim(),
        tradeDate,
        fxRate: "1",
        settlementCurrency: baseCcy,
        execPriceSource: "fx_ticket",
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setMsg({
        kind: "success",
        text:
          r.trade.status === "proposed"
            ? `Proposed ${side} ${fxAmount} CASH:${currency} at ${fxRate} ${baseCcy}. Pending PM sign-off.`
            : `Booked ${side} ${fxAmount} CASH:${currency} at ${fxRate} ${baseCcy}. New balance ${Number(r.position.quantity).toFixed(2)} ${currency}.`,
      });
      setFxAmount("");
      setGbpAmount("");
      setNote("");
      posRes.reload();
    } catch (err) {
      setMsg({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">FX Conversion — CASH:{currency}</h2>
          <div className="rs-head__sub">Current balance: {cashBal.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {currency}</div>
        </div>
      </div>

      {!canTrade ? (
        <p>{noPermissionText("trade")}</p>
      ) : (
        <form className="ui-form" onSubmit={(e) => void submit(e)} aria-label="FX trade">
          <div className="rs-group" role="group" aria-label="FX direction">
            <span className="rs-group__label">Direction</span>
            <Button type="button" className={side === "buy" ? "rs-on" : ""} onClick={() => setSide("buy")}>
              Buy {currency} with {baseCcy}
            </Button>
            <Button type="button" className={side === "sell" ? "rs-on" : ""} onClick={() => setSide("sell")}>
              Sell {currency} for {baseCcy}
            </Button>
          </div>

          <Select label="Currency" value={currency} onChange={setCurrency} options={CCY_OPTIONS} />

          <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
            <NumberField label={`FX rate (${baseCcy} per 1 ${currency})`} value={fxRate} onChange={setFxRate} />
            <Button type="button" onClick={() => void fetchRate(currency)}>Refresh FX</Button>
            {inverse && <span className="muted" style={{ fontSize: 11, paddingBottom: 6 }}>1 {baseCcy} = {inverse} {currency}</span>}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8 }}>
            <NumberField label={`Amount (${currency})`} value={fxAmount} onChange={onFxChange} />
            <NumberField label={`Value (${baseCcy})`} value={gbpAmount} onChange={onGbpChange} />
          </div>

          <DateField label="Trade date" value={tradeDate} onChange={setTradeDate} max={todayUk()} />
          <TextField label="Note" value={note} onChange={setNote} maxLength={500} />

          <div className="ui-form-actions">
            <Button type="submit" primary disabled={busy}>{canApprove ? "Book FX trade" : "Propose FX trade"}</Button>
          </div>
          <FormMessage kind={msg?.kind ?? "info"}>{msg?.text ?? ""}</FormMessage>
        </form>
      )}
    </div>
  );
}
