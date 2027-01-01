import { useMemo, useState } from "react";
import { api, errorText } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  DateRangeInputs,
  EmptyState,
  FormMessage,
  LoadingRows,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
  type TotalsRow,
} from "@shared/ui";
import { computeBrinson, computeTradeAwareBrinsonGroups } from "../attrMath";
import type { AttrBenchmark, BrinsonInput, BrinsonRow } from "../types";
import { formatPct, RANGE_OPTIONS, useAttrData } from "../useAttrData";

type GroupBy = "currency" | "exchange" | "sector";

function parseComponentsText(raw: string): { symbol: string; weight: number }[] {
  return raw
    .split(/[\n,;]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [symRaw, wRaw] = part.split(/[:=\s]+/).filter(Boolean);
      const symbol = (symRaw ?? "").toUpperCase();
      const weight = wRaw !== undefined ? Number(wRaw) : 1;
      return { symbol, weight };
    })
    .filter((c) => c.symbol.length > 0 && Number.isFinite(c.weight) && c.weight > 0);
}

function parseSectorMapText(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(/[\n,;]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const sepIdx = trimmed.search(/[:=]/);
    if (sepIdx <= 0) continue;
    const sym = trimmed.slice(0, sepIdx).trim().toUpperCase();
    const tag = trimmed.slice(sepIdx + 1).trim();
    if (sym && tag) out[sym] = tag;
  }
  return out;
}

function formatComponentsText(b: AttrBenchmark): string {
  return b.components.map((c) => `${c.symbol}:${c.weight}`).join(", ");
}

function formatSectorMapText(b: AttrBenchmark): string {
  return Object.entries(b.sectorMap)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
}

