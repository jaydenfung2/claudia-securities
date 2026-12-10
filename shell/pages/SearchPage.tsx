import { useEffect, useState, type KeyboardEvent } from "react";
import { EmptyState, ErrorState, LoadingRows } from "@shared/ui";
import { searchSecurities, type SecurityHit } from "@shell/commandBar/tickerLookup";
import { useFeedbackStore } from "@shell/feedbackStore";
import { useWindowsStore } from "@shell/windows/windowsStore";
import "./pages.css";

type State =
  | { status: "loading" }
  | { status: "error"; message: string; details: string }
  | { status: "ok"; hits: SecurityHit[] };

function select(hit: SecurityHit): void {
  useWindowsStore.getState().setActiveTicker(hit.symbol);
  useFeedbackStore.getState().notice(`Active ticker ${hit.symbol}`);
}

/** Results of a search for text that was not a command or a known ticker. */
export function SearchPage({ text }: { text: string }) {
  const query = text.trim();
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (query === "") return;
    let cancelled = false;
    setState({ status: "loading" });
    searchSecurities(query).then(
      (hits) => {
        if (!cancelled) setState({ status: "ok", hits });
      },
      (e: unknown) => {
        if (!cancelled) {
          const details = e instanceof Error ? e.message : String(e);
          setState({ status: "error", message: "Search failed.", details });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [query, attempt]);

  function onRowKey(e: KeyboardEvent<HTMLTableRowElement>, hit: SecurityHit) {
    if (e.key === "Enter") {
      e.preventDefault();
      select(hit);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = e.key === "ArrowDown" ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
      if (next instanceof HTMLElement) next.focus();
    }
  }

  let body;
  if (query === "") {
    body = <EmptyState>Type a symbol, name or ISIN, e.g. MSFT.</EmptyState>;
  } else if (state.status === "loading") {
    body = <LoadingRows rows={6} />;
  } else if (state.status === "error") {
    body = <ErrorState message={state.message} details={state.details} onRetry={() => setAttempt((n) => n + 1)} />;
  } else if (state.hits.length === 0) {
    body = <EmptyState>{`No securities match "${query}". Try a symbol, part of a name or an ISIN.`}</EmptyState>;
  } else {
    body = (
      <table className="page__table">
        <caption className="muted">Enter or click a row to make it the active ticker.</caption>
        <thead>
          <tr>
            <th scope="col">Symbol</th>
            <th scope="col">Exchange</th>
            <th scope="col">Name</th>
            <th scope="col">Ccy</th>
          </tr>
        </thead>
        <tbody>
          {state.hits.map((h) => (
            <tr
              key={h.securityId}
              tabIndex={0}
              className="page__row"
              onClick={() => select(h)}
              onKeyDown={(e) => onRowKey(e, h)}
            >
              <td className="page__symbol">{h.symbol}</td>
              <td>{h.exchange}</td>
              <td>{h.name}</td>
              <td>{h.currency}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <div className="page" data-testid="search-page">
      <h2 className="page__heading">Search</h2>
      {query !== "" && <p className="muted">Searched: {text}</p>}
      {body}
    </div>
  );
}
