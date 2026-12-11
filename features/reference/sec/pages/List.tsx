import { useEffect, useState } from "react";
import { api, type DirectoryHit } from "@shared/api";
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
import type { SecurityHit } from "@shell/commandBar/tickerLookup";
import Des from "./Des";
import "../sec.css";

export const DEBOUNCE_MS = 250;
export const MAX_RESULTS = 25;

export interface SearchRow {
  key: string;
  symbol: string;
  exchange: string;
  name: string;
  type: string;
  /** In the fund's securities table (held or added). */
  added: boolean;
}

/** Securities first, then directory hits not already listed, de-duplicated by exchange and symbol, at most 25. */
export function mergeHits(own: SecurityHit[], dir: DirectoryHit[]): SearchRow[] {
  const out = new Map<string, SearchRow>();
  for (const s of own) {
    const key = `${s.exchange}:${s.symbol}`;
    if (!out.has(key)) out.set(key, { key, symbol: s.symbol, exchange: s.exchange, name: s.name, type: s.assetClass, added: true });
  }
  for (const d of dir) {
    const key = `${d.exchange}:${d.symbol}`;
    if (out.has(key)) continue;
    out.set(key, { key, symbol: d.symbol, exchange: d.exchange, name: d.name, type: d.assetClass, added: d.securityId !== null });
  }
  return [...out.values()].slice(0, MAX_RESULTS);
}

const columns: Column<SearchRow>[] = [
  { key: "symbol", header: "Symbol", render: (r) => r.symbol },
  { key: "exchange", header: "Exchange", render: (r) => r.exchange },
  { key: "name", header: "Name", render: (r) => r.name },
  { key: "type", header: "Type", render: (r) => r.type },
  { key: "status", header: "Status", render: (r) => (r.added ? "Held/Added" : "") },
];

type Result = { rows: SearchRow[] } | { error: string };

function Search() {
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [result, setResult] = useState<(Result & { term: string }) | null>(null);
  const [tick, setTick] = useState(0);
  const setActiveTicker = useSetActiveTicker();
  const openSubpage = useSetSubpage();
  const isAdmin = useHasRole("admin");

  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (term === "") {
      setResult(null);
      return;
    }
    let cancelled = false;
    const q = encodeURIComponent(term);
    void Promise.allSettled([
      api.get<SecurityHit[]>(`/api/securities/search?q=${q}&limit=${MAX_RESULTS}`),
      api.get<DirectoryHit[]>(`/api/directory/search?q=${q}&limit=${MAX_RESULTS}`),
    ]).then(([own, dir]) => {
      if (cancelled) return;
      if (own.status === "rejected" && dir.status === "rejected") {
        const reason: unknown = own.reason;
        setResult({ term, error: reason instanceof Error ? reason.message : "Something went wrong." });
        return;
      }
      setResult({
        term,
        rows: mergeHits(own.status === "fulfilled" ? own.value : [], dir.status === "fulfilled" ? dir.value : []),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [term, tick]);

  const current = result && result.term === term && term !== "" ? result : null;
  const rows = current && "rows" in current ? current.rows : null;
  useWindowStatus({ source: "securities + directory", rows: rows ? rows.length : null });

  let body;
  if (term === "" && query.trim() === "") body = <p className="muted">Type a symbol or company name to find a ticker.</p>;
  else if (!current) body = <LoadingRows rows={4} />;
  else if ("error" in current) body = <ErrorState message="Could not search." details={current.error} onRetry={() => setTick((n) => n + 1)} />;
  else if (current.rows.length === 0) body = <EmptyState>No ticker matches "{current.term}".</EmptyState>;
  else {
    body = (
      <DataTable
        label="Search results"
        columns={columns}
        rows={current.rows}
        rowKey={(r) => r.key}
        onRowClick={(r) => {
          setActiveTicker(r.symbol);
          openSubpage("DES");
        }}
      />
    );
  }

  return (
    <div className="page">
      <div className="ui-form">
        <TextField label="Search" value={query} onChange={setQuery} placeholder="Symbol or name" autoFocus />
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

export default function List(props: FeaturePageProps) {
  return props.ticker ? <Des {...props} /> : <Search />;
}
