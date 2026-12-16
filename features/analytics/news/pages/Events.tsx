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
import { EVENT_FORMS } from "../feed";

export default function Events({ ticker }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const listing = useListing(ticker);
  const path = listing.listing ? `/api/fundamentals/${encodeURIComponent(listing.listing.listingId)}/filings` : null;
  const res = useApi<FilingsResponse>(path);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const rows = useMemo(
    () => (res.data?.filings ?? []).filter((f) => EVENT_FORMS.has(f.form.toUpperCase())),
    [res.data],
  );

  useWindowStatus({
    source: "SEC EDGAR 8-K / 6-K material events",
    rows: rows.length,
    updatedAt: null,
    stale: res.data?.stale ?? false,
  });

  if (!ticker) return <EmptyState>Type NEWS &lt;SYMBOL&gt; EVENTS (e.g. NEWS NVDA EVENTS) to inspect 8-K / 6-K filings.</EmptyState>;
  if (listing.loading || (res.loading && !res.data)) return <LoadingRows rows={6} />;
  if (listing.unknown || !listing.listing) return <EmptyState>No ticker {ticker} found.</EmptyState>;
  if (res.error && !res.data) return <ErrorState message="Could not load SEC events." details={res.error.message} onRetry={res.reload} />;

  const pinFiling = async (f: Filing) => {
    setMsg(null);
    try {
      await api.post("/api/news/pins", {
        ticker: listing.listing!.symbol,
        title: `SEC ${f.form}: ${f.description || f.accession}`,
        url: f.url,
        source: "SEC EDGAR",
        publishedAt: `${f.filed}T00:00:00Z`,
        sentiment: "catalyst",
      });
      setMsg({ kind: "success", text: `Pinned ${f.form} (${f.filed}) as catalyst.` });
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const cols: Column<Filing>[] = [
    { key: "filed", header: "Filed", render: (f) => formatDay(f.filed) },
    { key: "form", header: "Form", render: (f) => <span className="rs-tag rs-tag--accent">{f.form}</span> },
    { key: "rep", header: "Event Date", render: (f) => (f.reportDate ? formatDay(f.reportDate) : "—") },
    {
      key: "desc",
      header: "Filing",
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
        <h2 className="rs-head__title">Material Corporate Events (8-K / 6-K) — {listing.listing.symbol}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Headlines</Button>
          <Button onClick={() => setSubpage("INSIDER")}>Insiders (Form 4)</Button>
        </div>
      </div>
      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
      {res.data?.reason === "not_us" ? (
        <EmptyState>SEC 8-K filings are available for US-listed filers only.</EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState>No recent 8-K, 6-K or offering filings found for {listing.listing.symbol}.</EmptyState>
      ) : (
        <DataTable label="SEC material events" columns={cols} rows={rows} rowKey={(f) => f.accession} />
      )}
    </div>
  );
}
