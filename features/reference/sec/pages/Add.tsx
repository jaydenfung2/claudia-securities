import { useState, type FormEvent } from "react";
import { api, errorText } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { Button, FormMessage, Select, TextField, useWindowStatus } from "@shared/ui";
import { ASSET_CLASSES, EXCHANGES, ISIN_RE, type Security } from "../types";

export default function Add() {
  const isAdmin = useHasRole("admin");
  useWindowStatus({ source: "securities" });
  const [symbol, setSymbol] = useState("");
  const [exchange, setExchange] = useState<string>(EXCHANGES[0].value);
  const [name, setName] = useState("");
  const [assetClass, setAssetClass] = useState<string>("equity");
  const [currency, setCurrency] = useState("");
  const [isin, setIsin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  if (!isAdmin) return <div className="page"><p>{noPermissionText("admin")}</p></div>;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const sym = symbol.trim().toUpperCase();
    const ccy = currency.trim().toUpperCase();
    const isinText = isin.trim().toUpperCase();
    if (sym === "") return setMessage({ kind: "error", text: "Enter a symbol." });
    if (name.trim() === "") return setMessage({ kind: "error", text: "Enter a name." });
    if (!/^[A-Z]{3}$/.test(ccy)) return setMessage({ kind: "error", text: "Currency is a 3-letter code such as USD." });
    if (isinText !== "" && !ISIN_RE.test(isinText)) {
      return setMessage({ kind: "error", text: "ISIN is 12 characters, e.g. US5949181045." });
    }
    setBusy(true);
    try {
      const created = await api.post<Security>("/api/securities", {
        symbol: sym,
        exchange,
        name: name.trim(),
        assetClass,
        currency: ccy,
        ...(isinText !== "" ? { isin: isinText } : {}),
      });
      setMessage({ kind: "success", text: `Added ${created.symbol} on ${created.exchange}.` });
      setSymbol("");
      setName("");
      setCurrency("");
      setIsin("");
    } catch (err) {
      // Duplicate symbol on the same exchange (409) shows the server's one line. Input stays.
      setMessage({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <p className="muted">
        US tickers are already in the directory and are added automatically when you first trade them. Use this for securities not in the directory, for example London stocks.
      </p>
      <form className="ui-form" onSubmit={(e) => void submit(e)}>
        <TextField label="Symbol" value={symbol} onChange={(v) => setSymbol(v.toUpperCase())} maxLength={20} autoFocus />
        <Select label="Exchange" value={exchange} onChange={setExchange} options={[...EXCHANGES]} />
        <TextField label="Name" value={name} onChange={setName} maxLength={200} />
        <Select label="Asset class" value={assetClass} onChange={setAssetClass} options={ASSET_CLASSES.map((a) => ({ value: a, label: a }))} />
        <TextField label="Currency" value={currency} onChange={(v) => setCurrency(v.toUpperCase())} maxLength={3} placeholder="USD" hint="London prices are in pence: use GBX" />
        <TextField label="ISIN" value={isin} onChange={(v) => setIsin(v.toUpperCase())} maxLength={12} hint="Optional" />
        <div className="ui-form-actions">
          <Button type="submit" primary disabled={busy}>Add security</Button>
        </div>
        <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
      </form>
    </div>
  );
}
