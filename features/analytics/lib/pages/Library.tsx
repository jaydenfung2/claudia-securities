import { useState } from "react";
import { api, errorText, useApi, useConnectivityStore } from "@shared/api";
import { useHasRole } from "@shared/auth";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatTimestamp } from "@shared/format";
import { openExternalUrl } from "@shared/platform";
import {
  Button, type Column, DataTable, EmptyState, ErrorState, FormMessage,
  LoadingRows, Select, TextField, useWindowStatus,
} from "@shared/ui";
import { isDriveLink, LINK_KINDS, type LibraryLink } from "../types";

const kinds = LINK_KINDS.map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));

export default function Library({ ticker }: FeaturePageProps) {
  const res = useApi<{ links: LibraryLink[] }>("/api/lib");
  const canWrite = useHasRole("research");
  const online = useConnectivityStore((s) => s.online);
  const [adding, setAdding] = useState(false);
  const [symbol, setSymbol] = useState("");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("model");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const active = ticker?.trim().toUpperCase() ?? "";
  const rows = (res.data?.links ?? []).filter((link) => !active || link.symbol === active);
  useWindowStatus({ source: "Team links", rows: rows.length, updatedAt: res.updatedAt });

  async function save(archive?: LibraryLink) {
    if (!canWrite || !online || busy) return;
    setBusy(true);
    setError("");
    try {
      if (archive) {
        await api.delete(`/api/lib/${archive.id}?version=${archive.version}`);
        setConfirmId(null);
      } else {
        await api.post("/api/lib", { symbol, title, kind, url });
        setAdding(false);
        setTitle("");
        setUrl("");
        setSymbol("");
      }
      res.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<LibraryLink>[] = [
    { key: "symbol", header: "Ticker", sortValue: (l) => l.symbol, render: (l) => l.symbol || "Fund" },
    {
      key: "title", header: "Document or folder", sortValue: (l) => l.title,
      render: (l) => (
        <button className="rs-link" type="button" title={l.url} onClick={() => {
          setError("");
          void openExternalUrl(l.url).catch((e: unknown) => setError(errorText(e)));
        }}>{l.title}</button>
      ),
    },
    { key: "kind", header: "Type", sortValue: (l) => l.kind, render: (l) => l.kind },
    { key: "by", header: "Shared by", sortValue: (l) => l.createdBy, render: (l) => l.createdBy },
    { key: "date", header: "Added (UK)", sortValue: (l) => l.createdAt, render: (l) => formatTimestamp(l.createdAt) },
  ];
  if (canWrite) {
    columns.push({
      key: "archive", header: "Team link",
      render: (l) => confirmId === l.id ? (
        <div className="rs-actions">
          <Button disabled={!online || busy} onClick={() => void save(l)}>Archive for everyone</Button>
          <Button disabled={busy} onClick={() => setConfirmId(null)}>Cancel</Button>
        </div>
      ) : <Button disabled={!online || busy} onClick={() => setConfirmId(l.id)}>Archive</Button>,
    });
  }

  return (
    <div>
      <div className="rs-head">
        <h2 className="rs-head__title">Research library · {active || "All companies"}</h2>
        <div className="rs-actions">
          <Button onClick={res.reload} disabled={res.loading}>Refresh</Button>
          {canWrite && !adding && (
            <Button primary disabled={!online || busy} onClick={() => { setSymbol(active); setAdding(true); setError(""); }}>Add link</Button>
          )}
        </div>
      </div>
      <p className="rs-note">Files stay in OneDrive. Everyone on the team can see the links. Microsoft controls access to each file.</p>
      {canWrite && adding && (
        <form className="rs-card" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <TextField label="Ticker" value={symbol} disabled={!!active || busy} onChange={setSymbol}
            placeholder="Leave blank for fund-wide research" maxLength={30} />
          <Select label="Type" value={kind} onChange={setKind} options={kinds} disabled={busy} />
          <TextField label="Title" value={title} onChange={setTitle} maxLength={200} disabled={busy} />
          <TextField label="Sharing link" value={url} onChange={setUrl} maxLength={4096} disabled={busy}
            placeholder="Paste a OneDrive or SharePoint link" hint="In OneDrive, copy a link for people with existing access." />
          {url.trim() && !isDriveLink(url.trim()) && <FormMessage kind="error">Use an HTTPS OneDrive or SharePoint link.</FormMessage>}
          <div className="rs-actions">
            <Button primary type="submit" disabled={!online || busy || !title.trim() || !isDriveLink(url.trim())}>Save link</Button>
            <Button disabled={busy} onClick={() => { setAdding(false); setError(""); setUrl(""); setTitle(""); setSymbol(""); }}>Cancel</Button>
          </div>
        </form>
      )}
      {error && <FormMessage kind="error">{error}</FormMessage>}
      {res.error ? <ErrorState message={errorText(res.error)} onRetry={res.reload} />
        : res.loading && !res.data ? <LoadingRows rows={4} />
        : rows.length === 0 ? <EmptyState>No links shared {active ? `for ${active}` : "yet"}.</EmptyState>
        : <DataTable label="Research links" columns={columns} rows={rows} rowKey={(l) => l.id} filterable />}
    </div>
  );
}
