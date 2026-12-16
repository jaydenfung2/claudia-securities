import { useMemo, useState } from "react";
import { api, errorText, useApi, type Filing, type FilingsResponse } from "@shared/api";
import { openExternalUrl } from "@shared/platform";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import { useListing } from "@shared/market";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { INSIDER_FORMS } from "../feed";

export default function Insider({ ticker }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const listing = useListing(ticker);
  const path = listing.listing ? `/api/fundamentals/${encodeURIComponent(listing.listing.listingId)}/filings` : null;
  const res = useApi<FilingsResponse>(path);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const rows = useMemo(
    () => (res.data?.filings ?? []).filter((f) => INSIDER_FORMS.has(f.form.toUpperCase())),
    [res.data],
  );

  useWindowStatus({
    source: "SEC EDGAR Form 4 / 13D / 13G filings",
    rows: rows.length,
    updatedAt: null,
    stale: res.data?.stale ?? false,
  });

  if (!ticker) return <EmptyState>Type NEWS &lt;SYMBOL&gt; INSIDER (e.g. NEWS NVDA INSIDER) to view Form 4 &amp; 13D/13G filings.</EmptyState>;
  if (listing.loading || (res.loading && !res.data)) return <LoadingRows rows={6} />;
  if (listing.unknown || !listing.listing) return <EmptyState>No ticker {ticker} found.</EmptyState>;
  if (res.error && !res.data) return <ErrorState message="Could not load SEC filings." details={res.error.message} onRetry={res.reload} />;

  const pinFiling = async (f: Filing) => {
    setMsg(null);
    try {
      await api.post("/api/news/pins", {
        ticker: listing.listing!.symbol,
        title: `SEC ${f.form}: ${f.description || f.accession}`,
        url: f.url,
        source: "SEC EDGAR",
        publishedAt: `${f.filed}T00:00:00Z`,
        sentiment: "info",
      });
      setMsg({ kind: "success", text: `Pinned ${f.form} (${f.filed}) to team feed.` });
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const cols: Column<Filing>[] = [
    { key: "filed", header: "Filed", render: (f) => formatDay(f.filed) },
    { key: "form", header: "Form", render: (f) => <span className="rs-tag rs-tag--accent">{f.form}</span> },
    { key: "rep", header: "Report Date", render: (f) => (f.reportDate ? formatDay(f.reportDate) : "—") },
    {
      key: "desc",
      header: "Document",
      render: (f) => (
        <a
          className="rs-link"
          href={f.url}
          onClick={(e) => {
            e.preventDefault();
            void openExternalUrl(f.url);
          }}
        >
          {f.description || f.accession}
        </a>
      ),
    },
    { key: "pin", header: "", render: (f) => <Button onClick={() => void pinFiling(f)}>+ Pin</Button> },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Insider &amp; Ownership Filings — {listing.listing.symbol}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Headlines</Button>
          <Button onClick={() => setSubpage("EVENTS")}>8-K Events</Button>
        </div>
      </div>
      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
      {res.data?.reason === "not_us" ? (
        <EmptyState>SEC insider filings are available for US-listed filers only.</EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState>No recent Form 3/4/5 or 13D/13G filings found for {listing.listing.symbol}.</EmptyState>
      ) : (
        <DataTable label="SEC insider and ownership filings" columns={cols} rows={rows} rowKey={(f) => f.accession} />
      )}
    </div>
  );
}
