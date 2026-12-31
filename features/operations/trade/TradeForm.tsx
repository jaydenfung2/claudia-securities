import { likelyInverted } from "./fxChecks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  errorText,
  type Position,
  type QuotesResponse,
  type SizingMode,
  type Trade,
  type TradeBody,
  type TradeResult,
  type TradeSide,
} from "@shared/api";
import { useHasRole } from "@shared/auth";
import { formatDay, todayUk } from "@shared/format";
import { computeSizing, evaluatePortfolio } from "@shared/portfolio/valuation";
import {
  amountText,
  Button,
  DateField,
  FormMessage,
  NumberField,
  SecurityPicker,
  TextField,
} from "@shared/ui";
import type { SecurityHit } from "@shell/commandBar/tickerLookup";
import { crossingWarning, computePreTradeImpact, signedQty, type RiskLimitLite } from "./tradeMath";
import "./tradeForm.css";

const SIDES: { value: TradeSide; label: string; verb: string }[] = [
  { value: "buy", label: "Buy", verb: "Buying" },
  { value: "sell", label: "Sell", verb: "Selling" },
  { value: "short", label: "Short", verb: "Shorting" },
  { value: "cover", label: "Cover", verb: "Covering" },
];

const SIZING_LABELS: Record<SizingMode, string> = {
  shares: "Shares",
  gbp_notional: "GBP Notional",
  pct_nav: "% of NAV",
  pct_capital: "% of Start Cap",
};

export function hitFromTrade(t: Trade): SecurityHit {
  return { securityId: t.securityId, symbol: t.symbol, exchange: t.exchange, name: t.name, assetClass: "", currency: t.currency };
}

/** One-line summary: what was proposed/booked and the position it left. */
export function confirmationText(verb: string, trade: Trade, position: Position): string {
  const qty = amountText(trade.quantity, "qty");
  const price = amountText(trade.price, "price");
  if (trade.status === "proposed") {
    return `${verb} ${trade.side} ${qty} ${trade.symbol} at ${price} ${trade.currency}, trade date ${formatDay(trade.tradeDate)}. Pending PM sign-off.`;
  }
  const pos = Number(position.quantity) === 0
    ? "Position closed"
    : `Position ${amountText(position.quantity, "qty")} at ${amountText(position.avgCost, "price")}`;
  return `${verb} ${trade.side} ${qty} ${trade.symbol} at ${price} ${trade.currency}, trade date ${formatDay(trade.tradeDate)}. ${pos}.`;
}

function cleanDec(n: number, dp = 6): string {
  if (!Number.isFinite(n)) return "";
  return Number(n.toFixed(dp)).toString();
}

export interface TradeFormProps {
  portfolioId: string;
  startingCapital?: string;
  baseCurrency?: string;
  /** Amend mode prefills from this trade and sends its version. */
  amending?: Trade;
  /** Security to start on (from the ticker). Ignored when amending. */
  preset?: SecurityHit | null;
  presetSide?: TradeSide;
  presetQty?: string;
  onDone: (result: TradeResult, verb: string) => void;
  onCancel?: () => void;
}

