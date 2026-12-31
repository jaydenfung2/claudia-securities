import { useCallback, useEffect, useMemo, useState } from "react";
import { useApi, usePortfolio, type Position, type SyncSecurity } from "@shared/api";
import { usedToday } from "@shared/devicedata/budget";
import { formatTimestamp, todayUk } from "@shared/format";
import { clearMarketBlobCache, getLocalStorageStats, syncNow, useLocalDataStore, type LocalStorageStats } from "@shared/local";
import { refreshPrices, usePrices } from "@shared/market";
import { getPlatform, type ExternalSource, type ExternalStatus } from "@shared/platform";
import {
  Button,
  DataTable,
  FormMessage,
  LoadingRows,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  authModeConfigured,
  EXTERNAL_SOURCE_CATALOG,
  runDataReconciliation,
  type ExternalSourceSpec,
  type SourceProbeResult,
} from "../dataHealth";
import "../data.css";

interface SourceRow extends ExternalSourceSpec {
  ready: boolean;
  authLabel: string;
  probe: SourceProbeResult | null;
}

interface StoreStatRow {
  store: string;
  group: string;
  rows: number;
  sizeText: string;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export default function Overview() {
  const setSubpage = useSetSubpage();
  const pf = usePortfolio();
  const posPath = pf.portfolio ? `/api/portfolio/${encodeURIComponent(pf.portfolio.portfolioId)}/positions` : null;
  const posRes = useApi<Position[]>(posPath);
  const secRes = useApi<SyncSecurity[]>("/api/securities");
  const localSync = useLocalDataStore();

  const positions = useMemo(() => posRes.data ?? [], [posRes.data]);
  const securities = useMemo(() => secRes.data ?? [], [secRes.data]);
  const openNonCash = useMemo(
    () =>
      positions.filter((p) => {
        const q = Number(p.quantity);
        return Number.isFinite(q) && q !== 0 && p.exchange.toUpperCase() !== "CASH";
      }),
    [positions],
  );
  const openIds = useMemo(() => openNonCash.map((p) => p.securityId), [openNonCash]);
  const prices = usePrices(openIds);

  const [extStatus, setExtStatus] = useState<ExternalStatus | null>(null);
  const [stats, setStats] = useState<LocalStorageStats | null>(null);
  const [tdUsed, setTdUsed] = useState<number | null>(null);
  const [probes, setProbes] = useState<Partial<Record<ExternalSource, SourceProbeResult>>>({});
  const [probing, setProbing] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  const loadMeta = useCallback(async () => {
    const [st, storage, td] = await Promise.all([
      getPlatform().externalStatus().catch(() => null),
      getLocalStorageStats().catch(() => null),
      usedToday(new Date()).catch(() => null),
    ]);
    setExtStatus(st);
    setStats(storage);
    setTdUsed(td);
  }, []);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta, localSync.version]);

  const recon = useMemo(
    () =>
      runDataReconciliation({
        securities,
        positions,
        quotes: prices.quotes,
        fx: prices.fx,
        refDateIso: todayUk(),
      }),
    [securities, positions, prices.quotes, prices.fx],
  );

  const pricedCount = openNonCash.filter((p) => {
    const q = prices.quotes[p.securityId];
    return q && Number.isFinite(Number(q.price)) && Number(q.price) > 0;
  }).length;
  const xlonOpen = openNonCash.filter((p) => p.exchange.toUpperCase() === "XLON");
  const xlonAuto = xlonOpen.filter((p) => {
    const src = prices.quotes[p.securityId]?.source;
    return src === "yahoo" || src === "twelvedata";
  }).length;

  const sourceRows: SourceRow[] = useMemo(
    () =>
      EXTERNAL_SOURCE_CATALOG.map((spec) => {
        const auth = authModeConfigured(spec.auth, extStatus);
        return {
          ...spec,
          ready: auth.ready,
          authLabel: auth.label,
          probe: probes[spec.source] ?? null,
        };
      }),
    [extStatus, probes],
  );

  const storageRows: StoreStatRow[] = useMemo(() => {
    if (!stats || !stats.available) return [];
    return [
      { store: "Portfolios", group: "Synced D1", rows: stats.counts.portfolios, sizeText: "—" },
      { store: "Securities", group: "Synced D1", rows: stats.counts.securities, sizeText: "—" },
      { store: "Trades", group: "Synced D1", rows: stats.counts.trades, sizeText: "—" },
      { store: "Positions", group: "Synced D1", rows: stats.counts.positions, sizeText: "—" },
      { store: "Manual closes (prices_daily)", group: "Synced D1", rows: stats.counts.pricesDaily, sizeText: "—" },
      { store: "Users", group: "Synced D1", rows: stats.counts.users, sizeText: "—" },
      { store: "US Ticker Directory", group: "On-device", rows: stats.counts.directory, sizeText: "—" },
      { store: "Blob cache: Quotes & FX", group: "Cache", rows: stats.blobCategories.quotes.count, sizeText: fmtBytes(stats.blobCategories.quotes.bytes) },
      { store: "Blob cache: Price History", group: "Cache", rows: stats.blobCategories.history.count, sizeText: fmtBytes(stats.blobCategories.history.bytes) },
      { store: "Blob cache: Fundamentals/SEC", group: "Cache", rows: stats.blobCategories.fundamentals.count, sizeText: fmtBytes(stats.blobCategories.fundamentals.bytes) },
      { store: "Blob cache: Logos & Usage", group: "Cache", rows: stats.blobCategories.logos.count + stats.blobCategories.usage.count, sizeText: fmtBytes(stats.blobCategories.logos.bytes + stats.blobCategories.usage.bytes) },
    ];
  }, [stats]);

  const runProbeAll = async () => {
    setProbing(true);
    setMsg(null);
    const platform = getPlatform();
    const checkedAt = new Date().toISOString();
    const entries = await Promise.all(
      EXTERNAL_SOURCE_CATALOG.map(async (spec): Promise<[ExternalSource, SourceProbeResult]> => {
        if (spec.auth === "twelvedata_key" && !extStatus?.twelvedata) {
          return [spec.source, { status: null, latencyMs: null, ok: false, note: "Skipped (no key)", checkedAt }];
        }
        if (spec.auth === "fred_key" && !extStatus?.fred) {
          return [spec.source, { status: null, latencyMs: null, ok: true, note: "Skipped (optional)", checkedAt }];
        }
        const t0 = performance.now();
        try {
          const res = await platform.external(spec.source, spec.probePath);
          const latencyMs = Math.round(performance.now() - t0);
          const ok = res.status >= 200 && res.status < 300;
          return [spec.source, { status: res.status, latencyMs, ok, note: ok ? "Reachable" : `HTTP ${res.status}`, checkedAt }];
        } catch (err) {
          const latencyMs = Math.round(performance.now() - t0);
          return [spec.source, { status: null, latencyMs, ok: false, note: err instanceof Error ? err.message : "Network error", checkedAt }];
        }
      }),
    );
    const next: Partial<Record<ExternalSource, SourceProbeResult>> = {};
    let okCount = 0;
    for (const [k, v] of entries) {
      next[k] = v;
      if (v.ok) okCount += 1;
    }
    setProbes(next);
    setProbing(false);
    setMsg({ kind: okCount === entries.length ? "success" : "info", text: `Probed ${entries.length} sources (${okCount} OK).` });
  };

  const handleSync = async () => {
    setBusyAction("sync");
    setMsg(null);
    try {
      await syncNow({ fresh: true });
      await loadMeta();
      setMsg({ kind: "success", text: "Synced latest shared data from D1." });
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof Error ? err.message : "Sync failed." });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshQuotes = async () => {
    setBusyAction("quotes");
    setMsg(null);
    try {
      await refreshPrices({ force: true });
      await loadMeta();
      setMsg({ kind: "success", text: "Refreshed live quotes for open holdings." });
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof Error ? err.message : "Quote refresh failed." });
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearCache = async () => {
    setBusyAction("cache");
    setMsg(null);
    try {
      const removed = await clearMarketBlobCache();
      await loadMeta();
      setMsg({ kind: "success", text: `Cleared ${removed} cached market quote/history blob(s). Synced fund tables kept intact.` });
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof Error ? err.message : "Could not clear cache." });
    } finally {
      setBusyAction(null);
    }
  };

  const sourceCols: Column<SourceRow>[] = [
    { key: "source", header: "Source", sortValue: (r) => r.source, render: (r) => <strong>{r.source}</strong> },
    { key: "host", header: "Host", sortValue: (r) => r.host, render: (r) => <span className="dt-muted">{r.host}</span> },
    { key: "auth", header: "Auth", sortValue: (r) => r.authLabel, render: (r) => <span className={`dt-tag${r.ready ? " dt-tag--up" : ""}`}>{r.authLabel}</span> },
    { key: "coverage", header: "Coverage", render: (r) => r.coverage },
    {
      key: "status",
      header: "Probe",
      sortValue: (r) => (r.probe ? (r.probe.ok ? 0 : 1) : 2),
      render: (r) => {
        if (!r.probe) return <span className="dt-muted">—</span>;
        return (
          <span className={`dt-tag ${r.probe.ok ? "dt-tag--up" : "dt-tag--down"}`}>
            {r.probe.status !== null ? `HTTP ${r.probe.status}` : r.probe.note}
          </span>
        );
      },
    },
    {
      key: "latency",
      header: "Latency",
      numeric: true,
      sortValue: (r) => r.probe?.latencyMs ?? null,
      render: (r) => (r.probe?.latencyMs !== null && r.probe?.latencyMs !== undefined ? `${r.probe.latencyMs} ms` : "—"),
    },
  ];

  const storageCols: Column<StoreStatRow>[] = [
    { key: "store", header: "Store", render: (r) => <strong>{r.store}</strong>, sortValue: (r) => r.store },
    { key: "group", header: "Layer", render: (r) => <span className="dt-tag">{r.group}</span>, sortValue: (r) => r.group },
    { key: "rows", header: "Records", numeric: true, render: (r) => r.rows.toLocaleString("en-GB"), sortValue: (r) => r.rows },
    { key: "size", header: "Size", numeric: true, render: (r) => r.sizeText },
  ];

  useWindowStatus({
    source: "DATA Health",
    rows: sourceRows.length,
    updatedAt: localSync.lastSyncAt,
    stale: Boolean(localSync.error || recon.issueCount > 0),
  });

  if (pf.loading && !pf.portfolio) return <LoadingRows rows={6} />;

  const dailyLimit = prices.budget?.dailyLimit ?? 800;
  const usedCredits = prices.budget?.usedToday ?? tdUsed ?? 0;

  return (
    <div className="page dt-wrap">
      <div className="dt-head">
        <div>
          <h2 className="dt-head__title">Data Health &amp; Sources Console</h2>
          <div className="dt-head__sub">
            18 whitelisted external hosts · Local IndexedDB sync · London (XLON) auto-pricing via Yahoo Finance
            {localSync.lastSyncAt ? ` · Last sync ${formatTimestamp(localSync.lastSyncAt)}` : ""}
          </div>
        </div>
        <div className="dt-actions">
          <Button onClick={() => void handleSync()} disabled={busyAction !== null || localSync.syncing}>
            {localSync.syncing ? "Syncing..." : "Sync Now"}
          </Button>
          <Button onClick={() => void handleRefreshQuotes()} disabled={busyAction !== null}>
            Force Refresh Quotes
          </Button>
          <Button primary onClick={() => void runProbeAll()} disabled={probing}>
            {probing ? "Probing..." : "Probe External Sources"}
          </Button>
          <Button onClick={() => void handleClearCache()} disabled={busyAction !== null}>
            Clear Market Cache
          </Button>
          <Button onClick={() => setSubpage("PRICING")}>Pricing</Button>
          <Button onClick={() => setSubpage("RECON")}>Reconcile</Button>
        </div>
      </div>

      {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
      {localSync.error && <FormMessage kind="error">{localSync.error}</FormMessage>}

      <div className="dt-strip">
        <div className="dt-cell">
          <span className="dt-cell__label">Sync Cursor</span>
          <span className="dt-cell__value">{stats?.cursor ?? "—"}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">Priced Holdings</span>
          <span className="dt-cell__value">{pricedCount} / {openNonCash.length}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">XLON Auto-Priced</span>
          <span className="dt-cell__value">{xlonAuto} / {xlonOpen.length}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">Twelve Data Today</span>
          <span className="dt-cell__value">{usedCredits} / {dailyLimit}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">API Keys</span>
          <span className="dt-cell__value">
            TD {extStatus?.twelvedata ? "ON" : "OFF"} · FRED {extStatus?.fred ? "ON" : "OPT"}
          </span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">Recon Issues</span>
          <span className={`dt-cell__value ${recon.issueCount > 0 ? "dt-down" : "dt-up"}`}>
            {recon.issueCount} ({recon.warnCount} warn)
          </span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">Blob Cache</span>
          <span className="dt-cell__value">{stats ? fmtBytes(stats.totalBlobBytes) : "—"}</span>
        </div>
      </div>

      <div className="dt-card">
        <h3 className="dt-card__title">External Data Sources ({sourceRows.length})</h3>
        <DataTable
          label="External data sources health"
          columns={sourceCols}
          rows={sourceRows}
          rowKey={(r) => r.source}
          exportCsv="data-sources-health"
        />
      </div>

      <div className="dt-card">
        <h3 className="dt-card__title">Local IndexedDB Storage</h3>
        {stats && !stats.available ? (
          <p className="dt-note">IndexedDB is unavailable in this environment.</p>
        ) : (
          <DataTable
            label="Local IndexedDB storage breakdown"
            columns={storageCols}
            rows={storageRows}
            rowKey={(r) => r.store}
            exportCsv="data-local-storage"
          />
        )}
      </div>
    </div>
  );
}
