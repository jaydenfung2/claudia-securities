import { useEffect, useMemo, useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay, todayUk } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  Select,
  TextField,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { useWindowsStore } from "@shell/windows/windowsStore";
import {
  fmtPx,
  fmtSignedPct,
  returnSinceSnapshotPct,
  upsideToTargetPct,
} from "../thesisMath";
import {
  CONVICTIONS,
  STANCES,
  type Conviction,
  type Stance,
  type ThesisMemo,
  type ThesisSnapshot,
} from "../types";
import { useLivePrices } from "../useLivePrice";
import "../thesis.css";

function stanceTagClass(stance: Stance): string {
  if (stance === "long") return "rs-tag rs-tag--up";
  if (stance === "short") return "rs-tag rs-tag--down";
  if (stance === "watch") return "rs-tag rs-tag--accent";
  return "rs-tag";
}

function pctClass(val: number | null): string {
  if (val === null || !Number.isFinite(val) || val === 0) return "";
  return val > 0 ? "rs-up" : "rs-down";
}

function openTerminalCommand(command: "SEC" | "POLY", symbol: string): void {
  useWindowsStore.getState().openWindow({
    content: { kind: "open", command, subpage: "", options: {} },
    ticker: symbol,
    takesTicker: true,
  });
}

interface DraftState {
  stance: Stance;
  conviction: Conviction;
  targetPrice: string;
  bullCase: string;
  baseCase: string;
  bearCase: string;
  variantPerception: string;
  keyRisks: string;
  killCriteria: string;
}

function emptyDraft(): DraftState {
  return {
    stance: "long",
    conviction: 3,
    targetPrice: "",
    bullCase: "",
    baseCase: "",
    bearCase: "",
    variantPerception: "",
    keyRisks: "",
    killCriteria: "",
  };
}

function draftFromMemo(m: ThesisMemo): DraftState {
  return {
    stance: m.stance,
    conviction: m.conviction,
    targetPrice: m.targetPrice !== null ? String(m.targetPrice) : "",
    bullCase: m.bullCase,
    baseCase: m.baseCase,
    bearCase: m.bearCase,
    variantPerception: m.variantPerception,
    keyRisks: m.keyRisks,
    killCriteria: m.killCriteria,
  };
}