export default function Brinson({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const optFrom = /^\d{4}-\d{2}-\d{2}$/.test(options["from"] ?? "") ? options["from"]! : "";
  const optTo = /^\d{4}-\d{2}-\d{2}$/.test(options["to"] ?? "") ? options["to"]! : "";
  const data = useAttrData({ bench: options["bench"], range: options["range"], from: optFrom || undefined, to: optTo || undefined });

  const [groupBy, setGroupBy] = useState<GroupBy>("currency");
  const [editing, setEditing] = useState<AttrBenchmark | null>(null);
  const [name, setName] = useState("");
  const [componentsText, setComponentsText] = useState("SPY:0.6, QQQ:0.4");
  const [sectorMapText, setSectorMapText] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const brinson = useMemo(() => {
    const sectorMap = data.selectedBenchmark.sectorMap;
    const portGroups = new Map<string, { w: number; r: number }>();
    const groupRows = computeTradeAwareBrinsonGroups({
      trades: data.trades,
      dates: data.activeDates,
      anchorPrevDate: data.anchorPrevDate,
      posBarsBySecId: data.posBars,
      fxBarsByCcy: data.fxBars,
      liveQuotes: data.liveQuotes,
      liveFx: data.liveFx,
      isLiveEnd: data.isLiveEnd,
      groupKeyOf: (meta) =>
        groupBy === "currency"
          ? meta.currency
          : groupBy === "exchange"
            ? meta.exchange
            : sectorMap[meta.symbol] ?? "Unclassified",
    });

    for (const row of groupRows) {
      portGroups.set(row.group, { w: row.wp, r: row.rp });
    }

    const benchGroups = new Map<string, { w: number; wr: number }>();
    const totalBw = data.selectedBenchmark.components.reduce((s, c) => s + c.weight, 0);
    for (const c of data.selectedBenchmark.components) {
      const sym = c.symbol.toUpperCase();
      const normW = totalBw > 0 ? c.weight / totalBw : 0;
      const r = data.benchmarkReturnBySymbol[sym] ?? data.benchmarkTotalReturn;
      const mapped = data.selectedBenchmark.sectorMap[sym];
      const key =
        groupBy === "sector"
          ? mapped ?? sym
          : groupBy === "currency"
            ? "USD"
            : groupBy === "exchange"
              ? "BENCH"
              : sym;
      const cur = benchGroups.get(key) ?? { w: 0, wr: 0 };
      cur.w += normW;
      cur.wr += normW * r;
      benchGroups.set(key, cur);
    }

    const allKeys = new Set<string>([...portGroups.keys(), ...benchGroups.keys()]);
    const inputs: BrinsonInput[] = [...allKeys].sort().map((group) => {
      const p = portGroups.get(group);
      const b = benchGroups.get(group);
      const wp = p?.w ?? 0;
      const wb = b?.w ?? 0;
      const rp = wp > 0 && p ? p.r : data.benchmarkTotalReturn;
      const rb = wb > 0 && b ? b.wr / wb : data.benchmarkTotalReturn;
      return { group, wp, wb, rp, rb };
    });

    return computeBrinson(inputs);
  }, [
    data.trades,
    data.activeDates,
    data.anchorPrevDate,
    data.posBars,
    data.fxBars,
    data.liveQuotes,
    data.liveFx,
    data.isLiveEnd,
    data.selectedBenchmark,
    data.benchmarkReturnBySymbol,
    data.benchmarkTotalReturn,
    groupBy,
  ]);

  useWindowStatus({
    source: `BHB attribution (${groupBy}) vs ${data.selectedBenchmark.name}`,
    rows: brinson.rows.length,
    updatedAt: null,
    stale: false,
  });

  const resetForm = () => {
    setEditing(null);
    setName("");
    setComponentsText("SPY:0.6, QQQ:0.4");
    setSectorMapText("");
  };

  const saveBenchmark = async () => {
    setMsg(null);
    const components = parseComponentsText(componentsText);
    const sectorMap = parseSectorMapText(sectorMapText);
    if (!name.trim() || components.length === 0) {
      setMsg({ kind: "error", text: "Provide a benchmark name and at least one SYMBOL:weight entry." });
      return;
    }
    setBusy(true);
    try {
      if (editing) {
        await api.patch(`/api/attr/benchmarks/${encodeURIComponent(editing.benchId)}`, {
          version: editing.version,
          name: name.trim(),
          components,
          sectorMap,
        });
        setMsg({ kind: "success", text: `Updated benchmark "${name.trim()}".` });
      } else {
        await api.post("/api/attr/benchmarks", {
          name: name.trim(),
          components,
          sectorMap,
        });
        setMsg({ kind: "success", text: `Created benchmark "${name.trim()}".` });
      }
      resetForm();
      data.reloadBenchmarks();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const deleteBenchmark = async (b: AttrBenchmark) => {
    setMsg(null);
    try {
      await api.delete(`/api/attr/benchmarks/${encodeURIComponent(b.benchId)}`);
      if (editing?.benchId === b.benchId) resetForm();
      setMsg({ kind: "success", text: `Deleted benchmark "${b.name}".` });
      data.reloadBenchmarks();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const effectCell = (v: number) => (
    <span className={v > 1e-6 ? "rs-up" : v < -1e-6 ? "rs-down" : "rs-muted"}>{formatPct(v * 100, 2, true)}</span>
  );

  const cols: Column<BrinsonRow>[] = [
    { key: "group", header: "Group", sortValue: (r) => r.group, render: (r) => <strong>{r.group}</strong> },
    {
      key: "wp",
      header: "Port Wt",
      numeric: true,
      sortValue: (r) => r.wp * 100,
      render: (r) => formatPct(r.wp * 100, 1),
    },
    {
      key: "wb",
      header: "Bench Wt",
      numeric: true,
      sortValue: (r) => r.wb * 100,
      render: (r) => formatPct(r.wb * 100, 1),
    },
    {
      key: "aw",
      header: "Active Wt",
      numeric: true,
      sortValue: (r) => r.activeWeight * 100,
      render: (r) => effectCell(r.activeWeight),
    },
    {
      key: "rp",
      header: "Port Ret",
      numeric: true,
      sortValue: (r) => r.rp * 100,
      render: (r) => effectCell(r.rp),
    },
    {
      key: "rb",
      header: "Bench Ret",
      numeric: true,
      sortValue: (r) => r.rb * 100,
      render: (r) => effectCell(r.rb),
    },
    {
      key: "alloc",
      header: "Allocation",
      numeric: true,
      sortValue: (r) => r.allocation * 100,
      render: (r) => effectCell(r.allocation),
    },
    {
      key: "sel",
      header: "Selection",
      numeric: true,
      sortValue: (r) => r.selection * 100,
      render: (r) => effectCell(r.selection),
    },
    {
      key: "inter",
      header: "Interaction",
      numeric: true,
      sortValue: (r) => r.interaction * 100,
      render: (r) => effectCell(r.interaction),
    },
    {
      key: "total",
      header: "Total Effect",
      numeric: true,
      sortValue: (r) => r.totalEffect * 100,
      render: (r) => <strong>{effectCell(r.totalEffect)}</strong>,
    },
  ];

  const totals: TotalsRow[] = [
    {
      key: "sum",
      accent: ["total"],
      cells: {
        group: "Total",
        wp: formatPct(brinson.totalPortfolioWeight * 100, 1),
        wb: formatPct(brinson.totalBenchmarkWeight * 100, 1),
        aw: effectCell(brinson.totalPortfolioWeight - brinson.totalBenchmarkWeight),
        rp: effectCell(brinson.totalPortfolioReturn),
        rb: effectCell(brinson.totalBenchmarkReturn),
        alloc: effectCell(brinson.totalAllocation),
        sel: effectCell(brinson.totalSelection),
        inter: effectCell(brinson.totalInteraction),
        total: effectCell(brinson.totalEffect),
      },
    },
  ];

  const benchCols: Column<AttrBenchmark>[] = [
    {
      key: "name",
      header: "Benchmark",
      sortValue: (b) => b.name,
      render: (b) => (
        <button type="button" className="rs-link" onClick={() => setOptions({ bench: b.name })}>
          <strong>{b.name}</strong>
        </button>
      ),
    },
    {
      key: "components",
      header: "Components",
      csvValue: (b) => formatComponentsText(b),
      render: (b) => formatComponentsText(b),
    },
    {
      key: "sectors",
      header: "Sector Map",
      csvValue: (b) => formatSectorMapText(b),
      render: (b) => formatSectorMapText(b) || <span className="rs-muted">—</span>,
    },
    {
      key: "ver",
      header: "Ver",
      numeric: true,
      sortValue: (b) => b.version,
      render: (b) => `v${b.version}`,
    },
    {
      key: "act",
      header: "",
      render: (b) => (
        <div className="rs-actions">
          <Button
            onClick={() => {
              setEditing(b);
              setName(b.name);
              setComponentsText(formatComponentsText(b));
              setSectorMapText(formatSectorMapText(b));
              setMsg(null);
            }}
          >
            Edit
          </Button>
          <Button onClick={() => void deleteBenchmark(b)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Brinson-Hood-Beebower Attribution — vs {data.selectedBenchmark.name}</h2>
          <div className="rs-head__sub">
            {data.fromDate && data.toDate
              ? `${data.fromDate} to ${data.toDate} (${data.activeDates.length} trading days) · Allocation + Selection + Interaction = Active Return (${data.range})`
              : `Allocation + Selection + Interaction = Active Return (${data.range})`}
          </div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Summary</Button>
          <Button onClick={() => setSubpage("EXPOS")}>Exposure</Button>
        </div>
      </div>

      <div className="rs-controls">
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
          ariaLabelPrefix="Brinson"
          from={optFrom || data.fromDate || ""}
          to={optTo || data.toDate || ""}
          active={data.range === "CUSTOM"}
          onChange={(from, to) => setOptions({ range: "CUSTOM", from: from || null, to: to || null })}
          onClear={() => setOptions({ range: "1Y", from: null, to: null })}
        />
        <div className="rs-group" role="group" aria-label="Group by">
          <span className="rs-group__label">Group by</span>
          {(["currency", "exchange", "sector"] as GroupBy[]).map((g) => (
            <Button key={g} className={groupBy === g ? "rs-on" : "rs-off"} aria-pressed={groupBy === g} onClick={() => setGroupBy(g)}>
              {g === "currency" ? "Currency" : g === "exchange" ? "Exchange" : "Sector Tag"}
            </Button>
          ))}
        </div>
        <div className="rs-group" role="group" aria-label="Benchmark">
          <span className="rs-group__label">Benchmark</span>
          {data.benchmarks.map((b) => (
            <Button
              key={b.benchId}
              className={data.selectedBenchmark.benchId === b.benchId ? "rs-on" : "rs-off"}
              aria-pressed={data.selectedBenchmark.benchId === b.benchId}
              onClick={() => setOptions({ bench: b.name })}
            >
              {b.name}
            </Button>
          ))}
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Portfolio Ret</span>
          <span className="rs-cell__value">{effectCell(brinson.totalPortfolioReturn)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Benchmark Ret</span>
          <span className="rs-cell__value">{effectCell(brinson.totalBenchmarkReturn)}</span>
        </div>
        <div className="rs-cell" title="Portfolio Return minus Benchmark Return over the selected period (outperformance or underperformance)">
          <span className="rs-cell__label">Active Return</span>
          <span className="rs-cell__value">{effectCell(brinson.activeReturn)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Allocation</span>
          <span className="rs-cell__value">{effectCell(brinson.totalAllocation)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Selection</span>
          <span className="rs-cell__value">{effectCell(brinson.totalSelection)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Interaction</span>
          <span className="rs-cell__value">{effectCell(brinson.totalInteraction)}</span>
        </div>
      </div>

      {data.loading && brinson.rows.length === 0 ? (
        <LoadingRows rows={5} />
      ) : brinson.rows.length === 0 ? (
        <EmptyState>No positions or benchmark components available for attribution.</EmptyState>
      ) : (
        <DataTable
          label="Brinson-Hood-Beebower attribution table"
          columns={cols}
          rows={brinson.rows}
          rowKey={(r) => r.group}
          totals={totals}
          initialSort={{ key: "total", dir: "desc" }}
          exportCsv="attr-brinson"
        />
      )}

      <div className="rs-card">
        <h3 className="rs-card__title">
          {editing ? `Edit benchmark: ${editing.name} (v${editing.version})` : "New custom benchmark config (D1)"}
        </h3>
        <div className="ui-form">
          <TextField label="Name" value={name} onChange={setName} placeholder="e.g. Global Growth 70/30" maxLength={100} />
          <TextField
            label="Components (SYMBOL:weight)"
            value={componentsText}
            onChange={setComponentsText}
            placeholder="SPY:0.6, QQQ:0.4"
          />
          <TextField
            label="Sector tags (SYMBOL=Sector)"
            value={sectorMapText}
            onChange={setSectorMapText}
            placeholder="NVDA=Tech, AAPL=Tech, SPY=Broad"
          />
          <div className="rs-actions">
            <Button primary disabled={busy} onClick={() => void saveBenchmark()}>
              {editing ? "Save changes" : "Create benchmark"}
            </Button>
            {editing && <Button onClick={resetForm}>Cancel</Button>}
          </div>
          {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Saved benchmarks ({data.savedBenchmarks.length})</h3>
        {data.savedBenchmarks.length === 0 ? (
          <EmptyState>No custom benchmarks saved yet. Built-in SPY, QQQ, IWV and 60/40 are always available.</EmptyState>
        ) : (
          <DataTable
            label="Saved custom benchmarks"
            columns={benchCols}
            rows={data.savedBenchmarks}
            rowKey={(b) => b.benchId}
            exportCsv="attr-benchmarks"
          />
        )}
      </div>
    </div>
  );
}
