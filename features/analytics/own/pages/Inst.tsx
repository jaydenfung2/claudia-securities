import { useEffect, useMemo, useState } from "react";
import { api, errorText, useApi, type FundamentalsResponse, type Listing } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import { openExternalUrl } from "@shared/platform";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  TextField,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { fetchActivistFilings, fetchInstitutionalHoldings, isLikelyUsSymbol } from "../ownData";
import { concentrationMetrics, fmtCompactUsd, fmtPctPoints, fmtShares, fmtSignedShares } from "../ownMath";
import type { ActivistFilingTag, InstHolder, OwnWatch } from "../types";

export default function Inst({ ticker, options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const rawLimit = Number(options["limit"]);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(100, Math.round(rawLimit)) : 25;
  const symbol = ticker?.trim().toUpperCase() ?? "";

  const watchesRes = useApi<{ watches: OwnWatch[] }>("/api/own/watches");
  const watches = useMemo(() => watchesRes.data?.watches ?? [], [watchesRes.data]);

  const [holders, setHolders] = useState<InstHolder[]>([]);
  const [activistFilings, setActivistFilings] = useState<ActivistFilingTag[]>([]);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [watchName, setWatchName] = useState("");
  const [watchCik, setWatchCik] = useState("");
  const [watchNote, setWatchNote] = useState("");
  const [watchMsg, setWatchMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!symbol) {
      setHolders([]);
      setActivistFilings([]);
      setSourceError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setSourceError(null);

    void (async () => {
      let totalShares: number | null = null;
      let listingId: string | null = null;
      try {
        const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(symbol)}`);
        listingId = listings[0]?.listingId ?? null;
        if (listingId) {
          const fa = await api
            .get<FundamentalsResponse>(`/api/fundamentals/${encodeURIComponent(listingId)}`)
            .catch(() => null);
          totalShares = fa?.sharesOutstanding?.value ?? fa?.annual.at(-1)?.values.dilutedShares ?? null;
        }
      } catch {
        // Listing lookup is optional; institutional holdings still load directly from Nasdaq.
      }

      const [instRes, filings] = await Promise.all([
        fetchInstitutionalHoldings(symbol, limit, totalShares),
        listingId ? fetchActivistFilings(listingId) : Promise.resolve([]),
      ]);

      if (!cancelled) {
        setHolders(instRes.holders);
        setSourceError(instRes.sourceError);
        setActivistFilings(filings);
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [symbol, limit]);

  const metrics = useMemo(() => concentrationMetrics(holders), [holders]);
  const watchedNames = useMemo(
    () => new Set(watches.map((w) => w.holderName.trim().toLowerCase())),
    [watches],
  );
  const watchByName = useMemo(
    () => new Map(watches.map((w) => [w.holderName.trim().toLowerCase(), w])),
    [watches],
  );

  useWindowStatus({
    source: symbol ? "Nasdaq institutional holdings + SEC 13D/13G + D1 watches" : "Smart-money watch list (D1)",
    rows: symbol ? holders.length : watches.length,
    updatedAt: holders[0]?.date ?? null,
    stale: false,
  });

  const addWatch = async (holderName: string, cik?: string | null, note?: string | null) => {
    setWatchMsg(null);
    const trimmed = holderName.trim();
    if (!trimmed) {
      setWatchMsg({ kind: "error", text: "Enter an institution or manager name." });
      return;
    }
    try {
      await api.post("/api/own/watches", {
        holderName: trimmed,
        cik: cik?.trim() || null,
        note: note?.trim() || null,
      });
      setWatchMsg({ kind: "success", text: `Added ${trimmed} to watch list.` });
      watchesRes.reload();
    } catch (e) {
      setWatchMsg({ kind: "error", text: errorText(e) });
    }
  };

  const removeWatch = async (watchId: string) => {
    setWatchMsg(null);
    try {
      await api.delete(`/api/own/watches/${encodeURIComponent(watchId)}`);
      setWatchMsg({ kind: "success", text: "Removed watch entry." });
      watchesRes.reload();
    } catch (e) {
      setWatchMsg({ kind: "error", text: errorText(e) });
    }
  };

  const holderCols: Column<InstHolder>[] = [
    {
      key: "owner",
      header: "Institution",
      sortValue: (h) => h.ownerName,
      render: (h) => {
        const isWatched = watchedNames.has(h.ownerName.trim().toLowerCase());
        return (
          <div className="rs-actions">
            {h.url ? (
              <button type="button" className="rs-link" onClick={() => void openExternalUrl(h.url!)}>
                <strong>{h.ownerName}</strong>
              </button>
            ) : (
              <strong>{h.ownerName}</strong>
            )}
            {isWatched && <span className="rs-tag rs-tag--accent">WATCH</span>}
          </div>
        );
      },
    },
    {
      key: "shares",
      header: "Shares Held",
      numeric: true,
      sortValue: (h) => h.sharesHeld,
      render: (h) => fmtShares(h.sharesHeld),
    },
    {
      key: "change",
      header: "Chg Shares",
      numeric: true,
      sortValue: (h) => h.sharesChange,
      render: (h) => (
        <span className={h.sharesChange === null ? "rs-muted" : h.sharesChange > 0 ? "rs-up" : h.sharesChange < 0 ? "rs-down" : ""}>
          {fmtSignedShares(h.sharesChange)}
        </span>
      ),
    },
    {
      key: "changePct",
      header: "Chg %",
      numeric: true,
      sortValue: (h) => h.sharesChangePct,
      render: (h) => (
        <span className={h.sharesChangePct === null ? "rs-muted" : h.sharesChangePct > 0 ? "rs-up" : h.sharesChangePct < 0 ? "rs-down" : ""}>
          {fmtPctPoints(h.sharesChangePct, true)}
        </span>
      ),
    },
    {
      key: "value",
      header: "Market Value",
      numeric: true,
      sortValue: (h) => h.marketValue,
      render: (h) => fmtCompactUsd(h.marketValue),
    },
    {
      key: "pct",
      header: "% Out",
      numeric: true,
      sortValue: (h) => h.pctOfShares,
      render: (h) => fmtPctPoints(h.pctOfShares),
    },
    {
      key: "date",
      header: "As Of",
      sortValue: (h) => h.date,
      render: (h) => h.date ?? "n/a",
    },
    {
      key: "watch",
      header: "",
      render: (h) => {
        const existing = watchByName.get(h.ownerName.trim().toLowerCase());
        if (existing) {
          return <Button onClick={() => void removeWatch(existing.watchId)}>Unwatch</Button>;
        }
        return <Button onClick={() => void addWatch(h.ownerName, h.cik)}>Watch</Button>;
      },
    },
  ];

  const watchCols: Column<OwnWatch>[] = [
    {
      key: "holder",
      header: "Holder / Manager",
      sortValue: (w) => w.holderName,
      render: (w) => <strong>{w.holderName}</strong>,
    },
    {
      key: "cik",
      header: "CIK",
      sortValue: (w) => w.cik,
      render: (w) => w.cik ?? <span className="rs-muted">—</span>,
    },
    {
      key: "note",
      header: "Note",
      sortValue: (w) => w.note,
      render: (w) => w.note ?? <span className="rs-muted">—</span>,
    },
    {
      key: "created",
      header: "Added",
      sortValue: (w) => w.createdAt,
      render: (w) => `${w.createdBy} · ${formatDay(w.createdAt.slice(0, 10))}`,
    },
    {
      key: "act",
      header: "",
      render: (w) => <Button onClick={() => void removeWatch(w.watchId)}>Delete</Button>,
    },
  ];

  const nonUs = symbol !== "" && !isLikelyUsSymbol(symbol);

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Institutional Ownership{symbol ? ` — ${symbol}` : ""}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("SHORT")}>Short Interest</Button>
          <Button onClick={() => setSubpage("CAP")}>Capital Allocation</Button>
        </div>
      </div>

      {!symbol ? (
        <EmptyState>
          Run <code>OWN NVDA</code> to load US institutional holders, concentration, and 13D/13G filings. Your team
          watch list is shown below.
        </EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Top 5 Conc.</span>
              <span className="rs-cell__value">{fmtPctPoints(metrics.top5Pct)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Top 10 Conc.</span>
              <span className="rs-cell__value">{fmtPctPoints(metrics.top10Pct)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Net Share Chg</span>
              <span
                className={`rs-cell__value ${metrics.netChangeShares > 0 ? "rs-up" : metrics.netChangeShares < 0 ? "rs-down" : ""}`}
              >
                {fmtSignedShares(metrics.netChangeShares)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Holders Loaded</span>
              <span className="rs-cell__value">{holders.length}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">13D/13G Filings</span>
              <span className="rs-cell__value">{activistFilings.length}</span>
            </div>
          </div>

          {activistFilings.length > 0 && (
            <div className="rs-card">
              <h3 className="rs-card__title">Activist & Beneficial Ownership Tags (13D / 13G)</h3>
              <div className="rs-actions">
                {activistFilings.slice(0, 12).map((f) => {
                  const is13D = /13D/i.test(f.form);
                  return (
                    <button
                      key={`${f.accession}-${f.form}`}
                      type="button"
                      className="rs-link"
                      onClick={() => void openExternalUrl(f.url)}
                    >
                      <span className={`rs-tag ${is13D ? "rs-tag--down" : "rs-tag--accent"}`}>
                        {f.form} · {formatDay(f.filed)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {loading ? (
            <LoadingRows rows={6} />
          ) : nonUs ? (
            <EmptyState>
              Nasdaq institutional holdings coverage is US-only. {symbol} appears to be a non-US listing.
            </EmptyState>
          ) : holders.length === 0 ? (
            <EmptyState>
              {sourceError ?? `No institutional holdings returned for ${symbol}.`}
            </EmptyState>
          ) : (
            <DataTable
              label={`Institutional holders for ${symbol}`}
              columns={holderCols}
              rows={holders}
              rowKey={(h) => `${h.ownerName}-${h.date ?? ""}`}
              initialSort={{ key: "value", dir: "desc" }}
              exportCsv={`own-${symbol.toLowerCase()}-holders`}
            />
          )}
        </>
      )}

      <div className="rs-card">
        <h3 className="rs-card__title">Smart-Money Watch List ({watches.length})</h3>
        <form
          className="rs-controls"
          onSubmit={(e) => {
            e.preventDefault();
            void addWatch(watchName, watchCik, watchNote).then(() => {
              setWatchName("");
              setWatchCik("");
              setWatchNote("");
            });
          }}
        >
          <TextField
            label="Holder / Manager"
            value={watchName}
            onChange={setWatchName}
            placeholder="e.g. Berkshire Hathaway Inc"
            maxLength={160}
          />
          <TextField label="CIK (optional)" value={watchCik} onChange={setWatchCik} placeholder="0001067983" maxLength={20} />
          <TextField label="Note (optional)" value={watchNote} onChange={setWatchNote} placeholder="Key thesis / fund style" maxLength={500} />
          <Button type="submit" primary>Add watch</Button>
        </form>
        {watchMsg && <FormMessage kind={watchMsg.kind}>{watchMsg.text}</FormMessage>}
      </div>

      {watchesRes.loading && !watchesRes.data ? (
        <LoadingRows rows={3} />
      ) : watchesRes.error && !watchesRes.data ? (
        <ErrorState message="Could not load watch list." details={watchesRes.error.message} onRetry={watchesRes.reload} />
      ) : watches.length === 0 ? (
        <EmptyState>No smart-money holders watched yet. Click Watch on any institution above or add one manually.</EmptyState>
      ) : (
        <DataTable
          label="Smart-money watch list"
          columns={watchCols}
          rows={watches}
          rowKey={(w) => w.watchId}
          exportCsv="own-watches"
        />
      )}
    </div>
  );
}
