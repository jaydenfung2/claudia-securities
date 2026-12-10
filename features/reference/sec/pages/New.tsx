import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, errorText, type SymbolMatch } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { Button, FormMessage, Select, TextField, useWindowStatus } from "@shared/ui";
import { ASSET_CLASSES, EXCHANGES, ISIN_RE, type Security } from "../types";

export const SEARCH_DEBOUNCE_MS = 500;
const MIN_QUERY = 2;

export default function New() {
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
  const [find, setFind] = useState("");
  const [matches, setMatches] = useState<SymbolMatch[]>([]);
  const [active, setActive] = useState(0);
  const [searchError, setSearchError] = useState<string | null>(null);
  // The text last filled in by picking a result, so it does not start a new search.
  const pickedText = useRef<string | null>(null);

  useEffect(() => {
    const q = find.trim();
    if (q.length < MIN_QUERY || q === pickedText.current) {
      setMatches([]);
      setSearchError(null);
      return;
    }
    let ignore = false;
    const timer = setTimeout(() => {
      api.get<SymbolMatch[]>(`/api/market/search?q=${encodeURIComponent(q)}`).then(
        (rows) => {
          if (ignore) return;
          setSearchError(null);
          setMatches(rows);
          setActive(0);
        },
        (err: unknown) => {
          if (ignore) return;
          setMatches([]);
          setSearchError(errorText(err));
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [find]);

  const exchanges: { value: string; label: string }[] = EXCHANGES.some((x) => x.value === exchange)
    ? [...EXCHANGES]
    : [...EXCHANGES, { value: exchange, label: exchange }];

  const pick = (m: SymbolMatch) => {
    if (m.existingSecurityId !== null) return;
    pickedText.current = find.trim();
    setSymbol(m.symbol.toUpperCase());
    setExchange(m.exchange);
    setName(m.name);
    setAssetClass(m.assetClass);
    setCurrency(m.currency.toUpperCase());
    setMatches([]);
    setMessage(null);
  };

  const onFindKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (matches.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, matches.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const m = matches[active];
      if (m) pick(m);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      setMatches([]);
    }
  };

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
      <div className="ui-form" onKeyDown={onFindKey}>
        <TextField
          label="Find"
          value={find}
          onChange={setFind}
          placeholder="Symbol or name"
          hint={searchError ?? "Search Twelve Data to fill the form. Or type it in below."}
        />
        {matches.length > 0 && (
          <ul className="ui-picker__list ui-picker__list--inline" role="listbox" aria-label="Search results">
            {matches.map((m, i) => {
              const exists = m.existingSecurityId !== null;
              return (
                <li
                  key={`${m.symbol}:${m.exchange}`}
                  className={`ui-picker__item${exists ? " ui-picker__item--off" : ""}`}
                  role="option"
                  aria-selected={i === active}
                  aria-disabled={exists}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(m);
                  }}
                >
                  <strong>{m.symbol}</strong>
                  <span className="ui-picker__sub">{m.name}</span>
                  <span>{m.exchange}</span>
                  <span>{m.currency}</span>
                  <span>{m.assetClass}</span>
                  {exists && <span className="muted">In SEC</span>}
                  {!m.livePrices && <span className="muted">Typed prices</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <form className="ui-form" onSubmit={(e) => void submit(e)}>
        <TextField label="Symbol" value={symbol} onChange={(v) => setSymbol(v.toUpperCase())} maxLength={20} autoFocus />
        <Select label="Exchange" value={exchange} onChange={setExchange} options={exchanges} />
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
