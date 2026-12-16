import { useEffect, useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import type { PolyLink } from "../types";
import { fetchEventBySlug, fmtProb, impliedMultiple } from "../polymarket";

export default function Watch({ ticker }: FeaturePageProps) {
  const path = ticker ? `/api/poly/links?ticker=${encodeURIComponent(ticker)}` : "/api/poly/links";
  const res = useApi<{ links: PolyLink[] }>(path);
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const [odds, setOdds] = useState<Record<string, number | null>>({});
  const [msg, setMsg] = useState<string | null>(null);

  const links = res.data?.links ?? [];

  useEffect(() => {
    const slugs = [...new Set(links.map((l) => l.eventSlug))].slice(0, 15);
    if (slugs.length === 0) return;
    let cancelled = false;
    void Promise.allSettled(slugs.map((s) => fetchEventBySlug(s))).then((settled) => {
      if (cancelled) return;
      const next: Record<string, number | null> = {};
      for (const s of settled) {
        if (s.status !== "fulfilled" || !s.value) continue;
        const ev = s.value;
        next[ev.slug] = ev.markets[0]?.yesProb ?? null;
        for (const m of ev.markets) {
          if (m.id) next[`m:${m.id}`] = m.yesProb;
        }
      }
      setOdds(next);
    });
    return () => {
      cancelled = true;
    };
  }, [links]);

  useWindowStatus({
    source: "Shared team links + Polymarket live odds",
    rows: links.length,
    updatedAt: null,
    stale: false,
  });

  const remove = async (link: PolyLink) => {
    setMsg(null);
    try {
      await api.delete(`/api/poly/links/${encodeURIComponent(link.linkId)}`);
      res.reload();
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  const columns: Column<PolyLink>[] = [
    {
      key: "ticker",
      header: "Ticker",
      render: (l) =>
        l.ticker ? (
          <button type="button" className="rs-link" onClick={() => setActiveTicker(l.ticker as string)}>
            <strong>{l.ticker}</strong>
          </button>
        ) : (
          <span className="rs-tag">BOOK</span>
        ),
    },
    {
      key: "role",
      header: "Role",
      render: (l) => <span className="rs-tag rs-tag--accent">{l.role.toUpperCase()}</span>,
    },
    {
      key: "dir",
      header: "Bias",
      render: (l) => (
        <span className={l.direction === "yes" ? "rs-tag rs-tag--up" : l.direction === "no" ? "rs-tag rs-tag--down" : "rs-tag"}>
          {l.direction.toUpperCase()}
        </span>
      ),
    },
    {
      key: "q",
      header: "Market",
      render: (l) => (
        <button
          type="button"
          className="rs-link"
          onClick={() => {
            setOptions({ slug: l.eventSlug });
            setSubpage("EVENT");
          }}
        >
          {l.question}
        </button>
      ),
    },
    {
      key: "prob",
      header: "Live YES",
      numeric: true,
      render: (l) => {
        const p = (l.marketId ? odds[`m:${l.marketId}`] : undefined) ?? odds[l.eventSlug] ?? null;
        return fmtProb(p);
      },
    },
    {
      key: "mult",
      header: "Payoff",
      numeric: true,
      render: (l) => {
        const p = (l.marketId ? odds[`m:${l.marketId}`] : undefined) ?? odds[l.eventSlug] ?? null;
        const sideProb = l.direction === "no" && p !== null ? 1 - p : p;
        const x = impliedMultiple(sideProb);
        return x ? `${x.toFixed(2)}x` : <span className="rs-muted">n/a</span>;
      },
    },
    {
      key: "note",
      header: "Note",
      render: (l) => l.note ?? <span className="rs-muted">—</span>,
    },
    {
      key: "by",
      header: "Added",
      render: (l) => `${l.createdBy} · ${formatDay(l.createdAt.slice(0, 10))}`,
    },
    {
      key: "act",
      header: "",
      render: (l) => <Button onClick={() => void remove(l)}>Remove</Button>,
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Linked Polymarket Bets{ticker ? ` — ${ticker}` : " (All)"}</h2>
        <Button onClick={() => setSubpage("")}>Browse Markets</Button>
      </div>
      {msg && <FormMessage kind="error">{msg}</FormMessage>}
      {res.loading && !res.data ? (
        <LoadingRows rows={6} />
      ) : res.error && !res.data ? (
        <ErrorState message="Could not load linked Polymarket events." details={res.error.message} onRetry={res.reload} />
      ) : links.length === 0 ? (
        <EmptyState>No linked Polymarket markets yet. Open POLY and link an event to a ticker or the book.</EmptyState>
      ) : (
        <DataTable label="Linked Polymarket bets" columns={columns} rows={links} rowKey={(l) => l.linkId} />
      )}
    </div>
  );
}
