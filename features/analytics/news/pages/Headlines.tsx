import { useCallback, useEffect, useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import { openExternalUrl } from "@shared/platform";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  Select,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { PIN_SENTIMENTS, type NewsPin, type PinSentiment } from "../types";
import { fetchNewsFeed, type NewsHeadline } from "../feed";

function sentimentClass(s: PinSentiment): string {
  if (s === "bull") return "rs-tag rs-tag--up";
  if (s === "bear" || s === "risk") return "rs-tag rs-tag--down";
  if (s === "catalyst") return "rs-tag rs-tag--accent";
  return "rs-tag";
}

export default function Headlines({ ticker, options }: FeaturePageProps) {
  const defaultQuery = options["q"] ?? (ticker ? `${ticker} stock` : "stock market equities");
  const [query, setQuery] = useState(defaultQuery);
  const [items, setItems] = useState<NewsHeadline[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [sentiment, setSentiment] = useState<PinSentiment>("catalyst");
  const [pinMsg, setPinMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const pinsPath = ticker ? `/api/news/pins?ticker=${encodeURIComponent(ticker)}` : "/api/news/pins";
  const pinsRes = useApi<{ pins: NewsPin[] }>(pinsPath);

  const load = useCallback(async (q: string) => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchNewsFeed(q);
      setItems(list);
      setUpdatedAt(new Date().toISOString());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load news feed.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const next = options["q"] ?? (ticker ? `${ticker} stock` : "stock market equities");
    setQuery(next);
    void load(next);
  }, [options, ticker, load]);

  useWindowStatus({
    source: "Google News RSS + shared team pins",
    rows: items?.length ?? null,
    updatedAt,
    stale: false,
  });

  const pinHeadline = async (h: NewsHeadline) => {
    setPinMsg(null);
    try {
      await api.post("/api/news/pins", {
        ticker: ticker ?? null,
        title: h.title,
        url: h.url,
        source: h.source,
        publishedAt: h.publishedAt,
        sentiment,
      });
      setPinMsg({ kind: "success", text: `Pinned "${h.title.slice(0, 60)}" for the team.` });
      pinsRes.reload();
    } catch (e) {
      setPinMsg({ kind: "error", text: errorText(e) });
    }
  };

  const headlineCols: Column<NewsHeadline>[] = [
    {
      key: "date",
      header: "Date",
      render: (h) => (h.publishedAt ? formatDay(h.publishedAt.slice(0, 10)) : "—"),
    },
    { key: "src", header: "Source", render: (h) => <span className="rs-muted">{h.source}</span> },
    {
      key: "title",
      header: "Headline",
      render: (h) => (
        <a
          className="rs-link"
          href={h.url}
          onClick={(e) => {
            e.preventDefault();
            void openExternalUrl(h.url);
          }}
        >
          {h.title}
        </a>
      ),
    },
    {
      key: "act",
      header: "",
      render: (h) => <Button onClick={() => void pinHeadline(h)}>+ Pin</Button>,
    },
  ];

  const pins = pinsRes.data?.pins ?? [];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">News Feed{ticker ? ` — ${ticker}` : ""}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("INSIDER")}>Insiders (Form 4)</Button>
          <Button onClick={() => setSubpage("EVENTS")}>8-K Events</Button>
        </div>
      </div>

      <form
        className="rs-controls"
        onSubmit={(e) => {
          e.preventDefault();
          setOptions({ q: query.trim() || null });
        }}
      >
        <TextField label="Topic / query" value={query} onChange={setQuery} placeholder="NVDA earnings, Fed rates, tariffs" />
        <Select
          label="Pin tag"
          value={sentiment}
          onChange={(v) => setSentiment(v as PinSentiment)}
          options={PIN_SENTIMENTS.map((s) => ({ value: s, label: s.toUpperCase() }))}
        />
        <Button type="submit" primary>Search</Button>
      </form>

      {pinMsg && <FormMessage kind={pinMsg.kind}>{pinMsg.text}</FormMessage>}

      {pins.length > 0 && (
        <div className="rs-card">
          <h3 className="rs-card__title">Team pinned research ({pins.length})</h3>
          {pins.slice(0, 10).map((p) => (
            <div key={p.pinId} className="rs-actions">
              <span className={sentimentClass(p.sentiment)}>{p.sentiment.toUpperCase()}</span>
              {p.ticker && <strong>{p.ticker}</strong>}
              {p.url ? (
                <a
                  className="rs-link"
                  href={p.url}
                  onClick={(e) => {
                    e.preventDefault();
                    void openExternalUrl(p.url as string);
                  }}
                >
                  {p.title}
                </a>
              ) : (
                <span>{p.title}</span>
              )}
              <span className="rs-note">({p.source} · {p.createdBy})</span>
              <Button
                onClick={async () => {
                  await api.delete(`/api/news/pins/${encodeURIComponent(p.pinId)}`);
                  pinsRes.reload();
                }}
              >
                Unpin
              </Button>
            </div>
          ))}
        </div>
      )}

      {loading && !items ? (
        <LoadingRows rows={8} />
      ) : error && !items ? (
        <ErrorState message="Could not load news headlines." details={error} onRetry={() => void load(query)} />
      ) : !items || items.length === 0 ? (
        <EmptyState>No news items returned for this query.</EmptyState>
      ) : (
        <DataTable label="News headlines" columns={headlineCols} rows={items} rowKey={(h) => h.id} />
      )}
    </div>
  );
}
