import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  DateRangeInputs,
  EmptyState,
  ErrorState,
  LoadingRows,
  PriceChart,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { formatMoney, formatPct, RANGE_OPTIONS, useAttrData } from "../useAttrData";

type BucketMode = "position" | "currency" | "exchange" | "assetClass";

interface ExposureRow {
  key: string;
  label: string;
  longValue: number;
  shortValue: number;
  grossValue: number;
  netValue: number;
  pctGross: number;
  pctNav: number;
}

export default function Exposure({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const optFrom = /^\d{4}-\d{2}-\d{2}$/.test(options["from"] ?? "") ? options["from"]! : "";
  const optTo = /^\d{4}-\d{2}-\d{2}$/.test(options["to"] ?? "") ? options["to"]! : "";
  const data = useAttrData({ bench: options["bench"], range: options["range"], from: optFrom || undefined, to: optTo || undefined });
  const [bucket, setBucket] = useState<BucketMode>("position");

  const rows: ExposureRow[] = useMemo(() => {
    const map = new Map<string, { long: number; short: number }>();
    for (const s of data.snapshots) {
      if (s.closed) continue;
      const k =
        bucket === "position"
          ? `${s.symbol} (${s.exchange})`
          : bucket === "currency"
            ? s.currency
            : bucket === "exchange"
              ? s.exchange
              : s.assetClass || "Other";
      const cur = map.get(k) ?? { long: 0, short: 0 };
      if (s.marketValueBase >= 0) cur.long += s.marketValueBase;
      else cur.short += Math.abs(s.marketValueBase);
      map.set(k, cur);
    }

    return [...map.entries()].map(([k, v]) => {
      const grossValue = v.long + v.short;
      const netValue = v.long - v.short;
      return {
        key: k,
        label: k,
        longValue: v.long,
        shortValue: v.short,
        grossValue,
        netValue,
        pctGross: data.grossBase > 0 ? (grossValue / data.grossBase) * 100 : 0,
        pctNav: data.navBase !== 0 ? (netValue / data.navBase) * 100 : 0,
      };
    });
  }, [data.snapshots, data.grossBase, data.navBase, bucket]);

  useWindowStatus({
    source: `Live positions + trade-replayed exposure (${data.baseCurrency})`,
    rows: rows.length,
    updatedAt: null,
    stale: false,
  });

  const cols: Column<ExposureRow>[] = [
    { key: "label", header: bucket === "position" ? "Position" : "Bucket", sortValue: (r) => r.label, render: (r) => <strong>{r.label}</strong> },
    {
      key: "long",
      header: "Long",
      numeric: true,
      sortValue: (r) => r.longValue,
      render: (r) => <span className={r.longValue > 0 ? "rs-up" : "rs-muted"}>{formatMoney(r.longValue, data.baseCurrency)}</span>,
    },
    {
      key: "short",
      header: "Short",
      numeric: true,
      sortValue: (r) => r.shortValue,
      render: (r) => <span className={r.shortValue > 0 ? "rs-down" : "rs-muted"}>{formatMoney(r.shortValue, data.baseCurrency)}</span>,
    },
    {
      key: "gross",
      header: "Gross",
      numeric: true,
      sortValue: (r) => r.grossValue,
      render: (r) => formatMoney(r.grossValue, data.baseCurrency),
    },
    {
      key: "net",
      header: "Net",
      numeric: true,
      sortValue: (r) => r.netValue,
      render: (r) => (
        <span className={r.netValue > 0 ? "rs-up" : r.netValue < 0 ? "rs-down" : "rs-muted"}>
          {formatMoney(r.netValue, data.baseCurrency)}
        </span>
      ),
    },
    {
      key: "pctGross",
      header: "% Gross",
      numeric: true,
      sortValue: (r) => r.pctGross,
      render: (r) => formatPct(r.pctGross, 1),
    },
    {
      key: "pctNav",
      header: "% NAV",
      numeric: true,
      sortValue: (r) => r.pctNav,
      render: (r) => formatPct(r.pctNav, 1),
    },
  ];

  const grossPctNav = data.navBase !== 0 ? (data.grossBase / Math.abs(data.navBase)) * 100 : 0;
  const netPctNav = data.navBase !== 0 ? (data.netBase / Math.abs(data.navBase)) * 100 : 0;

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Portfolio Exposure ({data.baseCurrency})</h2>
          <div className="rs-head__sub">Gross, net, long &amp; short exposure breakdown and timeline</div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Summary</Button>
          <Button onClick={() => setSubpage("BRINS")}>Brinson Attribution</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Exposure breakdown">
          <span className="rs-group__label">Breakdown</span>
          {(
            [
              ["position", "Position"],
              ["currency", "Currency"],
              ["exchange", "Exchange"],
              ["assetClass", "Asset Class"],
            ] as [BucketMode, string][]
          ).map(([key, label]) => (
            <Button key={key} className={bucket === key ? "rs-on" : ""} onClick={() => setBucket(key)}>
              {label}
            </Button>
          ))}
        </div>
        <div className="rs-group" role="group" aria-label="Date range">
          <span className="rs-group__label">Range</span>
          {RANGE_OPTIONS.map((r) => (
            <Button
              key={r}
              className={data.range === r ? "rs-on" : "rs-off"}
              aria-pressed={data.range === r}
              onClick={() => setOptions({ range: r, from: null, to: null })}
            >
              {r}
            </Button>
          ))}
        </div>
        <DateRangeInputs
          label="Dates"
          ariaLabelPrefix="Exposure"
          from={optFrom || data.fromDate || ""}
          to={optTo || data.toDate || ""}
          active={data.range === "CUSTOM"}
          onChange={(from, to) => setOptions({ range: "CUSTOM", from: from || null, to: to || null })}
          onClear={() => setOptions({ range: "1Y", from: null, to: null })}
        />
      </div>

      {data.error && <ErrorState message="Could not load exposure data." details={data.error} onRetry={data.reloadPortfolio} />}

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Gross Exposure</span>
          <span className="rs-cell__value">{formatMoney(data.grossBase, data.baseCurrency)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Net Exposure</span>
          <span className={`rs-cell__value ${data.netBase > 0 ? "rs-up" : data.netBase < 0 ? "rs-down" : ""}`}>
            {formatMoney(data.netBase, data.baseCurrency)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Long Exposure</span>
          <span className="rs-cell__value rs-up">{formatMoney(data.longBase, data.baseCurrency)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Short Exposure</span>
          <span className={`rs-cell__value ${data.shortBase > 0 ? "rs-down" : "rs-muted"}`}>
            {formatMoney(data.shortBase, data.baseCurrency)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Gross / NAV</span>
          <span className="rs-cell__value">{formatPct(grossPctNav, 1)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Net / NAV</span>
          <span className="rs-cell__value">{formatPct(netPctNav, 1)}</span>
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Gross / Net / Long / Short Timeline ({data.baseCurrency})</h3>
        {data.loading && data.exposureTimeline.length === 0 ? (
          <LoadingRows rows={5} />
        ) : data.exposureTimeline.length === 0 ? (
          <EmptyState>No exposure timeline available for the selected range.</EmptyState>
        ) : (
          <PriceChart
            ariaLabel="Gross, net, long and short exposure timeline"
            height={250}
            valueFormat={(n) => formatMoney(n, data.baseCurrency)}
            series={[
              {
                label: "Gross",
                points: data.exposureTimeline.map((p) => ({ date: p.date, value: p.gross })),
                tone: "primary",
              },
              {
                label: "Net",
                points: data.exposureTimeline.map((p) => ({ date: p.date, value: p.net })),
                tone: "secondary",
              },
              {
                label: "Short",
                points: data.exposureTimeline.map((p) => ({ date: p.date, value: p.short })),
                tone: "muted",
                dashed: true,
              },
            ]}
          />
        )}
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Exposure Breakdown</h3>
        {data.loading && rows.length === 0 ? (
          <LoadingRows rows={5} />
        ) : rows.length === 0 ? (
          <EmptyState>No open positions found.</EmptyState>
        ) : (
          <DataTable
            label="Portfolio exposure breakdown"
            columns={cols}
            rows={rows}
            rowKey={(r) => r.key}
            initialSort={{ key: "gross", dir: "desc" }}
            exportCsv="attr-exposure"
          />
        )}
      </div>
    </div>
  );
}
