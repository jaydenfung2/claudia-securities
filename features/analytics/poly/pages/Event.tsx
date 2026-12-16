import { useEffect, useState } from "react";
import { api, errorText } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  PriceChart,
  Select,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { POLY_DIRECTIONS, POLY_ROLES, type PolyLinkDirection, type PolyLinkRole } from "../types";
import {
  fetchEventBySlug,
  fetchTokenHistory,
  fmtProb,
  fmtUsdCompact,
  impliedMultiple,
  isOpenMarket,
  type PolyEvent,
  type PolyMarket,
  type ProbPoint,
} from "../polymarket";

const RANGES = ["1w", "1m", "max"] as const;
type Range = (typeof RANGES)[number];

export default function Event({ ticker, options }: FeaturePageProps) {
  const slug = (options["slug"] ?? "").trim();
  const range: Range = RANGES.find((r) => r === (options["range"] ?? "").toLowerCase()) ?? "1m";
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const [ev, setEv] = useState<PolyEvent | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [history, setHistory] = useState<ProbPoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [linkTicker, setLinkTicker] = useState(ticker ?? "");
  const [role, setRole] = useState<PolyLinkRole>("catalyst");
  const [direction, setDirection] = useState<PolyLinkDirection>("watch");
  const [note, setNote] = useState("");
  const [saveMsg, setSaveMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    setLinkTicker(ticker ?? "");
  }, [ticker]);

  useEffect(() => {
    if (!slug) {
      setEv(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchEventBySlug(slug).then(
      (data) => {
        if (cancelled) return;
        setEv(data);
        setSelectedId(data?.markets[0]?.id ?? "");
        setLoading(false);
      },
      (e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Could not load event.");
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const openMarkets = ev ? ev.markets.filter((m) => isOpenMarket(m)) : [];
  const visibleMarkets = openMarkets.length > 0 ? openMarkets : (ev?.markets ?? []);
  const activeMarket: PolyMarket | undefined =
    visibleMarkets.find((m) => m.id === selectedId) ?? visibleMarkets[0];

  useEffect(() => {
    const token = activeMarket?.yesTokenId;
    if (!token) {
      setHistory([]);
      return;
    }
    let cancelled = false;
    void fetchTokenHistory(token, range).then(
      (pts) => {
        if (!cancelled) setHistory(pts);
      },
      () => {
        if (!cancelled) setHistory([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [activeMarket?.yesTokenId, range]);

  useWindowStatus({
    source: "Polymarket Gamma + CLOB",
    rows: ev?.markets.length ?? null,
    updatedAt: null,
    stale: false,
  });

  if (!slug) {
    return (
      <div className="page">
        <EmptyState>
          Pick an event from POLY Markets or type POLY EVENT slug=&lt;event-slug&gt;.
        </EmptyState>
        <Button onClick={() => setSubpage("")}>Back to Markets</Button>
      </div>
    );
  }
  if (loading && !ev) return <LoadingRows rows={6} />;
  if (error && !ev) return <ErrorState message="Could not load Polymarket event." details={error} />;
  if (!ev) return <EmptyState>Event "{slug}" was not found on Polymarket.</EmptyState>;

  const saveLink = async () => {
    if (!activeMarket) return;
    setSaveMsg(null);
    try {
      await api.post("/api/poly/links", {
        ticker: linkTicker.trim() ? linkTicker.trim().toUpperCase() : null,
        eventSlug: ev.slug,
        eventTitle: ev.title,
        marketId: activeMarket.id || null,
        question: activeMarket.question || ev.title,
        clobTokenId: activeMarket.yesTokenId,
        role,
        direction,
        note: note.trim() || null,
      });
      setNote("");
      setSaveMsg({ kind: "success", text: "Linked to team watchlist (POLY WATCH)." });
    } catch (e) {
      setSaveMsg({ kind: "error", text: errorText(e) });
    }
  };

  const marketCols: Column<PolyMarket>[] = [
    {
      key: "q",
      header: "Outcome / Question",
      render: (m) => (
        <button type="button" className="rs-link" onClick={() => setSelectedId(m.id)}>
          {m.id === activeMarket?.id ? <strong>{m.question}</strong> : m.question}
        </button>
      ),
    },
    { key: "yes", header: "YES", numeric: true, render: (m) => <span className="rs-up">{fmtProb(m.yesProb)}</span> },
    { key: "no", header: "NO", numeric: true, render: (m) => <span className="rs-down">{fmtProb(m.noProb)}</span> },
    {
      key: "mult",
      header: "YES / NO Mult",
      numeric: true,
      render: (m) => {
        const y = impliedMultiple(m.yesProb);
        const n = impliedMultiple(m.noProb);
        return `${y ? `${y.toFixed(2)}x` : "—"} / ${n ? `${n.toFixed(2)}x` : "—"}`;
      },
    },
    { key: "vol", header: "Volume", numeric: true, render: (m) => fmtUsdCompact(m.volume) },
    { key: "liq", header: "Liquidity", numeric: true, render: (m) => fmtUsdCompact(m.liquidity) },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">{ev.title}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Markets</Button>
          <Button onClick={() => setSubpage("WATCH")}>Linked</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Lead YES</span>
          <span className="rs-cell__value">{fmtProb(activeMarket?.yesProb ?? null)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">24h Volume</span>
          <span className="rs-cell__value">{fmtUsdCompact(ev.volume24h)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Total Volume</span>
          <span className="rs-cell__value">{fmtUsdCompact(ev.volume)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Liquidity</span>
          <span className="rs-cell__value">{fmtUsdCompact(ev.liquidity)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Resolves</span>
          <span className="rs-cell__value">{ev.endDate ?? "n/a"}</span>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="History range">
          <span className="rs-group__label">Odds history</span>
          {RANGES.map((r) => (
            <Button key={r} className={range === r ? "rs-on" : ""} onClick={() => setOptions({ range: r })}>
              {r.toUpperCase()}
            </Button>
          ))}
        </div>
      </div>

      {history.length > 0 ? (
        <PriceChart
          series={[{ label: `${activeMarket?.question ?? ev.title} (YES %)`, points: history, tone: "primary" }]}
          height={230}
          valueFormat={(v) => `${v.toFixed(1)}%`}
          ariaLabel="Polymarket implied probability history"
        />
      ) : (
        <p className="rs-note">No historical CLOB points returned for this market range.</p>
      )}

      <DataTable label="Event markets" columns={marketCols} rows={visibleMarkets} rowKey={(m) => m.id || m.question} />

      <div className="rs-card">
        <h3 className="rs-card__title">Link selected market to research book</h3>
        <div className="ui-form">
          <TextField label="Ticker (blank = whole book)" value={linkTicker} onChange={setLinkTicker} placeholder="e.g. NVDA" maxLength={20} />
          <Select
            label="Role"
            value={role}
            onChange={(v) => setRole(v as PolyLinkRole)}
            options={POLY_ROLES.map((r) => ({ value: r, label: r.toUpperCase() }))}
          />
          <Select
            label="Bias"
            value={direction}
            onChange={(v) => setDirection(v as PolyLinkDirection)}
            options={POLY_DIRECTIONS.map((d) => ({ value: d, label: d.toUpperCase() }))}
          />
          <TextField label="Research note" value={note} onChange={setNote} placeholder="Why this bet matters or hedges our thesis" maxLength={1000} />
          <div className="rs-actions">
            <Button primary onClick={() => void saveLink()}>Save team link</Button>
          </div>
          {saveMsg && <FormMessage kind={saveMsg.kind}>{saveMsg.text}</FormMessage>}
        </div>
      </div>

      {ev.description && <p className="rs-note">{ev.description.slice(0, 600)}</p>}
    </div>
  );
}