export default function Memo({ ticker }: FeaturePageProps) {
  const symbol = ticker ? ticker.trim().toUpperCase() : null;
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const path = symbol
    ? `/api/thesis/memos?symbol=${encodeURIComponent(symbol)}`
    : "/api/thesis/memos";
  const res = useApi<{ memos: ThesisMemo[] }>(path);
  const memos = useMemo(() => res.data?.memos ?? [], [res.data?.memos]);

  const trackedSymbols = useMemo(
    () => (symbol ? [symbol] : memos.map((m) => m.symbol)),
    [symbol, memos],
  );
  const quotes = useLivePrices(trackedSymbols);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [draft, setDraft] = useState<DraftState>(emptyDraft);
  const [quickTicker, setQuickTicker] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const activeMemo = useMemo(() => {
    if (!symbol || creatingNew) return null;
    if (selectedId) return memos.find((m) => m.memoId === selectedId) ?? memos[0] ?? null;
    return memos[0] ?? null;
  }, [symbol, creatingNew, selectedId, memos]);

  useEffect(() => {
    setSelectedId(null);
    setCreatingNew(false);
    setMsg(null);
  }, [symbol]);

  useEffect(() => {
    if (activeMemo) setDraft(draftFromMemo(activeMemo));
    else setDraft(emptyDraft());
  }, [activeMemo]);

  useWindowStatus({
    source: "D1 thesis memos + live quotes",
    rows: memos.length,
    updatedAt: activeMemo?.createdAt ?? null,
    stale: false,
  });

  const liveInfo = symbol ? quotes[symbol] : undefined;
  const livePrice = liveInfo?.price ?? null;
  const liveCurrency = liveInfo?.currency ?? activeMemo?.snapshot?.currency ?? "USD";

  const snapshotPrice = activeMemo?.snapshot?.price ?? null;
  const parsedTarget = draft.targetPrice.trim() ? Number(draft.targetPrice) : null;
  const targetVal = parsedTarget !== null && Number.isFinite(parsedTarget) && parsedTarget > 0 ? parsedTarget : null;
  const returnPct = returnSinceSnapshotPct(snapshotPrice, livePrice, draft.stance);
  const upsidePct = upsideToTargetPct(livePrice, targetVal);

  const captureSnapshot = (): ThesisSnapshot => ({
    price: livePrice,
    currency: liveCurrency,
    capturedAt: new Date().toISOString(),
  });

  const saveMemo = async (refreshSnapshot = false) => {
    if (!symbol) return;
    if (draft.targetPrice.trim() && targetVal === null) {
      setMsg({ kind: "error", text: "Target price must be a positive number." });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      if (activeMemo) {
        const body: Record<string, unknown> = {
          version: activeMemo.version,
          stance: draft.stance,
          conviction: draft.conviction,
          targetPrice: targetVal,
          bullCase: draft.bullCase,
          baseCase: draft.baseCase,
          bearCase: draft.bearCase,
          variantPerception: draft.variantPerception,
          keyRisks: draft.keyRisks,
          killCriteria: draft.killCriteria,
        };
        if (refreshSnapshot) body["snapshot"] = captureSnapshot();
        const saved = await api.patch<{ memo: ThesisMemo }>(
          `/api/thesis/memos/${encodeURIComponent(activeMemo.memoId)}`,
          body,
        );
        setSelectedId(saved.memo.memoId);
        setMsg({
          kind: "success",
          text: refreshSnapshot ? "Updated memo and refreshed live snapshot." : `Saved ${symbol} memo (v${saved.memo.version}).`,
        });
      } else {
        const saved = await api.post<{ memo: ThesisMemo }>("/api/thesis/memos", {
          symbol,
          stance: draft.stance,
          conviction: draft.conviction,
          targetPrice: targetVal,
          bullCase: draft.bullCase,
          baseCase: draft.baseCase,
          bearCase: draft.bearCase,
          variantPerception: draft.variantPerception,
          keyRisks: draft.keyRisks,
          killCriteria: draft.killCriteria,
          snapshot: captureSnapshot(),
        });
        setCreatingNew(false);
        setSelectedId(saved.memo.memoId);
        setMsg({ kind: "success", text: `Created ${symbol} thesis memo with live price snapshot.` });
      }
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const deleteMemo = async () => {
    if (!activeMemo) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.delete(`/api/thesis/memos/${encodeURIComponent(activeMemo.memoId)}`);
      setSelectedId(null);
      setCreatingNew(false);
      setMsg({ kind: "success", text: `Deleted memo for ${activeMemo.symbol}.` });
      res.reload();
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  // No ticker selected: show summary list of all memos.
  if (!symbol) {
    const cols: Column<ThesisMemo>[] = [
      {
        key: "sym",
        header: "Ticker",
        sortValue: (m) => m.symbol,
        render: (m) => (
          <button type="button" className="rs-link" onClick={() => setActiveTicker(m.symbol)}>
            <strong>{m.symbol}</strong>
          </button>
        ),
      },
      {
        key: "stance",
        header: "Stance",
        sortValue: (m) => m.stance,
        render: (m) => <span className={stanceTagClass(m.stance)}>{m.stance.toUpperCase()}</span>,
      },
      {
        key: "conv",
        header: "Conv",
        numeric: true,
        sortValue: (m) => m.conviction,
        render: (m) => <span className="th-conviction">{m.conviction}/5</span>,
      },
      {
        key: "snap",
        header: "Entry Px",
        numeric: true,
        sortValue: (m) => m.snapshot?.price ?? null,
        render: (m) => fmtPx(m.snapshot?.price ?? null, m.snapshot?.currency),
      },
      {
        key: "live",
        header: "Live Px",
        numeric: true,
        sortValue: (m) => quotes[m.symbol]?.price ?? null,
        render: (m) => fmtPx(quotes[m.symbol]?.price ?? null, quotes[m.symbol]?.currency ?? m.snapshot?.currency),
      },
      {
        key: "ret",
        header: "Since Entry",
        numeric: true,
        sortValue: (m) => returnSinceSnapshotPct(m.snapshot?.price ?? null, quotes[m.symbol]?.price ?? null, m.stance),
        render: (m) => {
          const v = returnSinceSnapshotPct(m.snapshot?.price ?? null, quotes[m.symbol]?.price ?? null, m.stance);
          return <span className={pctClass(v)}>{fmtSignedPct(v)}</span>;
        },
      },
      {
        key: "tgt",
        header: "Target",
        numeric: true,
        sortValue: (m) => m.targetPrice,
        render: (m) => fmtPx(m.targetPrice, quotes[m.symbol]?.currency ?? m.snapshot?.currency),
      },
      {
        key: "up",
        header: "Upside",
        numeric: true,
        sortValue: (m) => upsideToTargetPct(quotes[m.symbol]?.price ?? null, m.targetPrice),
        render: (m) => {
          const v = upsideToTargetPct(quotes[m.symbol]?.price ?? null, m.targetPrice);
          return <span className={pctClass(v)}>{fmtSignedPct(v)}</span>;
        },
      },
      {
        key: "by",
        header: "Author",
        sortValue: (m) => m.createdBy,
        render: (m) => `${m.createdBy} · ${formatDay(m.createdAt.slice(0, 10))}`,
      },
    ];

    return (
      <div className="page">
        <div className="rs-head">
          <h2 className="rs-head__title">Investment Memos</h2>
          <div className="rs-actions">
            <Button onClick={() => setSubpage("CAT")}>Catalysts</Button>
            <Button onClick={() => setSubpage("IC")}>IC Log</Button>
          </div>
        </div>

        <form
          className="rs-controls"
          onSubmit={(e) => {
            e.preventDefault();
            const next = quickTicker.trim().toUpperCase();
            if (next) setActiveTicker(next);
          }}
        >
          <TextField label="Open ticker" value={quickTicker} onChange={setQuickTicker} placeholder="NVDA, AAPL, MSFT" maxLength={20} />
          <Button type="submit" primary>Open Memo</Button>
        </form>

        {res.loading && !res.data ? (
          <LoadingRows rows={6} />
        ) : res.error && !res.data ? (
          <ErrorState message="Could not load thesis memos." details={res.error.message} onRetry={res.reload} />
        ) : memos.length === 0 ? (
          <EmptyState>No investment memos yet. Enter a ticker above or run THESIS NVDA to start one.</EmptyState>
        ) : (
          <DataTable
            label="Thesis memo summary"
            columns={cols}
            rows={memos}
            rowKey={(m) => m.memoId}
            onRowClick={(m) => setActiveTicker(m.symbol)}
          />
        )}
      </div>
    );
  }

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">
            Thesis — {symbol}
            {liveInfo?.name ? <span className="rs-head__sub"> ({liveInfo.name})</span> : null}
          </h2>
        </div>
        <div className="rs-actions">
          <Button onClick={() => openTerminalCommand("SEC", symbol)}>SEC</Button>
          <Button onClick={() => openTerminalCommand("POLY", symbol)}>POLY</Button>
          <Button onClick={() => setSubpage("CAT")}>Catalysts</Button>
          <Button onClick={() => setSubpage("IC")}>IC Log</Button>
          {memos.length > 0 && (
            <Button
              onClick={() => {
                setCreatingNew(true);
                setSelectedId(null);
                setMsg(null);
              }}
            >
              + New Version
            </Button>
          )}
        </div>
      </div>

      {memos.length > 1 && (
        <div className="rs-controls">
          <div className="rs-group" role="group" aria-label="Saved memos for ticker">
            <span className="rs-group__label">History</span>
            {memos.map((m) => (
              <Button
                key={m.memoId}
                className={!creatingNew && activeMemo?.memoId === m.memoId ? "rs-on" : ""}
                onClick={() => {
                  setCreatingNew(false);
                  setSelectedId(m.memoId);
                }}
              >
                {formatDay(m.createdAt.slice(0, 10))} ({m.stance.toUpperCase()})
              </Button>
            ))}
          </div>
        </div>
      )}

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Live Price</span>
          <span className="rs-cell__value">{fmtPx(livePrice, liveCurrency)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">
            Snapshot{activeMemo?.snapshot?.capturedAt ? ` (${formatDay(activeMemo.snapshot.capturedAt.slice(0, 10))})` : ""}
          </span>
          <span className="rs-cell__value">
            {activeMemo ? fmtPx(snapshotPrice, activeMemo.snapshot?.currency) : "Auto on save"}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Return vs Snapshot</span>
          <span className={`rs-cell__value ${pctClass(returnPct)}`}>{fmtSignedPct(returnPct)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Target Price</span>
          <span className="rs-cell__value">{fmtPx(targetVal, liveCurrency)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Upside to Target</span>
          <span className={`rs-cell__value ${pctClass(upsidePct)}`}>{fmtSignedPct(upsidePct)}</span>
        </div>
        {activeMemo && (
          <div className="rs-cell">
            <span className="rs-cell__label">Record</span>
            <span className="rs-cell__value">
              {activeMemo.createdBy} · v{activeMemo.version}
            </span>
          </div>
        )}
      </div>

      {res.loading && !res.data ? (
        <LoadingRows rows={6} />
      ) : res.error && !res.data ? (
        <ErrorState message="Could not load memos for this ticker." details={res.error.message} onRetry={res.reload} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void saveMemo(false);
          }}
        >
          <div className="rs-controls">
            <Select
              label="Stance"
              value={draft.stance}
              onChange={(v) => setDraft((d) => ({ ...d, stance: v as Stance }))}
              options={STANCES.map((s) => ({ value: s, label: s.toUpperCase() }))}
            />
            <Select
              label="Conviction"
              value={String(draft.conviction)}
              onChange={(v) => setDraft((d) => ({ ...d, conviction: Number(v) as Conviction }))}
              options={CONVICTIONS.map((c) => ({ value: String(c), label: `${c} / 5` }))}
            />
            <NumberField
              label="Target price"
              value={draft.targetPrice}
              onChange={(v) => setDraft((d) => ({ ...d, targetPrice: v }))}
              placeholder="e.g. 175.00"
            />
          </div>

          <div className="th-editor-grid">
            <label className="th-field">
              <span className="th-field__label">Bull case</span>
              <textarea
                className="th-textarea"
                value={draft.bullCase}
                onChange={(e) => setDraft((d) => ({ ...d, bullCase: e.target.value }))}
                placeholder="What drives upside beyond consensus?"
              />
            </label>
            <label className="th-field">
              <span className="th-field__label">Base case</span>
              <textarea
                className="th-textarea"
                value={draft.baseCase}
                onChange={(e) => setDraft((d) => ({ ...d, baseCase: e.target.value }))}
                placeholder="Core underwriting assumptions and trajectory."
              />
            </label>
            <label className="th-field">
              <span className="th-field__label">Bear case</span>
              <textarea
                className="th-textarea"
                value={draft.bearCase}
                onChange={(e) => setDraft((d) => ({ ...d, bearCase: e.target.value }))}
                placeholder="Downside scenario and valuation floor."
              />
            </label>
            <label className="th-field">
              <span className="th-field__label">Variant perception</span>
              <textarea
                className="th-textarea"
                value={draft.variantPerception}
                onChange={(e) => setDraft((d) => ({ ...d, variantPerception: e.target.value }))}
                placeholder="Where do we disagree with the market?"
              />
            </label>
            <label className="th-field">
              <span className="th-field__label">Key risks</span>
              <textarea
                className="th-textarea"
                value={draft.keyRisks}
                onChange={(e) => setDraft((d) => ({ ...d, keyRisks: e.target.value }))}
                placeholder="Primary operational, macro, or competitive risks."
              />
            </label>
            <label className="th-field">
              <span className="th-field__label">Kill criteria</span>
              <textarea
                className="th-textarea"
                value={draft.killCriteria}
                onChange={(e) => setDraft((d) => ({ ...d, killCriteria: e.target.value }))}
                placeholder="Measurable evidence that invalidates the thesis."
              />
            </label>
          </div>

          <div className="rs-actions">
            <Button type="submit" primary disabled={busy}>
              {activeMemo ? "Save Memo" : "Create Memo & Snapshot"}
            </Button>
            {activeMemo && (
              <>
                <Button disabled={busy || livePrice === null} onClick={() => void saveMemo(true)}>
                  Re-snapshot Live Price
                </Button>
                <Button disabled={busy} onClick={() => void deleteMemo()}>
                  Delete
                </Button>
              </>
            )}
            <span className="rs-note">Today: {formatDay(todayUk())}</span>
          </div>

          {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}
        </form>
      )}
    </div>
  );
}
