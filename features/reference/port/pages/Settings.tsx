import { useEffect, useState, type FormEvent } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { api, errorText, refreshPortfolio, usePortfolio } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { Button, DateField, ErrorState, FormMessage, LoadingRows, NumberField, TextField, useWindowStatus } from "@shared/ui";

export default function Settings(_props: FeaturePageProps) {
  void _props;
  const canEdit = useHasRole("trade");
  const { portfolio, error: pError, retry } = usePortfolio();

  const [startingCapital, setStartingCapital] = useState("10000");
  const [inceptionDate, setInceptionDate] = useState("");
  const [benchmarkSymbol, setBenchmarkSymbol] = useState("SPY");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  useEffect(() => {
    if (!portfolio) return;
    setStartingCapital(portfolio.startingCapital ?? "10000");
    setInceptionDate(portfolio.inceptionDate ?? "");
    setBenchmarkSymbol(portfolio.benchmarkSymbol ?? "SPY");
  }, [portfolio]);

  useWindowStatus({ source: "portfolio settings", rows: null, updatedAt: null });

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (!portfolio) return <LoadingRows rows={3} />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const cap = Number(startingCapital);
    if (!Number.isFinite(cap) || cap <= 0) {
      setMsg({ kind: "error", text: "Starting capital must be above zero." });
      return;
    }
    const bench = benchmarkSymbol.trim().toUpperCase();
    if (!bench) {
      setMsg({ kind: "error", text: "Enter a benchmark symbol (e.g. SPY)." });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await api.patch(`/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}`, {
        version: portfolio.version ?? 1,
        startingCapital: startingCapital.trim(),
        inceptionDate: inceptionDate.trim() || null,
        benchmarkSymbol: bench,
      });
      refreshPortfolio();
      setMsg({ kind: "success", text: `Saved settings: start £${cap.toLocaleString("en-GB")}, benchmark ${bench}.` });
    } catch (err) {
      setMsg({ kind: "error", text: errorText(err, { versioned: true }) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Portfolio Settings — {portfolio.name}</h2>
          <div className="rs-head__sub">Base currency: {portfolio.baseCurrency} · Version {portfolio.version ?? 1}</div>
        </div>
      </div>

      {!canEdit && <p>{noPermissionText("trade")}</p>}

      <form className="ui-form" onSubmit={(e) => void submit(e)} aria-label="Portfolio settings">
        <NumberField
          label="Starting capital (GBP)"
          value={startingCapital}
          onChange={setStartingCapital}
          disabled={!canEdit}
          hint="Base cash before any booked trades (default £10,000)."
        />
        <DateField
          label="Inception date"
          value={inceptionDate}
          onChange={setInceptionDate}
          optional
          disabled={!canEdit}
          hint="Start date for indexed NAV vs benchmark comparison."
        />
        <TextField
          label="Default benchmark"
          value={benchmarkSymbol}
          onChange={setBenchmarkSymbol}
          maxLength={20}
          disabled={!canEdit}
          hint="Ticker symbol used on PORT and ATTR (e.g. SPY, QQQ, IWV)."
        />
        {canEdit && (
          <div className="ui-form-actions">
            <Button type="submit" primary disabled={busy}>
              Save settings
            </Button>
          </div>
        )}
        <FormMessage kind={msg?.kind ?? "info"}>{msg?.text ?? ""}</FormMessage>
      </form>
    </div>
  );
}
