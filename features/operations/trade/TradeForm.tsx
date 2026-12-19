import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, errorText, type Position, type Trade, type TradeBody, type TradeResult, type TradeSide } from "@shared/api";
import { formatDay, todayUk } from "@shared/format";
import {
  amountText,
  Button,
  DateField,
  FormMessage,
  NumberField,
  SecurityPicker,
  Select,
  TextField,
} from "@shared/ui";
import type { SecurityHit } from "@shell/commandBar/tickerLookup";
import { crossingWarning, computePreTradeImpact, signedQty, type RiskLimitLite } from "./tradeMath";

const SIDES: { value: TradeSide; label: string }[] = [
  { value: "buy", label: "buy" },
  { value: "sell", label: "sell" },
  { value: "short", label: "short" },
  { value: "cover", label: "cover" },
];

export function hitFromTrade(t: Trade): SecurityHit {
  return { securityId: t.securityId, symbol: t.symbol, exchange: t.exchange, name: t.name, assetClass: "", currency: t.currency };
}

/** One-line summary: what was booked and the position it left. */
export function confirmationText(verb: string, trade: Trade, position: Position): string {
  const qty = amountText(trade.quantity, "qty");
  const price = amountText(trade.price, "price");
  const pos = Number(position.quantity) === 0
    ? "Position closed"
    : `Position ${amountText(position.quantity, "qty")} at ${amountText(position.avgCost, "price")}`;
  return `${verb} ${trade.side} ${qty} ${trade.symbol} at ${price} ${trade.currency}, trade date ${formatDay(trade.tradeDate)}. ${pos}.`;
}

export interface TradeFormProps {
  portfolioId: string;
  /** Amend mode prefills from this trade and sends its version. */
  amending?: Trade;
  /** Security to start on (from the ticker). Ignored when amending. */
  preset?: SecurityHit | null;
  onDone: (result: TradeResult, verb: string) => void;
  onCancel?: () => void;
}

