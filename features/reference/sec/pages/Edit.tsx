import { useEffect, useState, type FormEvent } from "react";
import { api, errorText, isConflict, useApi } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import {
  Button,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  Select,
  TextField,
  useWindowStatus,
} from "@shared/ui";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { ASSET_CLASSES, ISIN_RE, type Security } from "../types";

function EditForm({ security, onSaved, onRefresh }: { security: Security; onSaved: (s: Security) => void; onRefresh: () => void }) {
  const [name, setName] = useState(security.name);
  const [isin, setIsin] = useState(security.isin ?? "");
  const [assetClass, setAssetClass] = useState(security.assetClass);
  const [active, setActive] = useState(security.active ? "yes" : "no");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [conflict, setConflict] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const isinText = isin.trim().toUpperCase();
    if (name.trim() === "") return setMessage({ kind: "error", text: "Enter a name." });
    if (isinText !== "" && !ISIN_RE.test(isinText)) {
      return setMessage({ kind: "error", text: "ISIN is 12 characters, e.g. US5949181045." });
    }
    const body: Record<string, unknown> = { version: security.version };
    if (name.trim() !== security.name) body["name"] = name.trim();
    if (isinText !== (security.isin ?? "")) body["isin"] = isinText === "" ? null : isinText;
    if (assetClass !== security.assetClass) body["assetClass"] = assetClass;
    if ((active === "yes") !== security.active) body["active"] = active === "yes";
    if (Object.keys(body).length === 1) return setMessage({ kind: "error", text: "Nothing has changed." });
    setBusy(true);
    setConflict(false);
    try {
      const saved = await api.patch<Security>(`/api/securities/${encodeURIComponent(security.securityId)}`, body);
      setMessage({ kind: "success", text: `Saved ${saved.symbol}.` });
      onSaved(saved);
    } catch (err) {
      // On a stale version the typed values stay; Refresh loads the other version.
      setConflict(isConflict(err));
      setMessage({ kind: "error", text: errorText(err, { versioned: true }) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="ui-form" onSubmit={(e) => void submit(e)}>
      <TextField label="Symbol" value={security.symbol} onChange={() => undefined} disabled hint="A ticker change is a corporate action." />
      <TextField label="Exchange" value={security.exchange} onChange={() => undefined} disabled />
      <TextField label="Currency" value={security.currency} onChange={() => undefined} disabled />
      <TextField label="Name" value={name} onChange={setName} maxLength={200} autoFocus />
      <Select label="Asset class" value={assetClass} onChange={setAssetClass} options={ASSET_CLASSES.map((a) => ({ value: a, label: a }))} />
      <TextField label="ISIN" value={isin} onChange={(v) => setIsin(v.toUpperCase())} maxLength={12} />
      <Select label="Active" value={active} onChange={setActive} options={[{ value: "yes", label: "yes" }, { value: "no", label: "no" }]} />
      <div className="ui-form-actions">
        <Button type="submit" primary disabled={busy}>Save</Button>
        {conflict && <Button onClick={onRefresh}>Refresh</Button>}
      </div>
      <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
    </form>
  );
}

export default function Edit({ ticker }: FeaturePageProps) {
  const isAdmin = useHasRole("admin");
  const { data, updatedAt, loading, error, reload } = useApi<Security[]>(
    isAdmin && ticker ? `/api/securities/resolve/${encodeURIComponent(ticker)}` : null,
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const [saved, setSaved] = useState<Security | null>(null);
  useWindowStatus({ source: "securities", rows: data?.length ?? null, updatedAt });
  useEffect(() => setSaved(null), [data]);

  if (!isAdmin) return <div className="page"><p>{noPermissionText("admin")}</p></div>;
  if (!ticker) return <EmptyState>Edit needs a ticker. Type SEC VOD EDIT.</EmptyState>;
  if (loading && !data) return <LoadingRows rows={6} />;
  if (error?.status === 404) return <EmptyState>No security {ticker}. Add it with SEC NEW.</EmptyState>;
  if (error && !data) return <ErrorState message="Could not load this security." details={error.message} onRetry={reload} />;
  if (!data || data.length === 0) return <EmptyState>No security {ticker}. Add it with SEC NEW.</EmptyState>;

  const picked = data.find((s) => s.securityId === chosen) ?? data[0];
  if (!picked) return null;
  const security = saved && saved.securityId === picked.securityId ? saved : picked;
  return (
    <div className="page">
      {data.length > 1 && (
        <div className="ui-form">
          <Select
            label="Exchange"
            value={picked.securityId}
            onChange={setChosen}
            options={data.map((s) => ({ value: s.securityId, label: `${s.symbol} ${s.exchange}` }))}
          />
        </div>
      )}
      <EditForm
        key={`${security.securityId}:${updatedAt ?? ""}`}
        security={security}
        onSaved={setSaved}
        onRefresh={() => {
          setSaved(null);
          reload();
        }}
      />
    </div>
  );
}
