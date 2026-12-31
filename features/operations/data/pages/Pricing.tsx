import { useMemo, useState, type FormEvent } from "react";
import { api, errorText, useApi, useConnectivityStore, usePortfolio, type DailyPrice, type Position, type SyncSecurity } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay, formatMoney, formatPct, formatTimestamp, todayUk } from "@shared/format";
import { refreshPrices, usePrices } from "@shared/market";
import {
  Button,
  DataTable,
  DateField,
  EmptyState,
  FormMessage,
  LoadingRows,
  NumberField,
  Select,
  TickerLink,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { buildPricingRows, type PricingRow } from "../dataHealth";
import "../data.css";

type PricingFilter = "open" | "xlon" | "manual" | "stale" | "all";

const FILTER_OPTIONS: { key: PricingFilter; label: string }[] = [
  { key: "open", label: "Open Holdings" },
  { key: "xlon", label: "London (XLON)" },
  { key: "manual", label: "Manual / Missing" },
  { key: "stale", label: "Stale" },
  { key: "all", label: "All Securities" },
];

export default function Pricing({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const canWrite = useHasRole("trade");
  const online = useConnectivityStore((s) => s.online);

  const rawFilter = (options["filter"] ?? "open").toLowerCase();
  const filter: PricingFilter = FILTER_OPTIONS.some((f) => f.key === rawFilter)
    ? (rawFilter as PricingFilter)
    : "open";

  const pf = usePortfolio();
  const posPath = pf.portfolio ? `/api/portfolio/${encodeURIComponent(pf.portfolio.portfolioId)}/positions` : null;
  const posRes = useApi<Position[]>(posPath);
  const secRes = useApi<SyncSecurity[]>("/api/securities");

  const positions = useMemo(() => posRes.data ?? [], [posRes.data]);
  const securities = useMemo(() => secRes.data ?? [], [secRes.data]);

  const allIds = useMemo(() => {
    const set = new Set<string>();
    for (const p of positions) if (p.exchange.toUpperCase() !== "CASH") set.add(p.securityId);
    for (const s of securities) if (s.exchange.toUpperCase() !== "CASH") set.add(s.securityId);
    return [...set];
  }, [positions, securities]);

  const prices = usePrices(allIds);

  const allRows = useMemo(
    () =>
      buildPricingRows({
        securities,
        positions,
        quotes: prices.quotes,
        fx: prices.fx,
      }),
    [securities, positions, prices.quotes, prices.fx],
  );

  const filtered = useMemo(() => {
    switch (filter) {
      case "open":
        return allRows.filter((r) => r.isOpen);
      case "xlon":
        return allRows.filter((r) => r.isLondon);
      case "manual":
        return allRows.filter((r) => r.source === "manual" || r.source === "missing");
      case "stale":
        return allRows.filter((r) => r.stale || r.status === "Mismatch" || r.status === "Missing");
      case "all":
      default:
        return allRows;
    }
  }, [allRows, filter]);

  const [overrideSecId, setOverrideSecId] = useState("");
  const [overrideDate, setOverrideDate] = useState(todayUk());
  const [overrideClose, setOverrideClose] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  const selectedSec = useMemo(
    () => allRows.find((r) => r.securityId === overrideSecId) ?? allRows[0] ?? null,
    [allRows, overrideSecId],
  );

  const handleSaveManual = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedSec || saving || !online) return;
    const val = Number(overrideClose);
    if (!Number.isFinite(val) || val <= 0) {
      setMsg({ kind: "error", text: "Enter a positive close price." });
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      await api.put<DailyPrice>(
        `/api/market/prices/${encodeURIComponent(selectedSec.securityId)}/${overrideDate}`,
        { close: overrideClose.trim() },
      );
      setOverrideClose("");
      setMsg({ kind: "success", text: `Saved manual close ${val} ${selectedSec.currency} for ${selectedSec.symbol} on ${formatDay(overrideDate)}.` });
      void refreshPrices({ force: true });
    } catch (err) {
      setMsg({ kind: "error", text: errorText(err) });
    } finally {
      setSaving(false);
    }
  };

  const columns: Column<PricingRow>[] = [
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (r) => r.symbol,
      render: (r) => (
        <span className="dt-actions">
          <TickerLink symbol={r.symbol} />
          {r.isLondon && <span className="dt-tag dt-tag--accent">XLON</span>}
        </span>
      ),
    },
    { key: "ex", header: "Exch", sortValue: (r) => r.exchange, render: (r) => r.exchange },
    { key: "ccy", header: "Ccy", sortValue: (r) => r.currency, render: (r) => r.currency },
    {
      key: "px",
      header: "Price",
      numeric: true,
      sortValue: (r) => r.priceLocal,
      render: (r) => (r.priceLocal !== null ? r.priceLocal.toLocaleString("en-GB", { maximumFractionDigits: 4 }) : "—"),
    },
    {
      key: "prev",
      header: "Prev",
      numeric: true,
      sortValue: (r) => r.prevCloseLocal,
      render: (r) => (r.prevCloseLocal !== null ? r.prevCloseLocal.toLocaleString("en-GB", { maximumFractionDigits: 4 }) : "—"),
    },
    {
      key: "chg",
      header: "1D %",
      numeric: true,
      sortValue: (r) => r.changePct,
      render: (r) =>
        r.changePct === null ? (
          <span className="dt-muted">—</span>
        ) : (
          <span className={r.changePct >= 0 ? "dt-up" : "dt-down"}>{formatPct(r.changePct, { signed: true })}</span>
        ),
    },
    {
      key: "source",
      header: "Source",
      sortValue: (r) => r.source,
      render: (r) => (
        <span
          className={`dt-tag ${
            r.source === "yahoo" || r.source === "twelvedata"
              ? "dt-tag--accent"
              : r.source === "missing"
                ? "dt-tag--down"
                : ""
          }`}
        >
          {r.source}
        </span>
      ),
    },
    {
      key: "asOf",
      header: "As Of (UK)",
      sortValue: (r) => r.asOf,
      render: (r) => (r.asOf ? formatTimestamp(r.asOf) : "—"),
    },
    {
      key: "fx",
      header: "FX -> GBP",
      numeric: true,
      sortValue: (r) => r.fxToGbp,
      render: (r) => (r.fxToGbp !== null ? `${r.fxToGbp.toFixed(4)} (${r.fxSource ?? ""})` : "—"),
    },
    {
      key: "mv",
      header: "MV (GBP)",
      numeric: true,
      sortValue: (r) => r.marketValueGbp,
      render: (r) => (r.marketValueGbp !== null ? formatMoney(r.marketValueGbp, "GBP") : "—"),
    },
    {
      key: "status",
      header: "Status",
      sortValue: (r) => r.status,
      render: (r) => (
        <span
          className={`dt-tag ${
            r.status === "OK"
              ? "dt-tag--up"
              : r.status === "Stale"
                ? "dt-tag--stale"
                : "dt-tag--down"
          }`}
        >
          {r.status}
        </span>
      ),
    },
  ];

  useWindowStatus({
    source: `DATA Pricing (${filter})`,
    rows: filtered.length,
    updatedAt: prices.fetchedAt,
    stale: filtered.some((r) => r.stale || r.status === "Missing"),
  });

  if (pf.loading && !pf.portfolio) return <LoadingRows rows={6} />;

  const xlonCount = allRows.filter((r) => r.isLondon).length;
  const yahooCount = allRows.filter((r) => r.source === "yahoo").length;
  const manualCount = allRows.filter((r) => r.source === "manual").length;
  const missingCount = allRows.filter((r) => r.source === "missing").length;

  return (
    <div className="page dt-wrap">
      <div className="dt-head">
        <div>
          <h2 className="dt-head__title">Pricing Consolidation &amp; London Auto-Feed</h2>
          <div className="dt-head__sub">
            XLON equities &amp; ETFs auto-update via Yahoo Finance (.L) with GBX/GBP scaling · Manual closes act as fallback &amp; override
          </div>
        </div>
        <div className="dt-actions">
          <Button onClick={() => void refreshPrices({ force: true })}>Refresh All Quotes</Button>
          <Button onClick={() => setSubpage("")}>Data Health</Button>
          <Button onClick={() => setSubpage("RECON")}>Reconcile</Button>
        </div>
      </div>

      <div className="dt-strip">
        <div className="dt-cell">
          <span className="dt-cell__label">Tracked Securities</span>
          <span className="dt-cell__value">{allRows.length}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">London (XLON)</span>
          <span className="dt-cell__value">{xlonCount}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">Yahoo Auto</span>
          <span className="dt-cell__value">{yahooCount}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">Manual Closes</span>
          <span className="dt-cell__value">{manualCount}</span>
        </div>
        <div className="dt-cell">
          <span className="dt-cell__label">Missing Price</span>
          <span className={`dt-cell__value ${missingCount > 0 ? "dt-down" : "dt-up"}`}>{missingCount}</span>
        </div>
      </div>

      <div className="dt-actions" role="group" aria-label="Pricing filter">
        {FILTER_OPTIONS.map((f) => (
          <Button
            key={f.key}
            className={filter === f.key ? "dt-btn-on" : undefined}
            aria-pressed={filter === f.key}
            onClick={() => setOptions({ filter: f.key })}
          >
            {f.label}
          </Button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <EmptyState>No securities match the current filter.</EmptyState>
      ) : (
        <DataTable
          label="Consolidated pricing table"
          columns={columns}
          rows={filtered}
          rowKey={(r) => r.securityId}
          exportCsv={`data-pricing-${filter}`}
        />
      )}

      <div className="dt-card">
        <h3 className="dt-card__title">Manual Close Entry / Override</h3>
        {canWrite && allRows.length > 0 ? (
          <form className="dt-form-row" noValidate onSubmit={(e) => void handleSaveManual(e)}>
            <Select
              label="Security"
              value={selectedSec?.securityId ?? ""}
              onChange={setOverrideSecId}
              options={allRows.map((r) => ({
                value: r.securityId,
                label: `${r.exchange}:${r.symbol} (${r.currency})`,
              }))}
            />
            <DateField label="Date" value={overrideDate} onChange={setOverrideDate} max={todayUk()} />
            <NumberField
              label={selectedSec?.currency === "GBX" ? "Close (GBX pence)" : `Close (${selectedSec?.currency ?? "GBP"})`}
              value={overrideClose}
              onChange={setOverrideClose}
              placeholder="e.g. 1250"
            />
            <Button primary type="submit" disabled={saving || !online}>
              {saving ? "Saving..." : "Save Manual Close"}
            </Button>
          </form>
        ) : (
          <p className="dt-note">{allRows.length === 0 ? "No fund securities loaded." : noPermissionText("trade")}</p>
        )}
        {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
      </div>
    </div>
  );
}
