import { useState } from "react";
import { useApi, type Filing, type FilingsResponse, type Listing } from "@shared/api";
import { openExternalUrl } from "@shared/platform";
import { formatDay } from "@shared/format";
import { Button, DataTable, EmptyState, ErrorState, LoadingRows, useWindowStatus, type Column } from "@shared/ui";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { fiscalYearEndText, INSIDER_FORMS } from "../fa";
import { ListingGate } from "./ListingGate";

const FILTERS = ["All", "10-K", "10-Q", "8-K", "Insider"] as const;
type FilterKey = (typeof FILTERS)[number];

export function matchesFilter(f: Filing, k: FilterKey): boolean {
  if (k === "All") return true;
  if (k === "Insider") return INSIDER_FORMS.includes(f.form);
  return f.form === k || f.form === `${k}/A`;
}

const columns: Column<Filing>[] = [
  { key: "form", header: "Form", render: (f) => f.form, sortValue: (f) => f.form },
  { key: "filed", header: "Filed", render: (f) => formatDay(f.filed), sortValue: (f) => f.filed },
  { key: "period", header: "Period", render: (f) => (f.reportDate ? formatDay(f.reportDate) : <span className="muted">n/a</span>), sortValue: (f) => f.reportDate },
  { key: "description", header: "Description", render: (f) => f.description },
  {
    key: "link",
    header: "Link",
    render: (f) => (
      <a
        href={f.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          e.preventDefault();
          void openExternalUrl(f.url);
        }}
      >
        Open
      </a>
    ),
  },
];

function FilBody({ listing }: { listing: Listing }) {
  const [filter, setFilter] = useState<FilterKey>("All");
  const res = useApi<FilingsResponse>(`/api/fundamentals/${encodeURIComponent(listing.listingId)}/filings`);
  const r = res.data;
  const latest = r?.filings[0] ?? null;
  useWindowStatus({
    source: latest ? `SEC filings, latest ${latest.form} filed ${formatDay(latest.filed)}` : "SEC filings",
    rows: r ? r.filings.length : null,
    updatedAt: null,
    stale: r?.stale ?? false,
  });

  let message: string | null = null;
  if (r) {
    if (r.reason === "not_us") message = "Filings are for US filers only for now.";
    else if (r.reason === "no_filer") message = "No SEC filer found for this ticker.";
    else if (r.filings.length === 0) message = r.reason === "sec_error" ? "Could not reach the SEC. Try again later." : "No filings found for this security.";
  }
  const rows = r ? r.filings.filter((f) => matchesFilter(f, filter)) : [];
  const fye = fiscalYearEndText(r?.fiscalYearEnd);

  let body;
  if (res.loading && !r) body = <LoadingRows rows={8} />;
  else if (res.error && !r) body = <ErrorState message="Could not load the filings." details={res.error.message} onRetry={res.reload} />;
  else if (!r) body = <LoadingRows rows={8} />;
  else if (message) body = <EmptyState>{message}</EmptyState>;
  else if (rows.length === 0) body = <EmptyState>No {filter} filings in the list.</EmptyState>;
  else body = <DataTable label={`Filings for ${listing.symbol}`} columns={columns} rows={rows} rowKey={(f) => f.accession} />;

  return (
    <div className="page">
      <h2 className="page__subheading">{r?.entityName ?? listing.name} filings</h2>
      {r && !message && (
        <p className="sec-summary">
          {[r.industry, fye ? `Fiscal year ends ${fye}` : null].filter((x): x is string => !!x).join(". ")}
        </p>
      )}
      {r && !message && (
        <div className="sec-controls">
          <div className="sec-group" role="group" aria-label="Form">
            {FILTERS.map((k) => (
              <Button key={k} className={k === filter ? "sec-on" : ""} aria-pressed={k === filter} onClick={() => setFilter(k)}>
                {k}
              </Button>
            ))}
          </div>
        </div>
      )}
      {body}
      {r?.stale && !message && <p className="sec-note">Showing an older copy of the filings list.</p>}
    </div>
  );
}

export default function Fil({ ticker }: FeaturePageProps) {
  return (
    <ListingGate ticker={ticker} usage="SEC <SYMBOL> FIL">
      {(listing) => <FilBody listing={listing} />}
    </ListingGate>
  );
}
