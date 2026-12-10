import { useMemo, useState } from "react";
import { useApi } from "@shared/api";
import { useHasRole } from "@shared/auth";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  TextField,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import type { Security } from "../types";

const columns = (showActive: boolean): Column<Security>[] => [
  { key: "symbol", header: "Symbol", render: (s) => s.symbol, sortValue: (s) => s.symbol },
  { key: "exchange", header: "Exchange", render: (s) => s.exchange, sortValue: (s) => s.exchange },
  { key: "name", header: "Name", render: (s) => s.name, sortValue: (s) => s.name },
  { key: "assetClass", header: "Asset class", render: (s) => s.assetClass, sortValue: (s) => s.assetClass },
  { key: "currency", header: "Ccy", render: (s) => s.currency, sortValue: (s) => s.currency },
  { key: "isin", header: "ISIN", render: (s) => s.isin ?? "", sortValue: (s) => s.isin ?? "" },
  ...(showActive
    ? [{ key: "active", header: "Active", render: (s: Security) => (s.active ? "yes" : "no") }]
    : []),
];

function matches(s: Security, q: string): boolean {
  const needle = q.trim().toUpperCase();
  if (needle === "") return true;
  return [s.symbol, s.name, s.isin ?? "", s.exchange].some((f) => f.toUpperCase().includes(needle));
}

function Detail({ ticker }: { ticker: string }) {
  const { data, updatedAt, loading, error, reload } = useApi<Security[]>(`/api/securities/resolve/${encodeURIComponent(ticker)}`);
  const isAdmin = useHasRole("admin");
  const openSubpage = useSetSubpage();
  useWindowStatus({ source: "securities", rows: data?.length ?? null, updatedAt });

  if (loading && !data) return <LoadingRows rows={3} />;
  if (error?.status === 404) return <EmptyState>No security {ticker}. Admins add it with SEC ADD.</EmptyState>;
  if (error) return <ErrorState message="Could not load this security." details={error.message} onRetry={reload} />;
  if (!data || data.length === 0) return <EmptyState>No security {ticker}. Admins add it with SEC ADD.</EmptyState>;
  return (
    <div className="page">
      <h2 className="page__heading">{ticker}</h2>
      <DataTable label={`Security ${ticker}`} columns={columns(true)} rows={data} rowKey={(s) => s.securityId} />
      {isAdmin && (
        <p>
          <Button onClick={() => openSubpage("EDIT")}>Edit</Button>
        </p>
      )}
    </div>
  );
}

function Browse() {
  const [query, setQuery] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const setActiveTicker = useSetActiveTicker();
  const isAdmin = useHasRole("admin");
  const openSubpage = useSetSubpage();
  const path = `/api/securities?limit=1000${showInactive ? "&includeInactive=1" : ""}`;
  const { data, updatedAt, loading, error, reload } = useApi<Security[]>(path);
  const rows = useMemo(() => (data ?? []).filter((s) => matches(s, query)), [data, query]);
  useWindowStatus({ source: "securities", rows: data ? rows.length : null, updatedAt });

  let body;
  if (loading && !data) body = <LoadingRows />;
  else if (error && !data) body = <ErrorState message="Could not load securities." details={error.message} onRetry={reload} />;
  else if (data && data.length === 0) {
    body = <EmptyState>No securities yet. An admin adds one with SEC ADD.</EmptyState>;
  } else if (rows.length === 0) body = <EmptyState>No security matches "{query.trim()}".</EmptyState>;
  else {
    body = (
      <DataTable
        label="Securities"
        columns={columns(showInactive)}
        rows={rows}
        rowKey={(s) => s.securityId}
        initialSort={{ key: "symbol", dir: "asc" }}
        onRowClick={(s) => setActiveTicker(s.symbol)}
      />
    );
  }

  return (
    <div className="page">
      <div className="ui-form">
        <TextField label="Search" value={query} onChange={setQuery} placeholder="Symbol, name or ISIN" autoFocus />
        <label className="ui-form-row__label">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive
        </label>
        {isAdmin && (
          <div>
            <Button onClick={() => openSubpage("ADD")}>Add security</Button>
          </div>
        )}
      </div>
      {body}
    </div>
  );
}

export default function List({ ticker }: FeaturePageProps) {
  return ticker ? <Detail ticker={ticker} /> : <Browse />;
}