/** New-trade and amend form. Enter books (or confirms a pending warning). Input is kept on any error. */
export function TradeForm({ portfolioId, amending, preset, onDone, onCancel }: TradeFormProps) {
  const [side, setSide] = useState<TradeSide>(amending?.side ?? "buy");
  const [security, setSecurity] = useState<SecurityHit | null>(amending ? hitFromTrade(amending) : (preset ?? null));
  const [quantity, setQuantity] = useState(amending?.quantity ?? "");
  const [price, setPrice] = useState(amending?.price ?? "");
  const [fees, setFees] = useState(amending && amending.fees !== "0" ? amending.fees : "");
  const [tradeDate, setTradeDate] = useState(amending?.tradeDate ?? todayUk());
  const [settleDate, setSettleDate] = useState(amending?.settleDate ?? "");
  const [note, setNote] = useState(amending?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [riskLimits, setRiskLimits] = useState<RiskLimitLite[]>([]);
  const [positionsSnap, setPositionsSnap] = useState<Position[]>([]);
  const touchedSecurity = useRef(false);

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
    return () => {
      alive = false;
    };
  }, [portfolioId]);

  // A ticker that resolves after the form opened fills the security, unless the user already chose one.
  useEffect(() => {
    if (!amending && preset && !touchedSecurity.current) setSecurity(preset);
  }, [preset, amending]);

  const fingerprint = JSON.stringify([side, security?.securityId, quantity, price, fees, tradeDate, settleDate, note]);
  const impact = (() => {
    if (!security) return null;
    const qtyNum = Number(quantity);
    const pxNum = Number(price);
    const curPos = Number(positionsSnap.find((p) => p.securityId === security.securityId)?.quantity ?? 0);
    const gross = positionsSnap.reduce((acc, p) => acc + Math.abs(Number(p.quantity) * Number(p.avgCost)), 0);
    return computePreTradeImpact(curPos, side, qtyNum, pxNum, gross, riskLimits);
  })();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const fail = (text: string) => setMessage({ kind: "error", text });
    if (!security) return fail("Choose a security.");
    if (!(Number(quantity) > 0)) return fail("Enter a quantity above zero.");
    if (price === "" || price === "." || !Number.isFinite(Number(price))) return fail("Enter a price.");
    if (tradeDate === "") return fail("Enter a trade date.");
    if (tradeDate > todayUk()) return fail("Trade date cannot be in the future.");
    if (settleDate !== "" && settleDate < tradeDate) return fail("Settle date cannot be before the trade date.");

    setBusy(true);
    try {
      if (pending !== fingerprint) {
        const positions = await api.get<Position[]>(
          `/api/portfolio/${encodeURIComponent(portfolioId)}/positions?all=1`,
        );
        const current = positions.find((p) => p.securityId === security.securityId)?.quantity ?? "0";
        const replacing = amending && amending.status === "booked" ? signedQty(amending.side, amending.quantity) : undefined;
        const warning = crossingWarning(current, side, quantity, replacing);
        if (warning) {
          setPending(fingerprint);
          setMessage({ kind: "info", text: `${warning} ${amending ? "Amend it?" : "Book it?"} Press Enter to confirm.` });
          return;
        }
      }
      const body: TradeBody = {
        securityId: security.securityId,
        side,
        quantity,
        price,
        tradeDate,
        ...(fees !== "" ? { fees } : {}),
        ...(settleDate !== "" ? { settleDate } : {}),
        ...(note.trim() !== "" ? { note: note.trim() } : {}),
      };
      const base = `/api/portfolio/${encodeURIComponent(portfolioId)}/trades`;
      const result = amending
        ? await api.post<TradeResult>(`${base}/${encodeURIComponent(amending.tradeId)}/amend`, { ...body, version: amending.version })
        : await api.post<TradeResult>(base, body);
      const verb = amending ? "Amended to" : "Booked";
      setPending(null);
      setMessage({ kind: "success", text: confirmationText(verb, result.trade, result.position) });
      if (!amending) {
        setQuantity("");
        setPrice("");
        setFees("");
        setSettleDate("");
        setNote("");
      }
      onDone(result, verb);
    } catch (err) {
      // The typed values stay, so the user can fix the line or refresh and try again.
      setPending(null);
      setMessage({ kind: "error", text: errorText(err, { versioned: !!amending }) });
    } finally {
      setBusy(false);
    }
  };

  const edited = <T,>(set: (v: T) => void) => (v: T) => {
    setPending(null);
    set(v);
  };

  return (
    <form className="ui-form" onSubmit={(e) => void submit(e)} aria-label={amending ? "Amend trade" : "New trade"}>
      <Select label="Side" value={side} onChange={(v) => edited(setSide)(v as TradeSide)} options={SIDES} />
      <SecurityPicker
        value={security}
        onChange={(s) => {
          touchedSecurity.current = true;
          edited(setSecurity)(s);
        }}
        hint="Not listed? US tickers appear automatically. For other markets an admin adds it with SEC ADD."
        autoFocus={!security}
      />
      <NumberField label="Quantity" value={quantity} onChange={edited(setQuantity)} autoFocus={!!security} />
      <NumberField label="Price" value={price} onChange={edited(setPrice)} />
      <NumberField label="Fees" value={fees} onChange={edited(setFees)} placeholder="0" />
      <DateField label="Trade date" value={tradeDate} onChange={edited(setTradeDate)} max={todayUk()} />
      <DateField label="Settle date" value={settleDate} onChange={edited(setSettleDate)} optional hint="Blank means auto, T+2 business days." />
      <TextField label="Note" value={note} onChange={edited(setNote)} maxLength={500} />
      {impact && (
        <div className="muted" style={{ fontSize: 11, margin: "4px 0" }} data-testid="pretrade-impact">
          Pre-trade: notional {impact.tradeNotional.toLocaleString("en-GB", { maximumFractionDigits: 2 })} {security?.currency ?? ""},
          post qty {impact.newQty.toLocaleString("en-GB", { maximumFractionDigits: 4 })}
          {impact.postWeightPct !== null ? `, est. weight ${impact.postWeightPct.toFixed(1)}%` : ""}
          {impact.limitBreaches.length > 0 && (
            <span style={{ color: "var(--color-down)", fontWeight: "bold", marginLeft: 8 }}>
              {impact.limitBreaches.join(" | ")}
            </span>
          )}
        </div>
      )}
      <div className="ui-form-actions">
        <Button type="submit" primary disabled={busy}>
          {pending === fingerprint ? (amending ? "Amend it" : "Book it") : amending ? "Amend" : "Book"}
        </Button>
        {onCancel && <Button onClick={onCancel}>Close</Button>}
      </div>
      <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
    </form>
  );
}
