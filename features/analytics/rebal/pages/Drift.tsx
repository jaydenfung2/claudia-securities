import { useMemo, useState } from "react";
import { api, errorText, useApi, usePortfolio, type Position, type Trade } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay } from "@shared/format";
import { usePrices } from "@shared/market";
import { evaluatePortfolio } from "@shared/portfolio/valuation";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  TextField,
  useOpenCommand,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { computeDrift } from "../rebalMath";
import type { DriftRow, HoldingInput, RebalModel } from "../types";

function parseWeightsText(raw: string): Record<string, number> | null {
  const out: Record<string, number> = {};
  const parts = raw
    .split(/[,\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of parts) {
    const m = /^([A-Za-z0-9._-]+)\s*[:=]\s*(-?[0-9]+(?:\.[0-9]+)?)$/.exec(part);
    if (!m) return null;
    const sym = m[1]!.toUpperCase();
    const pct = Number(m[2]!);
    if (!Number.isFinite(pct) || pct < -100 || pct > 100) return null;
    out[sym] = pct;
  }
  return out;
}

function formatWeightsText(weights: Record<string, number>): string {
  return Object.entries(weights)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([sym, w]) => `${sym}:${w}`)
    .join(", ");
}

const fmtGbp = (n: number, signed = false): string => {
  const sign = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  return `${sign}£${Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const fmtPct = (n: number, signed = false): string => {
  const sign = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  return `${sign}${Math.abs(n).toFixed(2)}%`;
};

export default function Drift({ options }: FeaturePageProps) {
  const setActiveTicker = useSetActiveTicker();
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const openCommand = useOpenCommand();

  const { portfolio, error: pError, retry: retryPortfolio } = usePortfolio();
  const posPath = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/positions` : null;
  const trPath = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades?limit=200` : null;
  const posRes = useApi<Position[]>(posPath);
  const trRes = useApi<Trade[]>(trPath);
  const modelsRes = useApi<{ models: RebalModel[] }>("/api/rebal/models");

  const openPositions = useMemo(
    () => (posRes.data ?? []).filter((p) => Math.abs(Number(p.quantity)) > 1e-9),
    [posRes.data],
  );
  const prices = usePrices(openPositions.map((p) => p.securityId));
  const models = modelsRes.data?.models ?? [];

  const activeModel = useMemo(() => {
    const wanted = options["model"];
    if (wanted) {
      const hit = models.find(
        (m) => m.modelId === wanted || m.name.toLowerCase() === wanted.toLowerCase(),
      );
      if (hit) return hit;
    }
    return models[0] ?? null;
  }, [models, options]);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingVersion, setEditingVersion] = useState<number>(1);
  const [formName, setFormName] = useState("");
  const [formWeights, setFormWeights] = useState("");
  const [formCash, setFormCash] = useState("0");
  const [formNote, setFormNote] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const [tradeHint, setTradeHint] = useState<string | null>(null);

  const { rows, totalNavGbp, targetSum } = useMemo(() => {
    const holdings: HoldingInput[] = [];
    const pricesGbp: Record<string, number> = {};

    for (const p of openPositions) {
      const qty = Number(p.quantity);
      const quote = prices.quotes[p.securityId];
      const fx = prices.fx[p.currency];
      const rate = fx ? Number(fx.rate) : p.currency === "GBX" ? 0.01 : 1;
      const pxLocal = quote ? Number(quote.price) : Number(p.avgCost);
      const pxGbp = Number.isFinite(pxLocal) && Number.isFinite(rate) && rate > 0 ? pxLocal * rate : 0;
      const sym = p.symbol.toUpperCase();
      holdings.push({ symbol: sym, currency: p.currency, quantity: qty });
      if (pxGbp > 0) pricesGbp[sym] = pxGbp;
    }

    const val = evaluatePortfolio({
      startingCapital: portfolio?.startingCapital ?? "10000",
      baseCurrency: portfolio?.baseCurrency ?? "GBP",
      trades: trRes.data ?? [],
      quotes: prices.quotes,
      fx: prices.fx,
    });
    const nav = val.totalNavGbp;

    const targets = activeModel?.weights ?? {};
    const tSum = Object.values(targets).reduce((acc, v) => acc + v, 0);
    const driftRows = computeDrift(holdings, targets, nav, pricesGbp);
    return { rows: driftRows, totalNavGbp: nav, targetSum: tSum };
  }, [openPositions, prices.quotes, prices.fx, activeModel, portfolio?.startingCapital, portfolio?.baseCurrency, trRes.data]);

  useWindowStatus({
    source: activeModel ? `Model: ${activeModel.name}` : "Live book (no model selected)",
    rows: rows.length,
    updatedAt: posRes.updatedAt,
    stale: false,
  });

  const resetForm = () => {
    setEditingId(null);
    setEditingVersion(1);
    setFormName("");
    setFormWeights("");
    setFormCash("0");
    setFormNote("");
  };

  const startEdit = (m: RebalModel) => {
    setEditingId(m.modelId);
    setEditingVersion(m.version);
    setFormName(m.name);
    setFormWeights(formatWeightsText(m.weights));
    setFormCash(String(m.cashTargetPct));
    setFormNote(m.note ?? "");
    setMsg(null);
  };

  const saveModel = async () => {
    setMsg(null);
    const name = formName.trim();
    const weights = parseWeightsText(formWeights);
    const cashTargetPct = formCash.trim() === "" ? 0 : Number(formCash);

    if (!name) {
      setMsg({ kind: "error", text: "Enter a model name." });
      return;
    }
    if (!weights) {
      setMsg({ kind: "error", text: "Format weights as SYMBOL:PCT separated by commas (e.g. AAPL:40, MSFT:35)." });
      return;
    }
    if (!Number.isFinite(cashTargetPct) || cashTargetPct < 0 || cashTargetPct > 100) {
      setMsg({ kind: "error", text: "Cash target must be between 0 and 100." });
      return;
    }

    try {
      if (editingId) {
        await api.patch(`/api/rebal/models/${encodeURIComponent(editingId)}`, {
          version: editingVersion,
          name,
          weights,
          cashTargetPct,
          note: formNote.trim() || null,
        });
        setMsg({ kind: "success", text: `Updated model "${name}".` });
      } else {
        await api.post("/api/rebal/models", {
          name,
          weights,
          cashTargetPct,
          note: formNote.trim() || null,
        });
        setMsg({ kind: "success", text: `Saved model "${name}".` });
      }
      resetForm();
      setOptions({ model: name });
      modelsRes.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const deleteModel = async (m: RebalModel) => {
    setMsg(null);
    try {
      await api.delete(`/api/rebal/models/${encodeURIComponent(m.modelId)}`);
      if (editingId === m.modelId) resetForm();
      if (activeModel?.modelId === m.modelId) setOptions({ model: null });
      setMsg({ kind: "success", text: `Deleted model "${m.name}".` });
      modelsRes.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    }
  };

  const openTrade = (row: DriftRow) => {
    const cmd = `TRADE ${row.symbol}`;
    setActiveTicker(row.symbol);
    setTradeHint(cmd);
    openCommand("TRADE", {
      ticker: row.symbol,
      options: { side: row.deltaGbp >= 0 ? "buy" : "sell" },
    });
  };

  const driftCols: Column<DriftRow>[] = [
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (r) => r.symbol,
      render: (r) => (
        <button type="button" className="rs-link" onClick={() => setActiveTicker(r.symbol)}>
          <strong>{r.symbol}</strong>
        </button>
      ),
    },
    {
      key: "qty",
      header: "Qty",
      numeric: true,
      sortValue: (r) => r.quantity,
      render: (r) => r.quantity.toLocaleString("en-GB", { maximumFractionDigits: 4 }),
    },
    {
      key: "price",
      header: "Price (GBP)",
      numeric: true,
      sortValue: (r) => r.priceGbp,
      render: (r) => (r.priceGbp > 0 ? fmtGbp(r.priceGbp) : <span className="rs-muted">n/a</span>),
    },
    {
      key: "mv",
      header: "Value (GBP)",
      numeric: true,
      sortValue: (r) => r.marketValueGbp,
      render: (r) => fmtGbp(r.marketValueGbp),
    },
    {
      key: "curPct",
      header: "Current %",
      numeric: true,
      sortValue: (r) => r.currentPct,
      render: (r) => fmtPct(r.currentPct),
    },
    {
      key: "tgtPct",
      header: "Target %",
      numeric: true,
      sortValue: (r) => r.targetPct,
      render: (r) => fmtPct(r.targetPct),
    },
    {
      key: "driftPct",
      header: "Drift %",
      numeric: true,
      sortValue: (r) => r.driftPct,
      render: (r) => (
        <span className={r.driftPct > 0.05 ? "rs-down" : r.driftPct < -0.05 ? "rs-up" : "rs-muted"}>
          {fmtPct(r.driftPct, true)}
        </span>
      ),
    },
    {
      key: "deltaGbp",
      header: "Trade GBP",
      numeric: true,
      sortValue: (r) => r.deltaGbp,
      render: (r) => (
        <span className={r.deltaGbp > 0.5 ? "rs-up" : r.deltaGbp < -0.5 ? "rs-down" : "rs-muted"}>
          {fmtGbp(r.deltaGbp, true)}
        </span>
      ),
    },
    {
      key: "deltaShares",
      header: "Shares",
      numeric: true,
      sortValue: (r) => r.suggestedShares,
      render: (r) =>
        r.priceGbp > 0 ? (
          <span>{`${r.suggestedShares > 0 ? "+" : r.suggestedShares < 0 ? "−" : ""}${Math.abs(r.suggestedShares).toFixed(2)}`}</span>
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
    {
      key: "action",
      header: "Order",
      csvValue: (r) => `TRADE ${r.symbol}`,
      render: (r) => (
        <Button onClick={() => openTrade(r)}>
          {`TRADE ${r.symbol}`}
        </Button>
      ),
    },
  ];

  const modelCols: Column<RebalModel>[] = [
    {
      key: "name",
      header: "Model",
      sortValue: (m) => m.name,
      render: (m) => (
        <button type="button" className="rs-link" onClick={() => setOptions({ model: m.name })}>
          <strong>{m.name}</strong>
        </button>
      ),
    },
    {
      key: "weights",
      header: "Weights",
      csvValue: (m) => formatWeightsText(m.weights),
      render: (m) => formatWeightsText(m.weights) || <span className="rs-muted">100% cash</span>,
    },
    {
      key: "cash",
      header: "Cash %",
      numeric: true,
      sortValue: (m) => m.cashTargetPct,
      render: (m) => fmtPct(m.cashTargetPct),
    },
    {
      key: "updated",
      header: "Created",
      sortValue: (m) => m.createdAt,
      render: (m) => `${m.createdBy} · ${formatDay(m.createdAt.slice(0, 10))}`,
    },
    {
      key: "act",
      header: "Actions",
      render: (m) => (
        <div className="rs-actions">
          <Button onClick={() => setOptions({ model: m.name })}>Select</Button>
          <Button onClick={() => startEdit(m)}>Edit</Button>
          <Button onClick={() => void deleteModel(m)}>Delete</Button>
        </div>
      ),
    },
  ];

  const maxAbsDrift = rows.reduce((m, r) => Math.max(m, Math.abs(r.driftPct)), 0);

  if (pError) {
    return <ErrorState message="Could not load portfolio." details={pError.message} onRetry={retryPortfolio} />;
  }

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">
          Rebalance Drift{activeModel ? ` — ${activeModel.name}` : ""}
        </h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("OPT")}>Optimizer</Button>
          <Button onClick={() => setSubpage("TAX")}>Tax Lots</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Portfolio NAV (GBP)</span>
          <span className="rs-cell__value">{fmtGbp(totalNavGbp)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Target Allocated</span>
          <span className="rs-cell__value">{fmtPct(targetSum)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Cash Target</span>
          <span className="rs-cell__value">{fmtPct(activeModel?.cashTargetPct ?? 0)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Max |Drift|</span>
          <span className={`rs-cell__value ${maxAbsDrift > 5 ? "rs-down" : ""}`}>{fmtPct(maxAbsDrift)}</span>
        </div>
      </div>

      {tradeHint && (
        <FormMessage kind="info">
          Command ready: <strong>{tradeHint}</strong> (copied to clipboard when allowed; run in the command bar).
        </FormMessage>
      )}

      {models.length > 0 && (
        <div className="rs-controls">
          <div className="rs-group" role="group" aria-label="Target models">
            <span className="rs-group__label">Model</span>
            {models.map((m) => (
              <Button
                key={m.modelId}
                className={activeModel?.modelId === m.modelId ? "rs-on" : ""}
                onClick={() => setOptions({ model: m.name })}
              >
                {m.name}
              </Button>
            ))}
          </div>
        </div>
      )}

      {posRes.loading && !posRes.data ? (
        <LoadingRows rows={6} />
      ) : posRes.error && !posRes.data ? (
        <ErrorState message="Could not load positions." details={posRes.error.message} onRetry={posRes.reload} />
      ) : rows.length === 0 ? (
        <EmptyState>No holdings or target model weights yet. Create a target model below.</EmptyState>
      ) : (
        <DataTable
          label="Rebalance drift"
          columns={driftCols}
          rows={rows}
          rowKey={(r) => r.symbol}
          initialSort={{ key: "driftPct", dir: "desc" }}
          exportCsv="rebal-drift"
        />
      )}

      <div className="rs-card">
        <h3 className="rs-card__title">{editingId ? "Edit target model" : "New target model"}</h3>
        <div className="ui-form">
          <TextField label="Model name" value={formName} onChange={setFormName} placeholder="e.g. Core Equity" maxLength={100} />
          <TextField
            label="Weights (SYM:PCT)"
            value={formWeights}
            onChange={setFormWeights}
            placeholder="AAPL:30, MSFT:35, NVDA:25"
            hint="Comma-separated ticker:percent pairs summing to at most 100 minus cash target."
          />
          <NumberField label="Cash target %" value={formCash} onChange={setFormCash} placeholder="10" />
          <TextField label="Note" value={formNote} onChange={setFormNote} placeholder="Optional mandate note" maxLength={500} />
          <div className="rs-actions">
            <Button primary onClick={() => void saveModel()}>
              {editingId ? "Update model" : "Save model"}
            </Button>
            {editingId && <Button onClick={resetForm}>Cancel</Button>}
          </div>
          {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
        </div>
      </div>

      {modelsRes.error && !modelsRes.data ? (
        <ErrorState message="Could not load saved models." details={modelsRes.error.message} onRetry={modelsRes.reload} />
      ) : models.length > 0 ? (
        <DataTable
          label="Saved rebalance models"
          columns={modelCols}
          rows={models}
          rowKey={(m) => m.modelId}
          exportCsv="rebal-models"
        />
      ) : null}
    </div>
  );
}