/** Paper execution & amend form with live quote/FX autofill, synced sizing, quick actions, and a confirm step. */
export function TradeForm({
  portfolioId,
  startingCapital = "10000",
  baseCurrency = "GBP",
  amending,
  preset,
  presetSide,
  presetQty,
  onDone,
  onCancel,
}: TradeFormProps) {
  const canApprove = useHasRole("pm");
  const [step, setStep] = useState<"edit" | "confirm">("edit");
  const [confirmWarning, setConfirmWarning] = useState<string | null>(null);
  const [side, setSide] = useState<TradeSide>(amending?.side ?? presetSide ?? "buy");
  const [security, setSecurity] = useState<SecurityHit | null>(amending ? hitFromTrade(amending) : (preset ?? null));
  const [quantity, setQuantity] = useState(amending?.quantity ?? presetQty ?? "");
  const [price, setPrice] = useState(amending?.price ?? "");
  const [fxRate, setFxRate] = useState(amending?.fxRate ?? "");
  const [execPriceSource, setExecPriceSource] = useState<string>(amending?.execPriceSource ?? "manual");
  const [sizingMode, setSizingMode] = useState<SizingMode>("shares");
  const [gbpNotionalInput, setGbpNotionalInput] = useState("");
  const [pctNavInput, setPctNavInput] = useState("");
  const [pctCapInput, setPctCapInput] = useState("");
  const [settlementMode, setSettlementMode] = useState<"home" | "fx" | "topup">(
    amending?.fxPolicy === "topup" ? "topup" : amending?.settlementCurrency && amending.settlementCurrency !== baseCurrency ? "fx" : "home",
  );
  const [fees, setFees] = useState(amending && amending.fees !== "0" ? amending.fees : "");
  const [tradeDate, setTradeDate] = useState(amending?.tradeDate ?? todayUk());
  const [settleDate, setSettleDate] = useState(amending?.settleDate ?? "");
  const [note, setNote] = useState(amending?.note ?? "");
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const [riskLimits, setRiskLimits] = useState<RiskLimitLite[]>([]);
  const [positionsSnap, setPositionsSnap] = useState<Position[]>([]);
  const [tradesSnap, setTradesSnap] = useState<Trade[]>([]);
  const [quoteInfo, setQuoteInfo] = useState("");
  const [referenceFx, setReferenceFx] = useState(0);
  const [overdraft, setOverdraft] = useState(false);
  const lookup = useRef(0);
  const manualPrice = useRef(false);
  const manualFx = useRef(false);
  const touchedSecurity = useRef(false);
  const lastFetchedId = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    void api
      .get<{ limits?: RiskLimitLite[] }>("/api/risk/limits")
      .then((res) => {
        if (alive && Array.isArray(res?.limits)) setRiskLimits(res.limits);
      })
      .catch(() => undefined);
    void api
      .get<Position[]>(`/api/portfolio/${encodeURIComponent(portfolioId)}/positions?all=1`)
      .then((rows) => {
        if (alive && Array.isArray(rows)) setPositionsSnap(rows);
      })
      .catch(() => undefined);
    void api
      .get<Trade[]>(`/api/portfolio/${encodeURIComponent(portfolioId)}/trades?limit=200`)
      .then((rows) => {
        if (alive && Array.isArray(rows)) setTradesSnap(rows);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [portfolioId]);

  useEffect(() => {
    if (!amending && preset && !touchedSecurity.current) setSecurity(preset);
  }, [preset, amending]);

  useEffect(() => {
    if (!amending && presetSide) setSide(presetSide);
  }, [presetSide, amending]);

  useEffect(() => {
    if (!amending && presetQty) {
      setQuantity(presetQty);
      setSizingMode("shares");
    }
  }, [presetQty, amending]);

  const portfolioSnap = useMemo(
    () => evaluatePortfolio({ startingCapital, baseCurrency, trades: tradesSnap }),
    [startingCapital, baseCurrency, tradesSnap],
  );

  const openHoldings = useMemo(
    () => positionsSnap.filter((p) => p.exchange !== "CASH" && Number(p.quantity) !== 0),
    [positionsSnap],
  );

  const curPosRow = useMemo(
    () => (security ? positionsSnap.find((p) => p.securityId === security.securityId) ?? null : null),
    [positionsSnap, security],
  );
  const curPos = curPosRow ? Number(curPosRow.quantity) : 0;

  const secCcy = security?.currency?.toUpperCase() ?? baseCurrency;
  const isForeign = secCcy !== baseCurrency.toUpperCase() && secCcy !== "GBX" && security?.exchange !== "CASH";
  const fxNum = secCcy === baseCurrency.toUpperCase()
    ? 1
    : secCcy === "GBX" && baseCurrency.toUpperCase() === "GBP"
      ? 0.01
      : Number(fxRate) > 0
        ? Number(fxRate)
        : 0;

  const heldForeignCash = useMemo(() => {
    if (!isForeign) return 0;
    const cashPos = positionsSnap.find((p) => p.exchange === "CASH" && p.symbol.toUpperCase() === secCcy);
    return cashPos ? Number(cashPos.quantity) : 0;
  }, [isForeign, positionsSnap, secCcy]);

  const fetchLiveQuote = useCallback(
    async (sec: SecurityHit, force = false) => {
      if (!force && lastFetchedId.current === sec.securityId) return;
      lastFetchedId.current = sec.securityId;
      setOverdraft(false);
      const request = ++lookup.current;
      manualPrice.current = false;
      manualFx.current = false;
      setQuoteInfo("");
      setQuoteLoading(true);
      try {
        const res = await api.get<QuotesResponse>(
          `/api/market/quotes?ids=${encodeURIComponent(sec.securityId)}&base=${encodeURIComponent(baseCurrency)}${force ? "&refresh=1" : ""}`,
        );
        if (request !== lookup.current) return;
        const q = res?.quotes?.[sec.securityId];
        if (!q || !(Number(q.price) > 0) || q.currency.toUpperCase() !== sec.currency.toUpperCase() || q.stale || q.source === "manual") {
          setQuoteInfo("Live quote unavailable. Price unchanged. Enter a price or retry.");
        } else if (!manualPrice.current) {
          setQuoteInfo(`${q.marketOpen === false ? "Market closed · " : ""}As of ${new Date(q.asOf).toLocaleString("en-GB", { timeZone: "Europe/London" })} UK`);
          setPrice(q.price);
          setExecPriceSource(q.source);
        }
        const c = sec.currency.toUpperCase();
        if (c === baseCurrency.toUpperCase()) setFxRate("1");
        else if (c === "GBX" && baseCurrency.toUpperCase() === "GBP") setFxRate("0.01");
        else if (res?.fx?.[c]?.rate) {
          setReferenceFx(Number(res.fx[c]!.rate));
          if (!manualFx.current && !res.fx[c]!.stale) setFxRate(res.fx[c]!.rate);
        }
      } catch {
        if (request === lookup.current) setQuoteInfo("Quote lookup failed. Price unchanged. Enter a price or retry.");
      } finally {
        if (request === lookup.current) setQuoteLoading(false);
      }
    },
    [baseCurrency],
  );

  // Autofill live quote & FX when a security is picked (never overwrite amend values automatically).
  useEffect(() => {
    if (amending || !security) return;
    if (security.currency.toUpperCase() === baseCurrency.toUpperCase()) setFxRate("1");
    else if (security.currency.toUpperCase() === "GBX" && baseCurrency.toUpperCase() === "GBP") setFxRate("0.01");
    void fetchLiveQuote(security, false);
  }, [security, amending, baseCurrency, fetchLiveQuote]);

  const syncFromSizing = (mode: SizingMode, raw: string) => {
    setOverdraft(false);
    setSizingMode(mode);
    if (mode === "shares") setQuantity(raw);
    if (mode === "gbp_notional") setGbpNotionalInput(raw);
    if (mode === "pct_nav") setPctNavInput(raw);
    if (mode === "pct_capital") setPctCapInput(raw);

    const v = Number(raw);
    const pxNum = Number(price);
    const res = computeSizing({
      mode,
      value: v,
      priceLocal: pxNum,
      fxRateToGbp: fxNum > 0 ? fxNum : 1,
      navGbp: portfolioSnap.totalNavGbp,
      startingCapitalGbp: portfolioSnap.startingCapitalGbp,
    });
    if (!res) return;
    if (mode !== "shares") setQuantity(cleanDec(res.shares, 6));
    if (mode !== "gbp_notional") setGbpNotionalInput(cleanDec(res.gbpNotional, 2));
    if (mode !== "pct_nav") setPctNavInput(cleanDec(res.pctNav, 2));
    if (mode !== "pct_capital") setPctCapInput(cleanDec(res.pctCapital, 2));
  };

  // Recompute derived sizing displays when price or FX updates while keeping active mode value.
  useEffect(() => {
    const pxNum = Number(price);
    if (!(pxNum > 0) || !(fxNum > 0)) return;
    const activeRaw =
      sizingMode === "shares" ? quantity : sizingMode === "gbp_notional" ? gbpNotionalInput : sizingMode === "pct_nav" ? pctNavInput : pctCapInput;
    if (activeRaw === "") return;
    const res = computeSizing({
      mode: sizingMode,
      value: Number(activeRaw),
      priceLocal: pxNum,
      fxRateToGbp: fxNum,
      navGbp: portfolioSnap.totalNavGbp,
      startingCapitalGbp: portfolioSnap.startingCapitalGbp,
    });
    if (!res) return;
    if (sizingMode !== "shares") setQuantity(cleanDec(res.shares, 6));
    if (sizingMode !== "gbp_notional") setGbpNotionalInput(cleanDec(res.gbpNotional, 2));
    if (sizingMode !== "pct_nav") setPctNavInput(cleanDec(res.pctNav, 2));
    if (sizingMode !== "pct_capital") setPctCapInput(cleanDec(res.pctCapital, 2));
  }, [price, fxNum, sizingMode, portfolioSnap.totalNavGbp, portfolioSnap.startingCapitalGbp]);

  const outflow = side === "buy" || side === "cover";
  const fromFx = isForeign && settlementMode !== "home" && outflow;
  const topup = fromFx && settlementMode === "topup";
  const required = (Number(quantity) * Number(price) + Number(fees)) || 0;
  const available = heldForeignCash - tradesSnap.reduce((sum, t) =>
    amending && t.linkedTradeId === amending.tradeId && t.status === "booked" && t.symbol === secCcy
      ? sum + (t.side === "buy" ? 1 : -1) * Number(t.quantity) : sum, 0);
  const gap = Math.max(0, required - Math.max(0, available));
  const shortfall = fromFx && gap > 1e-9 && !topup;
  const inverted = isForeign && likelyInverted(fxNum, referenceFx);

  const impact = useMemo(() => {
    if (!security) return null;
    const qtyNum = Number(quantity);
    const pxNum = Number(price);
    const effFx = fxNum > 0 ? fxNum : 1;
    const localNotional = qtyNum * pxNum;
    const gbpNotional = localNotional * effFx;
    const basic = computePreTradeImpact(curPos, side, qtyNum, pxNum * effFx, Math.max(portfolioSnap.grossExposureGbp, portfolioSnap.totalNavGbp), riskLimits);
    if (!basic) return null;
    const feesGbp = (Number(fees) || 0) * effFx;
    const useFxCash = isForeign && settlementMode !== "home";
    const postFreeCash = useFxCash
      ? portfolioSnap.freeCashGbp - (topup ? gap * effFx : 0)
      : side === "buy"
        ? portfolioSnap.freeCashGbp - gbpNotional - feesGbp
        : side === "sell"
          ? portfolioSnap.freeCashGbp + gbpNotional - feesGbp
          : portfolioSnap.freeCashGbp - feesGbp;
    const postShortProceeds =
      side === "short"
        ? portfolioSnap.shortProceedsGbp + gbpNotional
        : side === "cover"
          ? Math.max(0, portfolioSnap.shortProceedsGbp - gbpNotional)
          : portfolioSnap.shortProceedsGbp;
    const nav = portfolioSnap.totalNavGbp || 1;
    const deltaSigned = side === "buy" || side === "cover" ? gbpNotional : -gbpNotional;
    const oldVal = curPos * pxNum * effFx;
    const newVal = (curPos + (side === "buy" || side === "cover" ? qtyNum : -qtyNum)) * pxNum * effFx;
    const postGross = Math.max(0, portfolioSnap.grossExposureGbp - Math.abs(oldVal) + Math.abs(newVal));
    const postNet = portfolioSnap.netExposureGbp + deltaSigned;
    return {
      ...basic,
      localNotional,
      gbpNotional,
      feesGbp,
      postFreeCash,
      postShortProceeds,
      postGrossPct: (postGross / nav) * 100,
      postNetPct: (postNet / nav) * 100,
      postWeightNavPct: (Math.abs(newVal) / nav) * 100,
    };
  }, [security, quantity, price, fxNum, curPos, side, fees, isForeign, settlementMode, portfolioSnap, riskLimits, gap, topup]);

  const validate = (): boolean => {
    const fail = (text: string) => {
      setMessage({ kind: "error", text });
      return false;
    };
    if (!security) return fail("Choose a security.");
    if (!(Number(quantity) > 0)) return fail("Enter a quantity above zero.");
    if (price === "" || price === "." || !Number.isFinite(Number(price))) return fail("Enter a price.");
    if (isForeign && !(Number(fxRate) > 0)) return fail(`Enter a valid ${secCcy} to ${baseCurrency} FX rate.`);
    if (shortfall && !(canApprove && overdraft)) return fail("Insufficient foreign cash. Choose conversion or auto top-up.");
    if (tradeDate === "") return fail("Enter a trade date.");
    if (tradeDate > todayUk()) return fail("Trade date cannot be in the future.");
    if (settleDate !== "" && settleDate < tradeDate) return fail("Settle date cannot be before the trade date.");
    return true;
  };

  const reviewTrade = async () => {
    if (busy) return;
    if (!validate() || !security) return;
    setBusy(true);
    setMessage(null);
    try {
      let current = String(curPos);
      try {
        const positions = await api.get<Position[]>(
          `/api/portfolio/${encodeURIComponent(portfolioId)}/positions?all=1`,
        );
        if (Array.isArray(positions)) {
          setPositionsSnap(positions);
          current = positions.find((p) => p.securityId === security.securityId)?.quantity ?? "0";
        }
      } catch {
        // Fall back to the loaded snapshot when position refresh is unavailable.
      }
      const replacing = amending && amending.status === "booked" ? signedQty(amending.side, amending.quantity) : undefined;
      setConfirmWarning(crossingWarning(current, side, quantity, replacing));
      setStep("confirm");
    } finally {
      setBusy(false);
    }
  };

  const executeSubmit = async () => {
    if (busy || !security) return;
    if (!validate()) {
      setStep("edit");
      return;
    }
    setBusy(true);
    try {
      const effectiveFx = isForeign ? fxRate.trim() : secCcy === "GBX" ? "0.01" : "1";
      const body: TradeBody = {
        securityId: security.securityId,
        side,
        quantity,
        price,
        tradeDate,
        fxRate: effectiveFx,
        settlementCurrency: isForeign && settlementMode !== "home" ? secCcy : baseCurrency,
        ...(topup ? { fxPolicy: "topup" as const } : shortfall && overdraft && canApprove ? { fxPolicy: "overdraft" as const } : {}),
        sizingMode,
        execPriceSource: execPriceSource || "manual",
        ...(fees !== "" ? { fees } : {}),
        ...(settleDate !== "" ? { settleDate } : {}),
        ...(note.trim() !== "" ? { note: note.trim() } : {}),
      };
      const base = `/api/portfolio/${encodeURIComponent(portfolioId)}/trades`;
      const result = amending
        ? await api.post<TradeResult>(`${base}/${encodeURIComponent(amending.tradeId)}/amend`, { ...body, version: amending.version })
        : await api.post<TradeResult>(base, body);
      const verb = amending ? "Amended to" : result.trade.status === "proposed" ? "Proposed" : "Booked";
      setStep("edit");
      setConfirmWarning(null);
      setMessage({ kind: "success", text: confirmationText(verb, result.trade, result.position) });
      if (!amending) {
        setOverdraft(false);
        void api.get<Position[]>(`/api/portfolio/${encodeURIComponent(portfolioId)}/positions?all=1`).then(setPositionsSnap).catch(() => undefined);
        setQuantity("");
        setGbpNotionalInput("");
        setPctNavInput("");
        setPctCapInput("");
        setFees("");
        setSettleDate("");
        setNote("");
        void api
          .get<Trade[]>(`/api/portfolio/${encodeURIComponent(portfolioId)}/trades?limit=200`)
          .then((rows) => Array.isArray(rows) && setTradesSnap(rows))
          .catch(() => undefined);
      }
      onDone(result, verb);
    } catch (err) {
      setStep("edit");
      setMessage({ kind: "error", text: errorText(err, { versioned: !!amending }) });
    } finally {
      setBusy(false);
    }
  };

  const edited = <T,>(set: (v: T) => void) => (v: T) => {
    setOverdraft(false);
    set(v);
  };

  const selectSecurity = (s: SecurityHit | null) => {
    touchedSecurity.current = true;
    lastFetchedId.current = null;
    ++lookup.current;
    setQuoteLoading(false);
    setQuoteInfo("");
    setReferenceFx(0);
    setPrice("");
    setExecPriceSource("manual");
    setFxRate("");
    setSettlementMode("home");
    edited(setSecurity)(s);
  };

  const inverseFx = fxNum > 0 ? (1 / fxNum).toFixed(4) : null;
  const activeSideDef = SIDES.find((s) => s.value === side)!;
  const curValGbp = Number(price) > 0 && fxNum > 0 ? curPos * Number(price) * fxNum : null;
  const curWeightPct = curValGbp !== null && portfolioSnap.totalNavGbp > 0 ? (Math.abs(curValGbp) / portfolioSnap.totalNavGbp) * 100 : null;
  const posLabel = curPos > 0 ? `Long ${amountText(String(curPos), "qty")}` : curPos < 0 ? `Short ${amountText(String(Math.abs(curPos)), "qty")}` : "Flat";
  const qtyNum = Number(quantity);
  const canRoundShares = qtyNum >= 1 && !Number.isInteger(qtyNum);

  if (step === "confirm" && security) {
    const settlementSummary = isForeign
      ? settlementMode === "topup"
        ? `Use ${secCcy} balance + auto top-up from ${baseCurrency}`
        : settlementMode === "fx"
          ? outflow
            ? `Use ${secCcy} balance${shortfall && overdraft ? " (overdraft authorised)" : ""}`
            : `Hold proceeds in ${secCcy}`
          : `Convert ${outflow ? "from" : "to"} ${baseCurrency}`
      : baseCurrency;

    return (
      <div className="tf-confirm" role="region" aria-label={amending ? "Confirm amend" : "Confirm trade"}>
        <div className="tf-confirm__head">
          <h3 className="tf-confirm__title">
            <span className={`tf-confirm__badge tf-confirm__badge--${side}`}>{side}</span>
            <span>
              {amountText(quantity, "qty")} {security.symbol}
            </span>
            <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
              {security.exchange} · {security.name}
            </span>
          </h3>
          <span className="muted" style={{ fontSize: 11 }}>
            {amending ? `Amending v${amending.version}` : "Review before submitting"}
          </span>
        </div>

        <div className="tf-confirm__grid">
          <div className="tf-confirm__item">
            <span className="tf-confirm__label">Quantity</span>
            <span className="tf-confirm__val">{amountText(quantity, "qty")}</span>
          </div>
          <div className="tf-confirm__item">
            <span className="tf-confirm__label">Price ({secCcy})</span>
            <span className="tf-confirm__val">
              {amountText(price, "price")} <span className="muted" style={{ fontWeight: 400 }}>({execPriceSource || "manual"})</span>
            </span>
          </div>
          <div className="tf-confirm__item">
            <span className="tf-confirm__label">Local notional</span>
            <span className="tf-confirm__val">
              {impact ? `${impact.localNotional.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${secCcy}` : "–"}
            </span>
          </div>
          <div className="tf-confirm__item">
            <span className="tf-confirm__label">FX rate / {baseCurrency} notional</span>
            <span className="tf-confirm__val">
              {isForeign ? `${Number(fxRate).toFixed(4)} · ` : ""}
              {impact ? `£${impact.gbpNotional.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "–"}
            </span>
          </div>
          <div className="tf-confirm__item">
            <span className="tf-confirm__label">Settlement</span>
            <span className="tf-confirm__val">{settlementSummary}</span>
          </div>
          <div className="tf-confirm__item">
            <span className="tf-confirm__label">Fees</span>
            <span className="tf-confirm__val">{fees !== "" ? `${amountText(fees, "money")} ${secCcy}` : `0.00 ${secCcy}`}</span>
          </div>
          <div className="tf-confirm__item">
            <span className="tf-confirm__label">Trade / settle date</span>
            <span className="tf-confirm__val">
              {formatDay(tradeDate)} / {settleDate ? formatDay(settleDate) : "Auto T+2"}
            </span>
          </div>
          <div className="tf-confirm__item">
            <span className="tf-confirm__label">Sizing mode</span>
            <span className="tf-confirm__val">{SIZING_LABELS[sizingMode]}</span>
          </div>
          {note.trim() && (
            <div className="tf-confirm__item" style={{ gridColumn: "1 / -1" }}>
              <span className="tf-confirm__label">Note</span>
              <span className="tf-confirm__val" style={{ fontWeight: 400 }}>{note.trim()}</span>
            </div>
          )}
        </div>

        {impact && (
          <div className="tf-confirm__grid">
            <div className="tf-confirm__item">
              <span className="tf-confirm__label">Position (cur → post)</span>
              <span className="tf-confirm__val">
                {curPos.toLocaleString("en-GB", { maximumFractionDigits: 4 })} → {impact.newQty.toLocaleString("en-GB", { maximumFractionDigits: 4 })}
              </span>
            </div>
            <div className="tf-confirm__item">
              <span className="tf-confirm__label">Post weight</span>
              <span className="tf-confirm__val">{impact.postWeightNavPct.toFixed(1)}% NAV</span>
            </div>
            <div className="tf-confirm__item">
              <span className="tf-confirm__label">Post free cash</span>
              <span className="tf-confirm__val">£{impact.postFreeCash.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            </div>
            <div className="tf-confirm__item">
              <span className="tf-confirm__label">Gross / Net exposure</span>
              <span className="tf-confirm__val">
                {impact.postGrossPct.toFixed(1)}% / {impact.postNetPct.toFixed(1)}%
              </span>
            </div>
          </div>
        )}

        {confirmWarning && <div className="tf-confirm__warn" role="alert">{confirmWarning}</div>}
        {impact && impact.limitBreaches.length > 0 && (
          <div className="tf-confirm__warn" role="alert">{impact.limitBreaches.join(" | ")}</div>
        )}
        {inverted && (
          <div className="tf-confirm__warn" role="alert">
            FX rate may be inverted. Expected about {referenceFx} {baseCurrency} per {secCcy}.
          </div>
        )}

        <div className="tf-confirm__notice" role="status">
          {amending
            ? "Confirming supersedes the booked trade and updates positions immediately."
            : "Submitting creates a pending proposal. Manual PM sign-off is required before positions update."}
        </div>

        <div className="tf-confirm__actions">
          <Button type="button" primary disabled={busy} onClick={() => void executeSubmit()}>
            {busy ? "Submitting..." : amending ? "Confirm & Amend" : "Confirm & Submit"}
          </Button>
          <Button type="button" disabled={busy} onClick={() => setStep("edit")}>
            Back to edit
          </Button>
          {onCancel && (
            <Button type="button" disabled={busy} onClick={onCancel}>
              Close
            </Button>
          )}
        </div>
        <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
      </div>
    );
  }

  return (
    <form className="ui-form" onSubmit={(e) => e.preventDefault()} aria-label={amending ? "Amend trade" : "New trade"}>
      <div className="tf-side-group" role="group" aria-label="Side" style={{ marginBottom: 4 }}>
        <span className="rs-group__label">Side</span>
        {SIDES.map((s) => (
          <Button
            key={s.value}
            type="button"
            className={`tf-side-btn${side === s.value ? ` tf-side--${s.value}-on` : ""}`}
            aria-pressed={side === s.value}
            onClick={() => {
              if (settlementMode === "topup") setSettlementMode("home");
              edited(setSide)(s.value);
            }}
          >
            {s.label}
          </Button>
        ))}
      </div>

      <div className={`tf-banner tf-banner--${side}`} data-testid="trade-side-banner">
        <div>
          <span className={`tf-banner__verb tf-banner__verb--${side}`}>{activeSideDef.verb}</span>
          <strong>{security ? `${security.symbol} (${security.exchange})` : "Select a security"}</strong>
        </div>
        {security && <span className="muted num">Current: {posLabel}</span>}
      </div>

      {!amending && !security && openHoldings.length > 0 && (
        <div className="tf-holdings-pick" aria-label="Open holdings">
          <span className="tf-holdings-pick__label">Open holdings</span>
          {openHoldings.slice(0, 12).map((p) => (
            <Button
              key={p.securityId}
              type="button"
              className="tf-quick-btn"
              onClick={() =>
                selectSecurity({
                  securityId: p.securityId,
                  symbol: p.symbol,
                  exchange: p.exchange,
                  name: p.name,
                  assetClass: p.assetClass,
                  currency: p.currency,
                })
              }
            >
              {p.symbol} ({amountText(p.quantity, "qty")})
            </Button>
          ))}
        </div>
      )}

      <SecurityPicker
        value={security}
        onChange={selectSecurity}
        hint="Not listed? US tickers appear automatically. For other markets an admin adds it with SEC ADD."
        autoFocus={!security}
      />

      {security && (
        <>
          <div className="tf-pos-strip" aria-label="Current position context">
            <span className="tf-pos-strip__item">
              <span className="muted">Holding</span> <strong>{posLabel}</strong>
            </span>
            {curValGbp !== null && (
              <span className="tf-pos-strip__item">
                <span className="muted">Value</span>{" "}
                <strong>£{Math.abs(curValGbp).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
              </span>
            )}
            {curWeightPct !== null && (
              <span className="tf-pos-strip__item">
                <span className="muted">Weight</span> <strong>{curWeightPct.toFixed(1)}% NAV</strong>
              </span>
            )}
            <span className="tf-pos-strip__item">
              <span className="muted">Free cash</span>{" "}
              <strong>£{portfolioSnap.freeCashGbp.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
            </span>
          </div>

          <div className="tf-quick-row" aria-label="Quick sizing">
            <span className="tf-quick-row__label">Quick size</span>
            {side === "sell" && curPos > 0 && (
              <>
                {[0.25, 0.5, 0.75].map((frac) => (
                  <Button
                    key={frac}
                    type="button"
                    className="tf-quick-btn"
                    onClick={() => syncFromSizing("shares", cleanDec(curPos * frac, 6))}
                  >
                    {Math.round(frac * 100)}%
                  </Button>
                ))}
                <Button type="button" className="tf-quick-btn" onClick={() => syncFromSizing("shares", String(curPos))}>
                  Close all
                </Button>
              </>
            )}
            {side === "cover" && curPos < 0 && (
              <>
                {[0.25, 0.5, 0.75].map((frac) => (
                  <Button
                    key={frac}
                    type="button"
                    className="tf-quick-btn"
                    onClick={() => syncFromSizing("shares", cleanDec(Math.abs(curPos) * frac, 6))}
                  >
                    {Math.round(frac * 100)}%
                  </Button>
                ))}
                <Button type="button" className="tf-quick-btn" onClick={() => syncFromSizing("shares", String(Math.abs(curPos)))}>
                  Cover all
                </Button>
              </>
            )}
            {(side === "buy" || side === "short") && (
              <>
                {["1", "2", "5", "10"].map((pct) => (
                  <Button
                    key={pct}
                    type="button"
                    className="tf-quick-btn"
                    onClick={() => syncFromSizing("pct_nav", pct)}
                  >
                    {pct}% NAV
                  </Button>
                ))}
              </>
            )}
            {side === "buy" && curPos > 0 && (
              <Button
                type="button"
                className="tf-quick-btn"
                onClick={() => {
                  if (settlementMode === "topup") setSettlementMode("home");
                  edited(setSide)("sell");
                  syncFromSizing("shares", String(curPos));
                }}
              >
                Close position
              </Button>
            )}
            {side === "short" && curPos < 0 && (
              <Button
                type="button"
                className="tf-quick-btn"
                onClick={() => {
                  if (settlementMode === "topup") setSettlementMode("home");
                  edited(setSide)("cover");
                  syncFromSizing("shares", String(Math.abs(curPos)));
                }}
              >
                Close position
              </Button>
            )}
            {canRoundShares && (
              <Button
                type="button"
                className="tf-quick-btn"
                onClick={() => syncFromSizing("shares", String(Math.floor(qtyNum)))}
              >
                Round shares ({Math.floor(qtyNum)})
              </Button>
            )}
          </div>
        </>
      )}

      <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
        <NumberField
          label={`Price (${secCcy})`}
          value={price}
          onChange={(v) => {
            manualPrice.current = true;
            setQuoteInfo("");
            setExecPriceSource("manual");
            edited(setPrice)(v);
          }}
        />
        <Button type="button" disabled={!security || quoteLoading} onClick={() => security && void fetchLiveQuote(security, true)}>
          {quoteLoading ? "Fetching quote…" : "Get live quote"}
        </Button>
        {quoteInfo && <span role="status" className="muted">{quoteInfo}</span>}
        <span className="muted" style={{ fontSize: 11, paddingBottom: 6 }}>
          Source: <strong>{execPriceSource}</strong>
        </span>
      </div>

      {isForeign && (
        <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
          <NumberField
            label={`FX rate (${baseCurrency} per 1 ${secCcy})`}
            value={fxRate}
            onChange={(v) => { manualFx.current = true; edited(setFxRate)(v); }}
          />
          {inverted && <span role="alert" className="tf-alert-inline">Rate may be inverted. Expected about {referenceFx} {baseCurrency} per {secCcy}.</span>}
          {inverseFx && (
            <span className="muted" style={{ fontSize: 11, paddingBottom: 6 }}>
              1 {baseCurrency} = {inverseFx} {secCcy}
            </span>
          )}
        </div>
      )}

      {isForeign && (
        <div className="rs-group" role="group" aria-label="FX settlement" style={{ margin: "4px 0" }}>
          <span className="rs-group__label">Settle from</span>
          <Button
            type="button"
            className={settlementMode === "home" ? "rs-on" : ""}
            aria-pressed={settlementMode === "home"}
            onClick={() => edited(setSettlementMode)("home")}
          >
            Convert {side === "buy" || side === "cover" ? "from" : "to"} {baseCurrency}
          </Button>
          <Button
            type="button"
            className={settlementMode === "fx" ? "rs-on" : ""}
            aria-pressed={settlementMode === "fx"}
            onClick={() => edited(setSettlementMode)("fx")}
          >
            {side === "buy" || side === "cover"
              ? `Use ${secCcy} balance (${heldForeignCash.toFixed(2)})`
              : `Hold proceeds in ${secCcy}`}
          </Button>
          {outflow && <Button type="button" className={topup ? "rs-on" : ""} aria-pressed={topup}
            onClick={() => edited(setSettlementMode)("topup")}>Use {secCcy} + auto top-up</Button>}
        </div>
      )}
      {topup && <div role="status">Use {Math.min(required, Math.max(0, available)).toFixed(2)} {secCcy} and buy {gap.toFixed(2)} {secCcy} for ≈ {(gap * fxNum).toFixed(2)} {baseCurrency} at booking.</div>}
      {shortfall && (
        <div role="alert" className="tf-alert-inline">
          Insufficient {secCcy} cash. Short by {gap.toFixed(2)} {secCcy}. Convert from {baseCurrency} or select auto top-up.
          {canApprove && (
            <label style={{ marginLeft: 8 }}>
              <input type="checkbox" checked={overdraft} onChange={(e) => setOverdraft(e.target.checked)} /> Authorise negative {secCcy} balance for this trade
            </label>
          )}
        </div>
      )}

      <div className="tf-sizing-grid">
        <div className={`tf-sizing-cell${sizingMode === "shares" ? " tf-sizing-cell--active" : ""}`}>
          <NumberField label="Quantity" value={quantity} onChange={(v) => syncFromSizing("shares", v)} autoFocus={!!security} />
        </div>
        <div className={`tf-sizing-cell${sizingMode === "gbp_notional" ? " tf-sizing-cell--active" : ""}`}>
          <NumberField label="GBP Notional (£)" value={gbpNotionalInput} onChange={(v) => syncFromSizing("gbp_notional", v)} />
        </div>
        <div className={`tf-sizing-cell${sizingMode === "pct_nav" ? " tf-sizing-cell--active" : ""}`}>
          <NumberField label="% of NAV" value={pctNavInput} onChange={(v) => syncFromSizing("pct_nav", v)} />
        </div>
        <div className={`tf-sizing-cell${sizingMode === "pct_capital" ? " tf-sizing-cell--active" : ""}`}>
          <NumberField label="% of Start Cap" value={pctCapInput} onChange={(v) => syncFromSizing("pct_capital", v)} />
        </div>
      </div>
      <div className="tf-sizing-help">
        Typing in any box updates the other three. NAV £{portfolioSnap.totalNavGbp.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · Start Cap £{portfolioSnap.startingCapitalGbp.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8 }}>
        <NumberField label="Fees" value={fees} onChange={edited(setFees)} placeholder="0" />
        <DateField label="Trade date" value={tradeDate} onChange={edited(setTradeDate)} max={todayUk()} />
        <DateField label="Settle date" value={settleDate} onChange={edited(setSettleDate)} optional hint="Auto T+2 if blank." />
      </div>
      <TextField label="Note" value={note} onChange={edited(setNote)} maxLength={500} />

      {impact && (
        <div className="muted" style={{ fontSize: 11, margin: "4px 0" }} data-testid="pretrade-impact">
          Notional {impact.localNotional.toLocaleString("en-GB", { maximumFractionDigits: 2 })} {secCcy} (
          £{impact.gbpNotional.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})
          {" · "}Post qty {impact.newQty.toLocaleString("en-GB", { maximumFractionDigits: 4 })}
          {" · "}Wt {impact.postWeightNavPct.toFixed(1)}% NAV
          {" · "}Post Free Cash £{impact.postFreeCash.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          {" · "}Short Proc. £{impact.postShortProceeds.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          {" · "}Gross {impact.postGrossPct.toFixed(1)}% / Net {impact.postNetPct.toFixed(1)}%
          {impact.limitBreaches.length > 0 && (
            <span style={{ color: "var(--color-down)", fontWeight: "bold", marginLeft: 8 }}>
              {impact.limitBreaches.join(" | ")}
            </span>
          )}
        </div>
      )}

      <div className="ui-form-actions">
        <Button type="button" primary disabled={busy} onClick={() => void reviewTrade()}>
          {amending ? "Review amend" : "Review trade"}
        </Button>
        {onCancel && <Button type="button" onClick={onCancel}>Close</Button>}
      </div>
      <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
    </form>
  );
}
