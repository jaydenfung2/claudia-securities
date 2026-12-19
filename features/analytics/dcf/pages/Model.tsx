import { useEffect, useMemo, useState } from "react";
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
  NumberField,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
} from "@shared/ui";
import {
  computeWacc,
  fmtMoneyCompact,
  fmtPct1,
  fmtPrice,
  projectDcf,
  scenarioSummary,
  solveReverseDcf,
} from "../dcfMath";
import type { DcfAssumptions, DcfProjectionYear, SavedDcfModel } from "../types";
import { resolveActiveAssumptions, useDcfData } from "../useDcfData";
import "../dcf.css";

interface ScenarioRow {
  label: string;
  weight: string;
  revGrowth: number | null;
  wacc: number | null;
  gordon: number | null;
  exit: number | null;
  blended: number | null;
  upside: number | null;
}

const parseNum = (raw: string, fallback: number): number => {
  if (raw.trim() === "" || raw.trim() === "-") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};

export default function Model({ ticker, options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const setOptions = useSetOptions();
  const data = useDcfData(ticker);

  const modelsRes = useApi<{ models: SavedDcfModel[] }>(
    `/api/dcf/models?symbol=${encodeURIComponent(data.symbol)}`,
  );
  const savedModels = useMemo(() => modelsRes.data?.models ?? [], [modelsRes.data]);
  const selectedSaved = useMemo(
    () => (options["model"] ? savedModels.find((m) => m.modelId === options["model"]) : undefined),
    [options, savedModels],
  );

  const [draft, setDraft] = useState<DcfAssumptions | null>(null);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [modelName, setModelName] = useState("");
  const [modelNote, setModelNote] = useState("");
  const [saveMsg, setSaveMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const sourceKey = `${data.symbol}:${selectedSaved?.modelId ?? "seed"}:${data.fa?.latestFiling?.accession ?? "none"}:${data.riskFreePct}`;

  useEffect(() => {
    if (data.loading) return;
    if (sourceKey !== loadedKey) {
      const next = resolveActiveAssumptions(data.seeded, selectedSaved, options, data.livePrice);
      setDraft(next);
      setLoadedKey(sourceKey);
      if (selectedSaved) {
        setModelName(selectedSaved.name);
        setModelNote(selectedSaved.note ?? "");
      }
    }
  }, [data.loading, data.seeded, data.livePrice, selectedSaved, options, sourceKey, loadedKey]);

  const active = useMemo<DcfAssumptions>(() => {
    const base = draft ?? data.seeded;
    return { ...base, currentPrice: data.livePrice ?? base.currentPrice ?? null };
  }, [draft, data.seeded, data.livePrice]);

  const result = useMemo(() => projectDcf(active), [active]);
  const scenarios = useMemo(() => scenarioSummary(active), [active]);
  const reverseCagr = useMemo(
    () => (active.currentPrice && active.currentPrice > 0 ? solveReverseDcf(active, active.currentPrice) : null),
    [active],
  );

  useWindowStatus({
    source: data.fa ? "SEC EDGAR + live quote" : "Manual assumptions",
    rows: result.projections.length,
    updatedAt: data.fa?.builtAt ?? null,
    stale: data.fa?.stale ?? false,
  });

  const patch = (update: Partial<DcfAssumptions>) => {
    setDraft((prev) => ({ ...(prev ?? data.seeded), ...update }));
  };

  const applyWaccBuildup = () => {
    const rf = active.riskFreePct ?? data.riskFreePct;
    const beta = active.beta ?? data.beta;
    const erp = active.erpPct ?? 5.0;
    const preTaxKd = active.preTaxCostOfDebtPct ?? rf + 1.5;
    const marketCap =
      active.currentPrice && active.currentPrice > 0
        ? active.currentPrice * active.dilutedShares
        : active.baseRevenue * 3;
    const wacc = computeWacc({
      riskFreePct: rf,
      beta,
      erpPct: erp,
      preTaxCostOfDebtPct: preTaxKd,
      taxRatePct: active.taxRatePct,
      marketCap,
      totalDebt: active.totalDebt,
    });
    patch({ waccPct: Number(wacc.toFixed(2)) });
  };

  const saveNewModel = async () => {
    if (!modelName.trim()) {
      setSaveMsg({ kind: "error", text: "Enter a name for this DCF model." });
      return;
    }
    setSaving(true);
    setSaveMsg(null);
    try {
      const res = await api.post<{ model: SavedDcfModel }>("/api/dcf/models", {
        symbol: data.symbol,
        name: modelName.trim(),
        assumptions: active,
        note: modelNote.trim() || null,
      });
      setSaveMsg({ kind: "success", text: `Saved "${res.model.name}" to team models.` });
      setOptions({ model: res.model.modelId });
      modelsRes.reload();
    } catch (e) {
      setSaveMsg({ kind: "error", text: errorText(e) });
    } finally {
      setSaving(false);
    }
  };

  const updateSavedModel = async () => {
    if (!selectedSaved) return;
    setSaving(true);
    setSaveMsg(null);
    try {
      const res = await api.patch<{ model: SavedDcfModel }>(
        `/api/dcf/models/${encodeURIComponent(selectedSaved.modelId)}`,
        {
          version: selectedSaved.version,
          name: modelName.trim() || selectedSaved.name,
          assumptions: active,
          note: modelNote.trim() || null,
        },
      );
      setSaveMsg({ kind: "success", text: `Updated "${res.model.name}" (v${res.model.version}).` });
      modelsRes.reload();
    } catch (e) {
      setSaveMsg({ kind: "error", text: errorText(e) });
    } finally {
      setSaving(false);
    }
  };

  const deleteSavedModel = async (id: string) => {
    setSaveMsg(null);
    try {
      await api.delete(`/api/dcf/models/${encodeURIComponent(id)}`);
      if (options["model"] === id) setOptions({ model: null });
      setSaveMsg({ kind: "success", text: "Deleted saved DCF model." });
      modelsRes.reload();
    } catch (e) {
      setSaveMsg({ kind: "error", text: errorText(e) });
    }
  };

  const scenarioRows: ScenarioRow[] = [
    {
      label: "Bear",
      weight: "25%",
      revGrowth: Math.max(-25, active.revenueGrowthPct - 4),
      wacc: active.waccPct + 1.5,
      gordon: scenarios.bear.pricePerShareGordon,
      exit: scenarios.bear.pricePerShareExit,
      blended: scenarios.bear.impliedPrice,
      upside: scenarios.bear.upsidePct,
    },
    {
      label: "Base",
      weight: "50%",
      revGrowth: active.revenueGrowthPct,
      wacc: active.waccPct,
      gordon: scenarios.base.pricePerShareGordon,
      exit: scenarios.base.pricePerShareExit,
      blended: scenarios.base.impliedPrice,
      upside: scenarios.base.upsidePct,
    },
    {
      label: "Bull",
      weight: "25%",
      revGrowth: Math.min(80, active.revenueGrowthPct + 4),
      wacc: Math.max(3, active.waccPct - 1.0),
      gordon: scenarios.bull.pricePerShareGordon,
      exit: scenarios.bull.pricePerShareExit,
      blended: scenarios.bull.impliedPrice,
      upside: scenarios.bull.upsidePct,
    },
    {
      label: "Weighted",
      weight: "100%",
      revGrowth: null,
      wacc: null,
      gordon: null,
      exit: null,
      blended: scenarios.weightedPrice,
      upside:
        active.currentPrice && active.currentPrice > 0
          ? ((scenarios.weightedPrice - active.currentPrice) / active.currentPrice) * 100
          : null,
    },
  ];

  const scenarioCols: Column<ScenarioRow>[] = [
    { key: "label", header: "Case", render: (r) => <strong>{r.label}</strong>, csvValue: (r) => r.label },
    { key: "wt", header: "Weight", numeric: true, render: (r) => r.weight, csvValue: (r) => r.weight },
    { key: "g", header: "Rev CAGR", numeric: true, render: (r) => fmtPct1(r.revGrowth), csvValue: (r) => r.revGrowth ?? "" },
    { key: "wacc", header: "WACC", numeric: true, render: (r) => fmtPct1(r.wacc), csvValue: (r) => r.wacc ?? "" },
    { key: "gor", header: "Gordon $", numeric: true, render: (r) => fmtPrice(r.gordon), csvValue: (r) => r.gordon?.toFixed(2) ?? "" },
    { key: "ext", header: "Exit Mult $", numeric: true, render: (r) => fmtPrice(r.exit), csvValue: (r) => r.exit?.toFixed(2) ?? "" },
    { key: "bl", header: "Implied $", numeric: true, render: (r) => <strong>{fmtPrice(r.blended)}</strong>, csvValue: (r) => r.blended?.toFixed(2) ?? "" },
    {
      key: "up",
      header: "Upside",
      numeric: true,
      render: (r) => (
        <span className={r.upside !== null && r.upside >= 0 ? "rs-up" : "rs-down"}>{fmtPct1(r.upside, true)}</span>
      ),
      csvValue: (r) => r.upside?.toFixed(1) ?? "",
    },
  ];

  const projCols: Column<DcfProjectionYear>[] = [
    { key: "yr", header: "Year", render: (r) => <strong>Y{r.year}</strong>, csvValue: (r) => `Y${r.year}` },
    { key: "rev", header: "Revenue", numeric: true, render: (r) => fmtMoneyCompact(r.revenue), csvValue: (r) => r.revenue.toFixed(0) },
    { key: "ebit", header: "EBIT", numeric: true, render: (r) => fmtMoneyCompact(r.ebit), csvValue: (r) => r.ebit.toFixed(0) },
    { key: "nopat", header: "NOPAT", numeric: true, render: (r) => fmtMoneyCompact(r.nopat), csvValue: (r) => r.nopat.toFixed(0) },
    { key: "da", header: "D&A", numeric: true, render: (r) => fmtMoneyCompact(r.da), csvValue: (r) => r.da.toFixed(0) },
    { key: "ebitda", header: "EBITDA", numeric: true, render: (r) => fmtMoneyCompact(r.ebitda), csvValue: (r) => r.ebitda.toFixed(0) },
    { key: "capex", header: "Capex", numeric: true, render: (r) => fmtMoneyCompact(r.capex), csvValue: (r) => r.capex.toFixed(0) },
    { key: "nwc", header: "ΔNWC", numeric: true, render: (r) => fmtMoneyCompact(r.deltaNwc), csvValue: (r) => r.deltaNwc.toFixed(0) },
    { key: "ufcf", header: "UFCF", numeric: true, render: (r) => <strong>{fmtMoneyCompact(r.ufcf)}</strong>, csvValue: (r) => r.ufcf.toFixed(0) },
    { key: "df", header: "Disc Fct", numeric: true, render: (r) => r.discountFactor.toFixed(3), csvValue: (r) => r.discountFactor.toFixed(4) },
    { key: "pv", header: "PV UFCF", numeric: true, render: (r) => fmtMoneyCompact(r.pvUfcf), csvValue: (r) => r.pvUfcf.toFixed(0) },
  ];

  const savedCols: Column<SavedDcfModel>[] = [
    {
      key: "name",
      header: "Model",
      render: (m) => (
        <button
          type="button"
          className="rs-link"
          onClick={() => {
            setDraft({ ...m.assumptions });
            setModelName(m.name);
            setModelNote(m.note ?? "");
            setOptions({ model: m.modelId });
          }}
        >
          <strong>{m.name}</strong>
        </button>
      ),
    },
    { key: "yr", header: "Horizon", numeric: true, render: (m) => `${m.assumptions.years}Y` },
    { key: "g", header: "Growth", numeric: true, render: (m) => fmtPct1(m.assumptions.revenueGrowthPct) },
    { key: "w", header: "WACC", numeric: true, render: (m) => fmtPct1(m.assumptions.waccPct) },
    { key: "tg", header: "TG", numeric: true, render: (m) => fmtPct1(m.assumptions.terminalGrowthPct) },
    { key: "by", header: "Saved", render: (m) => `${m.createdBy} · ${formatDay(m.createdAt.slice(0, 10))} · v${m.version}` },
    {
      key: "act",
      header: "",
      render: (m) => (
        <div className="rs-actions">
          <Button
            onClick={() => {
              setDraft({ ...m.assumptions });
              setModelName(m.name);
              setModelNote(m.note ?? "");
              setOptions({ model: m.modelId });
            }}
          >
            Load
          </Button>
          <Button onClick={() => void deleteSavedModel(m.modelId)}>Delete</Button>
        </div>
      ),
    },
  ];

  const chartSeries = useMemo(
    () => [
      {
        label: "Revenue ($B)",
        tone: "primary" as const,
        dots: true,
        points: result.projections.map((p) => ({ x: p.year, y: p.revenue / 1e9, label: `Y${p.year}` })),
      },
      {
        label: "EBIT ($B)",
        tone: "secondary" as const,
        dots: true,
        points: result.projections.map((p) => ({ x: p.year, y: p.ebit / 1e9, label: `Y${p.year}` })),
      },
      {
        label: "UFCF ($B)",
        tone: "up" as const,
        dots: true,
        points: result.projections.map((p) => ({ x: p.year, y: p.ufcf / 1e9, label: `Y${p.year}` })),
      },
    ],
    [result.projections],
  );

  if (data.error) {
    return (
      <div className="page">
        <ErrorState message={`Could not load data for ${data.symbol}.`} details={data.error} onRetry={data.reload} />
      </div>
    );
  }

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">
            DCF Valuation — {data.symbol}
            {data.fa?.entityName ? ` (${data.fa.entityName})` : ""}
          </h2>
          <span className="rs-head__sub">
            {data.riskFreeLive ? `10Y UST ${data.riskFreePct.toFixed(2)}% (live)` : `10Y UST ${data.riskFreePct.toFixed(2)}% (fallback)`}
            {" · "}
            {data.betaComputed ? `Beta ${data.beta.toFixed(2)} (vs SPY 1Y)` : `Beta ${data.beta.toFixed(2)} (default)`}
            {selectedSaved ? ` · Loaded: ${selectedSaved.name} (v${selectedSaved.version})` : ""}
          </span>
        </div>
        <div className="rs-actions">
          <Button className={active.years === 5 ? "rs-on" : ""} onClick={() => { patch({ years: 5 }); setOptions({ years: "5" }); }}>
            5Y
          </Button>
          <Button className={active.years === 10 ? "rs-on" : ""} onClick={() => { patch({ years: 10 }); setOptions({ years: "10" }); }}>
            10Y
          </Button>
          <Button onClick={() => setSubpage("SENS")}>Sensitivity</Button>
          <Button onClick={() => setSubpage("FIELD")}>Football Field</Button>
        </div>
      </div>

      {data.loading && !draft ? (
        <LoadingRows rows={6} />
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Live Price</span>
              <span className="rs-cell__value">{fmtPrice(active.currentPrice)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Implied (Blended)</span>
              <span className="rs-cell__value">{fmtPrice(result.impliedPrice)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Upside / Down</span>
              <span className={`rs-cell__value ${result.upsidePct !== null && result.upsidePct >= 0 ? "rs-up" : "rs-down"}`}>
                {fmtPct1(result.upsidePct, true)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Gordon Value</span>
              <span className="rs-cell__value">{fmtPrice(result.pricePerShareGordon)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Exit Mult Value</span>
              <span className="rs-cell__value">{fmtPrice(result.pricePerShareExit)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">WACC</span>
              <span className="rs-cell__value">{fmtPct1(active.waccPct)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Implied Rev CAGR</span>
              <span className="rs-cell__value">{reverseCagr !== null ? fmtPct1(reverseCagr) : "n/a"}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Weighted Target</span>
              <span className="rs-cell__value">{fmtPrice(scenarios.weightedPrice)}</span>
            </div>
          </div>

          <div className="rs-card">
            <div className="rs-head">
              <h3 className="rs-card__title">Operating &amp; Terminal Assumptions</h3>
              <div className="rs-actions">
                <Button onClick={applyWaccBuildup}>Recalc WACC</Button>
                <Button onClick={() => { setDraft({ ...data.seeded }); setOptions({ model: null }); }}>Reset from SEC</Button>
              </div>
            </div>
            <div className="dcf-inputs">
              <NumberField label="Rev Growth (%)" allowNegative value={String(active.revenueGrowthPct)} onChange={(v) => patch({ revenueGrowthPct: parseNum(v, active.revenueGrowthPct) })} />
              <NumberField label="EBIT Margin (%)" allowNegative value={String(active.ebitMarginPct)} onChange={(v) => patch({ ebitMarginPct: parseNum(v, active.ebitMarginPct) })} />
              <NumberField label="Tax Rate (%)" value={String(active.taxRatePct)} onChange={(v) => patch({ taxRatePct: parseNum(v, active.taxRatePct) })} />
              <NumberField label="D&A (% Rev)" value={String(active.daPctOfRev)} onChange={(v) => patch({ daPctOfRev: parseNum(v, active.daPctOfRev) })} />
              <NumberField label="Capex (% Rev)" value={String(active.capexPctOfRev)} onChange={(v) => patch({ capexPctOfRev: parseNum(v, active.capexPctOfRev) })} />
              <NumberField label="ΔNWC (% ΔRev)" allowNegative value={String(active.nwcPctOfRevDelta)} onChange={(v) => patch({ nwcPctOfRevDelta: parseNum(v, active.nwcPctOfRevDelta) })} />
              <NumberField label="WACC (%)" value={String(active.waccPct)} onChange={(v) => patch({ waccPct: parseNum(v, active.waccPct) })} />
              <NumberField label="Terminal Growth (%)" allowNegative value={String(active.terminalGrowthPct)} onChange={(v) => patch({ terminalGrowthPct: parseNum(v, active.terminalGrowthPct) })} />
              <NumberField label="Exit EV/EBITDA (x)" value={String(active.exitEvEbitdaMultiple)} onChange={(v) => patch({ exitEvEbitdaMultiple: parseNum(v, active.exitEvEbitdaMultiple) })} />
              <NumberField label="Risk-Free (%)" value={String(active.riskFreePct ?? data.riskFreePct)} onChange={(v) => patch({ riskFreePct: parseNum(v, active.riskFreePct ?? data.riskFreePct) })} />
              <NumberField label="Beta" value={String(active.beta ?? data.beta)} onChange={(v) => patch({ beta: parseNum(v, active.beta ?? data.beta) })} />
              <NumberField label="ERP (%)" value={String(active.erpPct ?? 5.0)} onChange={(v) => patch({ erpPct: parseNum(v, active.erpPct ?? 5.0) })} />
              <NumberField label="Base Revenue ($B)" value={(active.baseRevenue / 1e9).toFixed(2)} onChange={(v) => patch({ baseRevenue: Math.max(0.01, parseNum(v, active.baseRevenue / 1e9)) * 1e9 })} />
              <NumberField label="Cash ($B)" value={(active.cash / 1e9).toFixed(2)} onChange={(v) => patch({ cash: Math.max(0, parseNum(v, active.cash / 1e9)) * 1e9 })} />
              <NumberField label="Total Debt ($B)" value={(active.totalDebt / 1e9).toFixed(2)} onChange={(v) => patch({ totalDebt: Math.max(0, parseNum(v, active.totalDebt / 1e9)) * 1e9 })} />
              <NumberField label="Diluted Shares (M)" value={(active.dilutedShares / 1e6).toFixed(1)} onChange={(v) => patch({ dilutedShares: Math.max(0.1, parseNum(v, active.dilutedShares / 1e6)) * 1e6 })} />
            </div>
            <p className="rs-note">
              PV of UFCF: {fmtMoneyCompact(result.pvUfcfSum)} · Gordon TV: {fmtMoneyCompact(result.terminalValueGordon)} ({fmtPct1(result.tvPctOfEvGordon)} of EV, implied exit {result.impliedExitMultipleFromGordon ? `${result.impliedExitMultipleFromGordon.toFixed(1)}x` : "n/a"}) · Exit TV: {fmtMoneyCompact(result.terminalValueExit)} ({fmtPct1(result.tvPctOfEvExit)} of EV, implied TG {fmtPct1(result.impliedTerminalGrowthFromExit)})
            </p>
            {active.waccPct <= active.terminalGrowthPct && (
              <FormMessage kind="error">Gordon Growth requires WACC strictly greater than terminal growth rate.</FormMessage>
            )}
          </div>

          <div className="rs-grid2">
            <div className="rs-card">
              <h3 className="rs-card__title">Bear / Base / Bull Scenarios</h3>
              <DataTable
                label="DCF scenario summary"
                columns={scenarioCols}
                rows={scenarioRows}
                rowKey={(r) => r.label}
                exportCsv={`dcf-scenarios-${data.symbol}`}
              />
            </div>
            <div className="rs-card">
              <h3 className="rs-card__title">Projected Trajectory ($B)</h3>
              <XyChart
                series={chartSeries}
                height={200}
                xFormat={(x) => `Y${Math.round(x)}`}
                yFormat={(y) => `$${y.toFixed(0)}B`}
                xTicks={result.projections.map((p) => ({ x: p.year, label: `Y${p.year}` }))}
                ariaLabel={`Projected Revenue, EBIT, and UFCF for ${data.symbol}`}
              />
            </div>
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Unlevered Free Cash Flow Schedule ({active.years}-Year)</h3>
            <DataTable
              label="DCF projection schedule"
              columns={projCols}
              rows={result.projections}
              rowKey={(r) => String(r.year)}
              exportCsv={`dcf-projections-${data.symbol}`}
            />
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Team Saved Models ({savedModels.length})</h3>
            <div className="rs-controls">
              <TextField label="Model name" value={modelName} onChange={setModelName} placeholder="e.g. AI Cycle Base Case" maxLength={120} />
              <TextField label="Note" value={modelNote} onChange={setModelNote} placeholder="Optional thesis / assumptions note" maxLength={1000} />
              <Button primary disabled={saving} onClick={() => void saveNewModel()}>Save as New</Button>
              {selectedSaved && (
                <Button disabled={saving} onClick={() => void updateSavedModel()}>Update v{selectedSaved.version}</Button>
              )}
            </div>
            {saveMsg && <FormMessage kind={saveMsg.kind}>{saveMsg.text}</FormMessage>}
            {modelsRes.loading && !modelsRes.data ? (
              <LoadingRows rows={3} />
            ) : savedModels.length === 0 ? (
              <EmptyState>No saved DCF models for {data.symbol} yet.</EmptyState>
            ) : (
              <DataTable label="Saved DCF models" columns={savedCols} rows={savedModels} rowKey={(m) => m.modelId} />
            )}
          </div>
        </>
      )}
    </div>
  );
}
