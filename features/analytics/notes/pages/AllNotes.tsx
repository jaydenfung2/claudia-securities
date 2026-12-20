import { useCallback, useEffect, useMemo, useState } from "react";
import { api, errorText, useConnectivityStore } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatTimestamp } from "@shared/format";
import { openExternalUrl } from "@shared/platform";
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingRows,
  useOpenCommand,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
} from "@shared/ui";
import { filterUnifiedNotes, normalizeUnifiedNotes } from "../notesLib";
import {
  UNIFIED_NOTE_SOURCES,
  type NoteDoc,
  type RawErnNote,
  type RawMacroNote,
  type RawNewsPin,
  type RawThesisMemo,
  type UnifiedNote,
  type UnifiedNoteSource,
} from "../types";
import "../notes.css";

interface SourceFailure {
  source: UnifiedNoteSource;
  message: string;
}

export default function AllNotes({ ticker, options }: FeaturePageProps) {
  const openCommand = useOpenCommand();
  const setActiveTicker = useSetActiveTicker();
  const setSubpage = useSetSubpage();
  const reconnects = useConnectivityStore((s) => s.reconnects);

  const [items, setItems] = useState<UnifiedNote[]>([]);
  const [failures, setFailures] = useState<SourceFailure[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const [sourceFilter, setSourceFilter] = useState<UnifiedNoteSource | "ALL">("ALL");
  const [symbolFilter, setSymbolFilter] = useState<string>(ticker ? ticker.toUpperCase() : "");
  const [authorFilter, setAuthorFilter] = useState("");
  const [query, setQuery] = useState(options["q"] ?? "");

  useEffect(() => {
    if (ticker) setSymbolFilter(ticker.toUpperCase());
  }, [ticker]);

  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.allSettled([
      api.get<{ docs: NoteDoc[] }>("/api/notes/docs"),
      api.get<{ memos: RawThesisMemo[] }>("/api/thesis/memos"),
      api.get<{ notes: RawErnNote[] }>("/api/ern/notes"),
      api.get<{ notes: RawMacroNote[] }>("/api/macro/notes"),
      api.get<{ pins: RawNewsPin[] }>("/api/news/pins"),
    ]).then(([notesRes, thesisRes, ernRes, macroRes, newsRes]) => {
      if (cancelled) return;
      const fails: SourceFailure[] = [];
      const notesDocs = notesRes.status === "fulfilled" ? notesRes.value.docs ?? [] : [];
      if (notesRes.status === "rejected") fails.push({ source: "NOTES", message: errorText(notesRes.reason) });

      const thesisMemos = thesisRes.status === "fulfilled" ? thesisRes.value.memos ?? [] : [];
      if (thesisRes.status === "rejected") fails.push({ source: "THESIS", message: errorText(thesisRes.reason) });

      const ernNotes = ernRes.status === "fulfilled" ? ernRes.value.notes ?? [] : [];
      if (ernRes.status === "rejected") fails.push({ source: "ERN", message: errorText(ernRes.reason) });

      const macroNotes = macroRes.status === "fulfilled" ? macroRes.value.notes ?? [] : [];
      if (macroRes.status === "rejected") fails.push({ source: "MACRO", message: errorText(macroRes.reason) });

      const newsPins = newsRes.status === "fulfilled" ? newsRes.value.pins ?? [] : [];
      if (newsRes.status === "rejected") fails.push({ source: "NEWS", message: errorText(newsRes.reason) });

      setItems(normalizeUnifiedNotes({ notesDocs, thesisMemos, ernNotes, macroNotes, newsPins }));
      setFailures(fails);
      setUpdatedAt(new Date().toISOString());
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [tick, reconnects]);

  const filtered = useMemo(
    () =>
      filterUnifiedNotes(items, {
        source: sourceFilter,
        symbol: symbolFilter,
        author: authorFilter,
        q: query,
      }),
    [items, sourceFilter, symbolFilter, authorFilter, query],
  );

  const sourceCounts = useMemo(() => {
    const counts: Record<UnifiedNoteSource, number> = { NOTES: 0, THESIS: 0, ERN: 0, MACRO: 0, NEWS: 0 };
    for (const item of items) counts[item.source] += 1;
    return counts;
  }, [items]);

  const authors = useMemo(() => {
    const s = new Set<string>();
    for (const item of items) if (item.author) s.add(item.author);
    return [...s].sort();
  }, [items]);

  useWindowStatus({
    source: "Unified terminal notes feed (NOTES, THESIS, ERN, MACRO, NEWS)",
    rows: filtered.length,
    updatedAt,
    stale: failures.length > 0,
  });

  const allFailed = !loading && items.length === 0 && failures.length === 5;

  return (
    <div className="nt-root">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">All Terminal Notes</h2>
          <span className="rs-head__sub">
            Unified timeline across NOTES, THESIS memos, ERN notes, MACRO notes, and NEWS pins.
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={reload} disabled={loading}>
            Refresh
          </Button>
          <Button onClick={() => setSubpage("")}>Workspace</Button>
          <Button onClick={() => setSubpage("SCRATCH")}>Scratchpad</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group">
          <span className="rs-group__label">Source</span>
          <Button
            className={sourceFilter === "ALL" ? "rs-on" : undefined}
            onClick={() => setSourceFilter("ALL")}
          >
            ALL ({items.length})
          </Button>
          {UNIFIED_NOTE_SOURCES.map((src) => (
            <Button
              key={src}
              className={sourceFilter === src ? "rs-on" : undefined}
              onClick={() => setSourceFilter(src)}
            >
              {src} ({sourceCounts[src]})
            </Button>
          ))}
        </div>

        <label className="nt-field">
          <span className="nt-field__label">Search</span>
          <input
            type="text"
            className="nt-side-input"
            placeholder="Title, text, ticker…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>

        <label className="nt-field">
          <span className="nt-field__label">Ticker</span>
          <input
            type="text"
            className="nt-side-input"
            placeholder="e.g. NVDA"
            value={symbolFilter}
            onChange={(e) => setSymbolFilter(e.target.value.toUpperCase())}
          />
        </label>

        <label className="nt-field">
          <span className="nt-field__label">Author</span>
          <select
            className="nt-side-input"
            value={authorFilter}
            onChange={(e) => setAuthorFilter(e.target.value)}
          >
            <option value="">All authors</option>
            {authors.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
      </div>

      {failures.length > 0 && !allFailed ? (
        <div className="nt-banner nt-banner--warn" role="status">
          <span>
            Partial feed — unavailable:{" "}
            {failures.map((f) => `${f.source} (${f.message})`).join(" · ")}
          </span>
          <Button onClick={reload}>Retry</Button>
        </div>
      ) : null}

      {loading ? (
        <LoadingRows rows={6} />
      ) : allFailed ? (
        <ErrorState message="Could not load any note sources." onRetry={reload} />
      ) : filtered.length === 0 ? (
        <EmptyState>
          {items.length === 0
            ? "No terminal notes yet. Create one in NOTES or add a thesis/earnings/macro note or news pin."
            : "No matching terminal notes. Adjust the source, ticker, author, or search filter."}
        </EmptyState>
      ) : (
        <div className="nt-timeline">
          {filtered.map((item) => (
            <article key={item.uid} className="nt-feed-card">
              <div className="nt-feed-card__top">
                <div className="rs-actions">
                  <span className="rs-tag rs-tag--accent">{item.source}</span>
                  <span className="rs-tag">{item.badge}</span>
                  <strong className="nt-feed-card__title">{item.title}</strong>
                </div>
                <div className="rs-actions">
                  {item.url ? (
                    <button
                      type="button"
                      className="rs-link"
                      onClick={() => void openExternalUrl(item.url!)}
                    >
                      Source link
                    </button>
                  ) : null}
                  <Button
                    onClick={() =>
                      openCommand(item.command, {
                        ticker: item.ticker,
                        subpage: item.subpage,
                        options: item.options,
                      })
                    }
                  >
                    Open {item.command}
                  </Button>
                </div>
              </div>

              {item.preview ? <div className="nt-feed-card__preview">{item.preview}</div> : null}

              <div className="nt-feed-card__meta">
                <span>{formatTimestamp(item.timestamp)}</span>
                <span>by {item.author}</span>
                {item.symbols.length > 0 ? (
                  <span className="nt-chips">
                    {item.symbols.map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        className="nt-chip__sym"
                        title={`Set active ticker to ${sym}`}
                        onClick={() => {
                          setActiveTicker(sym);
                          setSymbolFilter(sym);
                        }}
                      >
                        {sym}
                      </button>
                    ))}
                  </span>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
