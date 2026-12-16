import { useEffect, useMemo, useState } from "react";
import { api, errorText, priceKeyOf } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useHistory, useListing, usePrices } from "@shared/market";
import {
  Button,
  FormMessage,
  NumberField,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  XyChart,
} from "@shared/ui";
import { buildPayoff, dailyReturns, regressReturns, type PayoffStructure } from "../math";

const STRUCTURES: { id: PayoffStructure; label: string }[] = [
  { id: "put", label: "Protective Put" },
  { id: "collar", label: "Collar (Put + Short Call)" },
  { id: "put_spread", label: "Put Spread" },
  { id: "pair", label: "Beta Short Pair" },
];

const fmtUsd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-GB", { maximumFractionDigits: 0 })}`;

export default function Payoff({ ticker, options }: FeaturePageProps) {
  const structure: PayoffStructure =
    STRUCTURES.find((s) => s.id === (options["structure"] ?? "").toLowerCase())?.id ?? "collar";
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const listing = useListing(ticker);
  const hist = useHistory(listing.listing?.listingId ?? null);
  const prices = usePrices(listing.listing ? [priceKeyOf(listing.listing)] : []);

  const [spotStr, setSpotStr] = useState("100");
  const [sharesStr, setSharesStr] = useState("1000");
  const [putPctStr, setPutPctStr] = useState("90");
  const [lowerPutPctStr, setLowerPutPctStr] = useState("75");
  const [callPctStr, setCallPctStr] = useState("115");
  const [daysStr, setDaysStr] = useState("90");
  const [volPctStr, setVolPctStr] = useState("35");
  const [ratePctStr, setRatePctStr] = useState("4.5");
  const [note, setNote] = useState("");
  const [saveMsg, setSaveMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    const quotePx = listing.listing ? Number(prices.quotes[priceKeyOf(listing.listing)]?.price) : NaN;
    const lastBar = hist.data?.bars.at(-1)?.close;
    const liveSpot = Number.isFinite(quotePx) && quotePx > 0 ? quotePx : lastBar;
    if (liveSpot && liveSpot > 0) setSpotStr(liveSpot.toFixed(2));
  }, [listing.listing, prices.quotes, hist.data]);

  useEffect(() => {
    const bars = hist.data?.bars ?? [];
    if (bars.length < 30) return;
    const r = dailyReturns(bars).slice(-126).map((p) => p.r);
    const stats = regressReturns(r, r);
    if (stats && Number.isFinite(stats.assetVol) && stats.assetVol > 0.05) {
      setVolPctStr((stats.assetVol * 100).toFixed(1));
    }
  }, [hist.data]);

  const spot = Math.max(0.01, Number(spotStr) || 100);
  const shares = Math.max(1, Number(sharesStr) || 1000);
  const putStrike = spot * ((Number(putPctStr) || 90) / 100);
  const lowerPutStrike = spot * ((Number(lowerPutPctStr) || 75) / 100);
  const callStrike = spot * ((Number(callPctStr) || 115) / 100);
  const days = Math.max(1, Number(daysStr) || 90);
  const vol = Math.max(0.01, (Number(volPctStr) || 35) / 100);
  const rate = Math.max(0, (Number(ratePctStr) || 4.5) / 100);

  const payoff = useMemo(
    () =>
      buildPayoff({
        structure,
        spot,
        shares,
        putStrike,
        lowerPutStrike,
        callStrike,
        days,
        vol,
        rate,
      }),
    [structure, spot, shares, putStrike, lowerPutStrike, callStrike, days, vol, rate],
  );

  useWindowStatus({
    source: "Black-Scholes expiry payoff model",
    rows: null,
    updatedAt: null,
    stale: false,
  });

  const saveScenario = async () => {
    setSaveMsg(null);
    try {
      await api.post("/api/hedge/scenarios", {
        ticker: ticker ?? null,
        name: `${ticker ?? "CUSTOM"} ${structure.replace("_", " ")} ${days}d (${putPctStr}%/${callPctStr}%)`,
        kind: structure,
        hedgeSymbol: ticker ?? "SPY",
        notional: spot * shares,
        hedgeRatio: Number((1 - payoff.netDelta).toFixed(3)),
        params: { spot, shares, putStrike, lowerPutStrike, callStrike, days, vol, rate, netCostTotal: payoff.netCostTotal },
        note: note.trim() || null,
      });
      setNote("");
      setSaveMsg({ kind: "success", text: "Saved hedge payoff scenario to team book." });
    } catch (e) {
      setSaveMsg({ kind: "error", text: errorText(e) });
    }
  };

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Hedge Payoff Modeler{ticker ? ` — ${ticker}` : ""}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Hedge Sizing</Button>
          <Button onClick={() => setSubpage("CORR")}>Correlation Matrix</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Hedge structure">
          <span className="rs-group__label">Structure</span>
          {STRUCTURES.map((s) => (
            <Button key={s.id} className={structure === s.id ? "rs-on" : ""} onClick={() => setOptions({ structure: s.id })}>
              {s.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="rs-grid2">
        <div className="ui-form">
          <NumberField label="Spot price" value={spotStr} onChange={setSpotStr} />
          <NumberField label="Long shares" value={sharesStr} onChange={setSharesStr} />
          <NumberField label="Tenor (days)" value={daysStr} onChange={setDaysStr} />
          <NumberField label="Implied Vol (%)" value={volPctStr} onChange={setVolPctStr} />
        </div>
        <div className="ui-form">
          {structure !== "pair" && <NumberField label="Long Put strike (% spot)" value={putPctStr} onChange={setPutPctStr} hint={`$${putStrike.toFixed(2)}`} />}
          {structure === "put_spread" && <NumberField label="Short Put strike (% spot)" value={lowerPutPctStr} onChange={setLowerPutPctStr} hint={`$${lowerPutStrike.toFixed(2)}`} />}
          {structure === "collar" && <NumberField label="Short Call cap (% spot)" value={callPctStr} onChange={setCallPctStr} hint={`$${callStrike.toFixed(2)}`} />}
          <NumberField label="Risk-free rate (%)" value={ratePctStr} onChange={setRatePctStr} />
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Net Premium / Share</span>
          <span className="rs-cell__value">${payoff.netCostPerShare.toFixed(2)} ({payoff.netCostPct.toFixed(2)}%)</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Total Hedge Cost</span>
          <span className="rs-cell__value">{fmtUsd(payoff.netCostTotal)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Net Position Delta</span>
          <span className="rs-cell__value">{payoff.netDelta.toFixed(2)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Breakeven Spot</span>
          <span className="rs-cell__value">{payoff.breakevenSpot ? `$${payoff.breakevenSpot.toFixed(2)}` : "n/a"}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Max Loss</span>
          <span className="rs-cell__value rs-down">{payoff.maxLossTotal !== null ? fmtUsd(payoff.maxLossTotal) : "Uncapped"}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Max Gain</span>
          <span className="rs-cell__value rs-up">{payoff.maxGainTotal !== null ? fmtUsd(payoff.maxGainTotal) : "Uncapped"}</span>
        </div>
      </div>

      <XyChart
        series={[
          { label: "Hedged P&L ($)", tone: "primary", points: payoff.points.map((p) => ({ x: p.spot, y: p.hedged })) },
          { label: "Unhedged Stock P&L ($)", tone: "muted", dashed: true, points: payoff.points.map((p) => ({ x: p.spot, y: p.unhedged })) },
        ]}
        zeroLine
        refX={{ x: spot, label: `Spot $${spot.toFixed(2)}` }}
        xFormat={(x) => `$${x.toFixed(0)}`}
        yFormat={fmtUsd}
        ariaLabel="Expiry payoff comparison chart"
      />

      <div className="rs-card">
        <div className="ui-form">
          <TextField label="Save scenario note" value={note} onChange={setNote} placeholder="Optional thesis / execution note" />
          <div className="rs-actions">
            <Button primary onClick={() => void saveScenario()}>Save scenario to D1</Button>
          </div>
          {saveMsg && <FormMessage kind={saveMsg.kind}>{saveMsg.text}</FormMessage>}
        </div>
      </div>
    </div>
  );
}
