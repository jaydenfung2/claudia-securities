import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  api,
  errorText,
  isConflict,
  type FxRate,
  type Portfolio,
  type Position,
  type Quote,
  type QuotesResponse,
  type Trade,
  type TradeResult,
} from "@shared/api";
import { useCurrentUser, useHasRole } from "@shared/auth";
import { formatDay, formatTimestamp } from "@shared/format";
import { evaluatePortfolio, resolveFxToGbp } from "@shared/portfolio/valuation";
import { Amount, Button, EmptyState, ErrorState, FormMessage, LoadingRows, useWindowStatus } from "@shared/ui";
import { confirmationText } from "../TradeForm";
import { computePreTradeImpact, crossingWarning, type RiskLimitLite } from "../tradeMath";
import "../signoff.css";

interface QueueItem {
  key: string;
  portfolio: Portfolio;
  trade: Trade;
}

interface PortfolioContext {
  positions: Position[];
  trades: Trade[];
}

interface RowError {
  message: string;
  conflict: boolean;
}

type SortKey = "createdAt" | "portfolio" | "symbol" | "side" | "gbpNotional" | "proposedBy";
type SortDir = "asc" | "desc";

const COLLATOR = new Intl.Collator("en-GB", { numeric: true, sensitivity: "base" });

function itemKey(portfolioId: string, tradeId: string): string {
  return `${portfolioId}:${tradeId}`;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return false;
}

function isOwnProposal(trade: Trade, user: { userId: string; username: string } | null): boolean {
  if (!user) return false;
  const uname = user.username.trim().toLowerCase();
  if (trade.proposedBy && uname && trade.proposedBy.trim().toLowerCase() === uname) return true;
  if (trade.createdBy && uname && trade.createdBy.trim().toLowerCase() === uname) return true;
  if (trade.createdBy && user.userId && trade.createdBy === user.userId) return true;
  return false;
}

function fmtSigned(n: number, dp = 2, suffix = ""): string {
  const abs = Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  if (Math.abs(n) < Math.pow(10, -(dp + 1))) return `0.${"0".repeat(dp)}${suffix}`;
  return `${n > 0 ? "+" : "−"}${abs}${suffix}`;
}

function fmtMoneyGbp(n: number): string {
  const abs = Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? "−" : ""}£${abs}`;
}

function fmtSignedGbp(n: number): string {
  const abs = Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (Math.abs(n) < 0.005) return "£0.00";
  return `${n > 0 ? "+" : "−"}£${abs}`;
}

export default function SignOff({ ticker }: FeaturePageProps) {
  const user = useCurrentUser();
  const canApprove = useHasRole("pm");
  const canTrade = useHasRole("trade");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [items, setItems] = useState<QueueItem[]>([]);
  const [contexts, setContexts] = useState<Record<string, PortfolioContext>>({});
  const [quotesBySec, setQuotesBySec] = useState<Record<string, Quote>>({});
  const [fxByBase, setFxByBase] = useState<Record<string, Record<string, FxRate>>>({});
  const [riskLimits, setRiskLimits] = useState<RiskLimitLite[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: "createdAt", dir: "asc" });
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());
  const [rowErrors, setRowErrors] = useState<Record<string, RowError>>({});

  const [busy, setBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState<string | null>(null);
  const [rejectingKey, setRejectingKey] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  const rejectInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useWindowStatus({ source: "signoff", rows: items.length, updatedAt });

  const loadPortfolioContext = useCallback(async (portfolioId: string): Promise<PortfolioContext | null> => {
    const enc = encodeURIComponent(portfolioId);
    const [posRes, trRes] = await Promise.allSettled([
      api.get<Position[]>(`/api/portfolio/${enc}/positions?all=1`),
      api.get<Trade[]>(`/api/portfolio/${enc}/trades?limit=200`),
    ]);
    const positions = posRes.status === "fulfilled" && Array.isArray(posRes.value) ? posRes.value : [];
    const trades = trRes.status === "fulfilled" && Array.isArray(trRes.value) ? trRes.value : [];
    if (posRes.status === "rejected" && trRes.status === "rejected") return null;
    return { positions, trades };
  }, []);

  const refreshQueue = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const portfolios = await api.get<Portfolio[]>("/api/portfolio");
      if (!Array.isArray(portfolios)) {
        setItems([]);
        setLoading(false);
        return;
      }

      const [pendingSettled, limitsSettled] = await Promise.all([
        Promise.allSettled(
          portfolios.map(async (p) => {
            const rows = await api.get<Trade[]>(
              `/api/portfolio/${encodeURIComponent(p.portfolioId)}/trades?status=proposed&limit=200`,
            );
            return { portfolio: p, rows: Array.isArray(rows) ? rows : [] };
          }),
        ),
        api.get<{ limits?: RiskLimitLite[] }>("/api/risk/limits").catch(() => null),
      ]);

      if (limitsSettled && Array.isArray(limitsSettled.limits)) {
        setRiskLimits(limitsSettled.limits);
      }

      const nextItems: QueueItem[] = [];
      const portfolioIdsWithPending = new Set<string>();
      for (const res of pendingSettled) {
        if (res.status === "fulfilled") {
          for (const trade of res.value.rows) {
            if (trade.status !== "proposed") continue;
            nextItems.push({ key: itemKey(res.value.portfolio.portfolioId, trade.tradeId), portfolio: res.value.portfolio, trade });
            portfolioIdsWithPending.add(res.value.portfolio.portfolioId);
          }
        }
      }

      // If every single portfolio trades call failed, show load error.
      if (portfolios.length > 0 && pendingSettled.every((r) => r.status === "rejected")) {
        const first = pendingSettled[0];
        const msg = first && first.status === "rejected" ? errorText(first.reason) : "Could not load proposals.";
        setLoadError(msg);
        setLoading(false);
        return;
      }

      setItems(nextItems);
      setRowErrors({});
      setCheckedKeys((prev) => {
        const alive = new Set(nextItems.map((it) => it.key));
        const next = new Set<string>();
        for (const k of prev) if (alive.has(k)) next.add(k);
        return next;
      });
      setSelectedKey((prev) => {
        if (prev && nextItems.some((it) => it.key === prev)) return prev;
        if (ticker) {
          const upper = ticker.toUpperCase();
          const hit = nextItems.find((it) => it.trade.symbol.toUpperCase() === upper);
          if (hit) return hit.key;
        }
        return nextItems[0]?.key ?? null;
      });
      setUpdatedAt(new Date().toISOString());

      // Load positions/trades context for portfolios that have pending proposals.
      const ctxEntries = await Promise.all(
        [...portfolioIdsWithPending].map(async (pid) => {
          const ctx = await loadPortfolioContext(pid);
          return ctx ? ([pid, ctx] as const) : null;
        }),
      );
      setContexts((prev) => {
        const next = { ...prev };
        for (const entry of ctxEntries) {
          if (entry) next[entry[0]] = entry[1];
        }
        return next;
      });

      // Fetch live quotes + FX grouped by base currency.
      const idsByBase = new Map<string, Set<string>>();
      for (const it of nextItems) {
        const base = it.portfolio.baseCurrency.toUpperCase();
        const s = idsByBase.get(base) ?? new Set<string>();
        s.add(it.trade.securityId);
        idsByBase.set(base, s);
      }

      const quoteCalls = await Promise.allSettled(
        [...idsByBase.entries()].map(async ([base, ids]) => {
          const chunks = [...ids].slice(0, 100);
          if (chunks.length === 0) return null;
          const res = await api.get<QuotesResponse>(
            `/api/market/quotes?ids=${encodeURIComponent(chunks.join(","))}&base=${encodeURIComponent(base)}`,
          );
          return { base, res };
        }),
      );

      const nextQuotes: Record<string, Quote> = {};
      const nextFx: Record<string, Record<string, FxRate>> = {};
      for (const res of quoteCalls) {
        if (res.status === "fulfilled" && res.value?.res) {
          Object.assign(nextQuotes, res.value.res.quotes ?? {});
          nextFx[res.value.base] = res.value.res.fx ?? {};
        }
      }
      setQuotesBySec(nextQuotes);
      setFxByBase(nextFx);
    } catch (err) {
      setLoadError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [loadPortfolioContext, ticker]);

  useEffect(() => {
    void refreshQueue();
  }, [refreshQueue]);

  // Focus reason input when reject mode opens.
  useEffect(() => {
    if (rejectingKey) {
      rejectInputRef.current?.focus();
    }
  }, [rejectingKey]);

  const computeNotionalGbp = useCallback(
    (it: QueueItem): number | null => {
      const base = it.portfolio.baseCurrency.toUpperCase();
      const fx = resolveFxToGbp(it.trade.currency, base, it.trade.fxRate, fxByBase[base]);
      const qty = Number(it.trade.quantity);
      const px = Number(it.trade.price);
      if (!Number.isFinite(qty) || !Number.isFinite(px) || !Number.isFinite(fx)) return null;
      return qty * px * fx;
    },
    [fxByBase],
  );

  const sortedItems = useMemo(() => {
    const dir = sort.dir === "asc" ? 1 : -1;
    return items
      .map((it, idx) => ({ it, idx }))
      .sort((a, b) => {
        let cmp = 0;
        switch (sort.key) {
          case "createdAt":
            cmp = a.it.trade.createdAt.localeCompare(b.it.trade.createdAt);
            break;
          case "portfolio":
            cmp = COLLATOR.compare(a.it.portfolio.name, b.it.portfolio.name);
            break;
          case "symbol":
            cmp = COLLATOR.compare(a.it.trade.symbol, b.it.trade.symbol);
            break;
          case "side":
            cmp = COLLATOR.compare(a.it.trade.side, b.it.trade.side);
            break;
          case "proposedBy":
            cmp = COLLATOR.compare(a.it.trade.proposedBy ?? a.it.trade.createdBy, b.it.trade.proposedBy ?? b.it.trade.createdBy);
            break;
          case "gbpNotional": {
            const av = computeNotionalGbp(a.it) ?? -Infinity;
            const bv = computeNotionalGbp(b.it) ?? -Infinity;
            cmp = av === bv ? 0 : av < bv ? -1 : 1;
            break;
          }
        }
        return cmp * dir || a.idx - b.idx;
      })
      .map((x) => x.it);
  }, [items, sort, computeNotionalGbp]);

  const toggleSort = (key: SortKey) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const sortArrow = (key: SortKey) => (sort.key === key ? (sort.dir === "asc" ? " ▲" : " ▼") : "");

  const selectedItem = useMemo(
    () => sortedItems.find((it) => it.key === selectedKey) ?? sortedItems[0] ?? null,
    [sortedItems, selectedKey],
  );

  // Advance selection helper after removing resolved items.
  const removeResolvedKeys = useCallback((resolved: Set<string>, ordered: QueueItem[]) => {
    setItems((prev) => prev.filter((it) => !resolved.has(it.key)));
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      for (const k of resolved) next.delete(k);
      return next;
    });
    setRowErrors((prev) => {
      const next = { ...prev };
      for (const k of resolved) delete next[k];
      return next;
    });
    setSelectedKey((prev) => {
      if (!prev || !resolved.has(prev)) return prev;
      const idx = ordered.findIndex((it) => it.key === prev);
      const after = ordered.slice(idx + 1).find((it) => !resolved.has(it.key));
      const before = [...ordered.slice(0, Math.max(0, idx))].reverse().find((it) => !resolved.has(it.key));
      return after?.key ?? before?.key ?? null;
    });
  }, []);

  const refreshContextAfterTrade = useCallback(
    async (portfolioId: string) => {
      const ctx = await loadPortfolioContext(portfolioId);
      if (ctx) setContexts((prev) => ({ ...prev, [portfolioId]: ctx }));
    },
    [loadPortfolioContext],
  );

  const approveOne = useCallback(
    async (it: QueueItem) => {
      if (!canApprove || busy) return;
      setBusy(true);
      setMessage(null);
      setRejectingKey(null);
      try {
        const res = await api.post<TradeResult>(
          `/api/portfolio/${encodeURIComponent(it.portfolio.portfolioId)}/trades/${encodeURIComponent(it.trade.tradeId)}/approve`,
          { version: it.trade.version },
        );
        removeResolvedKeys(new Set([it.key]), sortedItems);
        setMessage({ kind: "success", text: confirmationText("Approved", res.trade, res.position) });
        void refreshContextAfterTrade(it.portfolio.portfolioId);
      } catch (err) {
        const text = errorText(err, { versioned: true });
        setRowErrors((prev) => ({ ...prev, [it.key]: { message: text, conflict: isConflict(err) } }));
        setMessage({ kind: "error", text: `${it.trade.symbol}: ${text}` });
      } finally {
        setBusy(false);
      }
    },
    [canApprove, busy, removeResolvedKeys, sortedItems, refreshContextAfterTrade],
  );

  const rejectOne = useCallback(
    async (it: QueueItem, reason: string) => {
      if (!canApprove || busy) return;
      setBusy(true);
      setMessage(null);
      try {
        const body: { version: number; reason?: string } = { version: it.trade.version };
        const trimmed = reason.trim();
        if (trimmed) body.reason = trimmed.slice(0, 500);
        const res = await api.post<TradeResult>(
          `/api/portfolio/${encodeURIComponent(it.portfolio.portfolioId)}/trades/${encodeURIComponent(it.trade.tradeId)}/reject`,
          body,
        );
        setRejectingKey(null);
        setRejectReason("");
        removeResolvedKeys(new Set([it.key]), sortedItems);
        setMessage({
          kind: "success",
          text: `Rejected ${res.trade.side} ${res.trade.quantity} ${res.trade.symbol}${trimmed ? ` — ${trimmed}` : ""}.`,
        });
      } catch (err) {
        const text = errorText(err, { versioned: true });
        setRowErrors((prev) => ({ ...prev, [it.key]: { message: text, conflict: isConflict(err) } }));
        setMessage({ kind: "error", text: `${it.trade.symbol}: ${text}` });
      } finally {
        setBusy(false);
      }
    },
    [canApprove, busy, removeResolvedKeys, sortedItems],
  );

  const withdrawOne = useCallback(
    async (it: QueueItem) => {
      if (!canTrade || busy || !isOwnProposal(it.trade, user)) return;
      setBusy(true);
      setMessage(null);
      try {
        const res = await api.post<TradeResult>(
          `/api/portfolio/${encodeURIComponent(it.portfolio.portfolioId)}/trades/${encodeURIComponent(it.trade.tradeId)}/cancel`,
          { version: it.trade.version },
        );
        removeResolvedKeys(new Set([it.key]), sortedItems);
        setMessage({
          kind: "success",
          text: `Withdrew proposal ${res.trade.side} ${res.trade.quantity} ${res.trade.symbol}.`,
        });
      } catch (err) {
        const text = errorText(err, { versioned: true });
        setRowErrors((prev) => ({ ...prev, [it.key]: { message: text, conflict: isConflict(err) } }));
        setMessage({ kind: "error", text: `${it.trade.symbol}: ${text}` });
      } finally {
        setBusy(false);
      }
    },
    [canTrade, busy, user, removeResolvedKeys, sortedItems],
  );

  const approveBatch = useCallback(async () => {
    if (!canApprove || busy) return;
    const targets = sortedItems.filter((it) => checkedKeys.has(it.key));
    if (targets.length === 0) return;

    setBusy(true);
    setRejectingKey(null);
    setMessage(null);

    const succeeded = new Set<string>();
    const touchedPortfolios = new Set<string>();
    const failures: Record<string, RowError> = {};
    let conflictCount = 0;

    // Sequential guarded POSTs so server snapshot guards don't race and per-row errors stay intact.
    for (let i = 0; i < targets.length; i++) {
      const it = targets[i]!;
      setBatchProgress(`Approving ${i + 1} of ${targets.length}: ${it.trade.symbol}…`);
      try {
        await api.post<TradeResult>(
          `/api/portfolio/${encodeURIComponent(it.portfolio.portfolioId)}/trades/${encodeURIComponent(it.trade.tradeId)}/approve`,
          { version: it.trade.version },
        );
        succeeded.add(it.key);
        touchedPortfolios.add(it.portfolio.portfolioId);
      } catch (err) {
        const text = errorText(err, { versioned: true });
        const conf = isConflict(err);
        if (conf) conflictCount++;
        failures[it.key] = { message: text, conflict: conf };
      }
    }

    setBatchProgress(null);
    if (succeeded.size > 0) {
      removeResolvedKeys(succeeded, sortedItems);
      for (const pid of touchedPortfolios) {
        void refreshContextAfterTrade(pid);
      }
    }
    const failCount = Object.keys(failures).length;
    if (failCount > 0) {
      setRowErrors((prev) => ({ ...prev, ...failures }));
      // Keep failed rows checked? Uncheck succeeded (done above) and focus first failed row.
      const firstFailed = targets.find((it) => failures[it.key]);
      if (firstFailed) setSelectedKey(firstFailed.key);
      setMessage({
        kind: "error",
        text: `Approved ${succeeded.size}, failed ${failCount}${conflictCount > 0 ? ` (${conflictCount} version conflict)` : ""}. Failed rows remain in queue.`,
      });
    } else {
      setMessage({
        kind: "success",
        text: `Approved ${succeeded.size} proposal${succeeded.size === 1 ? "" : "s"}.`,
      });
    }
    setBusy(false);
  }, [canApprove, busy, sortedItems, checkedKeys, removeResolvedKeys, refreshContextAfterTrade]);

  // Keyboard shortcuts: j/k row nav, a approve, r reject (focuses reason input).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      if (sortedItems.length === 0) return;

      const key = e.key.toLowerCase();
      if (key === "j" || key === "k") {
        e.preventDefault();
        const idx = selectedItem ? sortedItems.findIndex((it) => it.key === selectedItem.key) : -1;
        const nextIdx =
          key === "j"
            ? Math.min(sortedItems.length - 1, idx + 1)
            : Math.max(0, idx <= 0 ? 0 : idx - 1);
        const next = sortedItems[nextIdx];
        if (next) {
          setSelectedKey(next.key);
          setRejectingKey(null);
          setRejectReason("");
        }
        return;
      }

      if (key === "a" && canApprove && selectedItem && !busy) {
        e.preventDefault();
        void approveOne(selectedItem);
        return;
      }

      if (key === "r" && canApprove && selectedItem && !busy) {
        e.preventDefault();
        setRejectingKey(selectedItem.key);
        setRejectReason("");
        setMessage(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sortedItems, selectedItem, canApprove, busy, approveOne]);

  const toggleChecked = (key: string) => {
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const allChecked = sortedItems.length > 0 && sortedItems.every((it) => checkedKeys.has(it.key));
  const toggleAllChecked = () => {
    if (allChecked) setCheckedKeys(new Set());
    else setCheckedKeys(new Set(sortedItems.map((it) => it.key)));
  };

  // Detailed inspector analytics for selected item.
  const inspector = useMemo(() => {
    if (!selectedItem) return null;
    const { portfolio, trade } = selectedItem;
    const base = portfolio.baseCurrency.toUpperCase();
    const secCcy = trade.currency.toUpperCase();
    const isForeign = secCcy !== base && secCcy !== "GBX" && trade.exchange.toUpperCase() !== "CASH";
    const fxMap = fxByBase[base] ?? {};
    const liveQuote = quotesBySec[trade.securityId] ?? null;
    const effFx = resolveFxToGbp(secCcy, base, trade.fxRate, fxMap);
    const inverseFx = effFx > 0 ? 1 / effFx : null;

    const ctx = contexts[portfolio.portfolioId];
    const portfolioTrades = ctx?.trades ?? [];
    const portfolioPositions = ctx?.positions ?? [];

    const portfolioSnap = evaluatePortfolio({
      startingCapital: portfolio.startingCapital ?? "10000",
      baseCurrency: base,
      trades: portfolioTrades,
      quotes: quotesBySec,
      fx: fxMap,
    });

    const curPosRaw =
      portfolioPositions.find((p) => p.securityId === trade.securityId)?.quantity ??
      String(portfolioSnap.allOpenPositions.find((p) => p.securityId === trade.securityId)?.quantity ?? 0);
    const curQty = Number(curPosRaw) || 0;
    const qtyNum = Number(trade.quantity) || 0;
    const pxNum = Number(trade.price) || 0;
    const feesNum = Number(trade.fees) || 0;
    const localNotional = qtyNum * pxNum;
    const gbpNotional = localNotional * effFx;
    const feesGbp = feesNum * effFx;

    const preImpact = computePreTradeImpact(
      curQty,
      trade.side,
      qtyNum,
      pxNum * effFx,
      Math.max(portfolioSnap.grossExposureGbp, portfolioSnap.totalNavGbp),
      riskLimits,
    );

    const crossMsg = crossingWarning(String(curQty), trade.side, trade.quantity);

    const useFxCash = isForeign && (trade.settlementCurrency?.toUpperCase() ?? base) === secCcy;
    const preFreeCash = portfolioSnap.freeCashGbp;
    const postFreeCash = useFxCash
      ? preFreeCash
      : trade.side === "buy"
        ? preFreeCash - gbpNotional - feesGbp
        : trade.side === "sell"
          ? preFreeCash + gbpNotional - feesGbp
          : preFreeCash - feesGbp;
    const cashDelta = postFreeCash - preFreeCash;

    const preShortProceeds = portfolioSnap.shortProceedsGbp;
    const postShortProceeds =
      trade.side === "short"
        ? preShortProceeds + gbpNotional
        : trade.side === "cover"
          ? Math.max(0, preShortProceeds - gbpNotional)
          : preShortProceeds;

    const nav = portfolioSnap.totalNavGbp;
    const navDenom = Math.abs(nav) > 1e-12 ? nav : 1;
    const deltaSignedGbp = trade.side === "buy" || trade.side === "cover" ? gbpNotional : -gbpNotional;
    const oldValGbp = curQty * pxNum * effFx;
    const newQty = curQty + (trade.side === "buy" || trade.side === "cover" ? qtyNum : -qtyNum);
    const newValGbp = newQty * pxNum * effFx;

    const preWeightPct = (Math.abs(oldValGbp) / navDenom) * 100;
    const postWeightPct = (Math.abs(newValGbp) / navDenom) * 100;
    const weightDeltaPct = postWeightPct - preWeightPct;

    const preGrossGbp = portfolioSnap.grossExposureGbp;
    const postGrossGbp = Math.max(0, preGrossGbp - Math.abs(oldValGbp) + Math.abs(newValGbp));
    const preGrossPct = (preGrossGbp / navDenom) * 100;
    const postGrossPct = (postGrossGbp / navDenom) * 100;

    const preNetGbp = portfolioSnap.netExposureGbp;
    const postNetGbp = preNetGbp + deltaSignedGbp;
    const preNetPct = (preNetGbp / navDenom) * 100;
    const postNetPct = (postNetGbp / navDenom) * 100;

    // Live quote slippage vs proposed price
    let slippage: { livePx: number; diff: number; bps: number; adverse: boolean } | null = null;
    if (liveQuote && Number(liveQuote.price) > 0) {
      const livePx = Number(liveQuote.price);
      const diff = pxNum - livePx;
      const bps = (diff / livePx) * 10_000;
      const adverse = trade.side === "buy" || trade.side === "cover" ? diff > 0 : diff < 0;
      slippage = { livePx, diff, bps, adverse };
    }

    return {
      base,
      secCcy,
      isForeign,
      effFx,
      inverseFx,
      useFxCash,
      liveQuote,
      slippage,
      curQty,
      newQty,
      localNotional,
      gbpNotional,
      feesGbp,
      preFreeCash,
      postFreeCash,
      cashDelta,
      preShortProceeds,
      postShortProceeds,
      preWeightPct,
      postWeightPct,
      weightDeltaPct,
      preGrossGbp,
      postGrossGbp,
      preGrossPct,
      postGrossPct,
      preNetGbp,
      postNetGbp,
      preNetPct,
      postNetPct,
      nav,
      crossMsg,
      limitBreaches: preImpact?.limitBreaches ?? [],
      hasContext: Boolean(ctx),
    };
  }, [selectedItem, contexts, quotesBySec, fxByBase, riskLimits]);

  if (loadError) {
    return <ErrorState message="Could not load the sign-off queue." details={loadError} onRetry={() => void refreshQueue()} />;
  }

  const selectedCount = checkedKeys.size;
  const selectedRowErr = selectedItem ? rowErrors[selectedItem.key] : undefined;

  return (
    <div className="page" ref={rootRef}>
      <div className="tso-toolbar">
        <div className="tso-toolbar__left">
          <h1 className="tso-title">PM Trade Sign-Off Queue ({items.length})</h1>
          {!canApprove && !canTrade && (
            <span className="tso-badge">Read-only · Requires pm or admin</span>
          )}
          {!canApprove && canTrade && (
            <span className="tso-badge">Read-only · Withdraw own proposals</span>
          )}
          {canApprove && <span className="tso-hotkeys">j/k navigate · a approve · r reject</span>}
        </div>
        <div className="tso-toolbar__right">
          {canApprove && selectedCount > 0 && (
            <Button primary disabled={busy} onClick={() => void approveBatch()}>
              {batchProgress ? batchProgress : `Approve Selected (${selectedCount})`}
            </Button>
          )}
          <Button disabled={busy || loading} onClick={() => void refreshQueue()}>
            Refresh
          </Button>
        </div>
      </div>

      {!canApprove && !canTrade && (
        <p className="tso-muted" role="note" style={{ margin: "0 0 8px", fontSize: 12 }}>
          Read-only view. Approving or rejecting trade proposals requires the <strong>pm</strong> or <strong>admin</strong> role.
        </p>
      )}
      {!canApprove && canTrade && (
        <p className="tso-muted" role="note" style={{ margin: "0 0 8px", fontSize: 12 }}>
          Read-only queue. Signing off proposals requires <strong>pm</strong> or <strong>admin</strong>. You can withdraw your own pending proposals.
        </p>
      )}

      <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>

      {loading && items.length === 0 ? (
        <LoadingRows rows={5} />
      ) : items.length === 0 ? (
        <EmptyState>No pending trade proposals awaiting sign-off.</EmptyState>
      ) : (
        <div className="tso-split">
          {/* Left: sortable queue */}
          <div className="tso-pane" aria-label="Pending proposals queue">
            <div className="tso-pane__head">
              <span>Queue ({sortedItems.length})</span>
              {batchProgress && <span className="tso-muted">{batchProgress}</span>}
            </div>
            <div className="tso-table-wrap">
              <table className="tso-table" aria-label="Pending sign-off queue">
                <thead>
                  <tr>
                    {canApprove && (
                      <th style={{ width: 26 }}>
                        <input
                          type="checkbox"
                          aria-label="Select all proposals"
                          checked={allChecked}
                          disabled={busy}
                          onChange={toggleAllChecked}
                        />
                      </th>
                    )}
                    <th>
                      <button type="button" className="tso-sort-btn" onClick={() => toggleSort("portfolio")}>
                        Portfolio{sortArrow("portfolio")}
                      </button>
                    </th>
                    <th>
                      <button type="button" className="tso-sort-btn" onClick={() => toggleSort("side")}>
                        Side{sortArrow("side")}
                      </button>
                    </th>
                    <th>
                      <button type="button" className="tso-sort-btn" onClick={() => toggleSort("symbol")}>
                        Symbol{sortArrow("symbol")}
                      </button>
                    </th>
                    <th className="num">
                      <button type="button" className="tso-sort-btn" onClick={() => toggleSort("gbpNotional")}>
                        Est. GBP{sortArrow("gbpNotional")}
                      </button>
                    </th>
                    <th>
                      <button type="button" className="tso-sort-btn" onClick={() => toggleSort("proposedBy")}>
                        By{sortArrow("proposedBy")}
                      </button>
                    </th>
                    <th>Rationale</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedItems.map((it) => {
                    const isSelected = selectedItem?.key === it.key;
                    const err = rowErrors[it.key];
                    const quote = quotesBySec[it.trade.securityId];
                    const notional = computeNotionalGbp(it);
                    const sideCls =
                      it.trade.side === "buy" || it.trade.side === "cover" ? "tso-badge--up" : "tso-badge--down";
                    return (
                      <tr
                        key={it.key}
                        aria-selected={isSelected}
                        className={[
                          "tso-row",
                          isSelected ? "tso-row--selected" : "",
                          err ? "tso-row--error" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={() => {
                          setSelectedKey(it.key);
                          if (rejectingKey && rejectingKey !== it.key) {
                            setRejectingKey(null);
                            setRejectReason("");
                          }
                        }}
                      >
                        {canApprove && (
                          <td onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={`Select ${it.trade.symbol} ${it.trade.tradeId}`}
                              checked={checkedKeys.has(it.key)}
                              disabled={busy}
                              onChange={() => toggleChecked(it.key)}
                            />
                          </td>
                        )}
                        <td>
                          <span className="tso-badge tso-badge--accent" title={it.portfolio.portfolioId}>
                            {it.portfolio.name}
                          </span>
                        </td>
                        <td>
                          <span className={`tso-badge ${sideCls}`}>{it.trade.side}</span>
                        </td>
                        <td>
                          <strong>{it.trade.symbol}</strong>{" "}
                          <span className="tso-muted" style={{ fontSize: 11 }}>
                            <Amount kind="qty" value={it.trade.quantity} /> @ <Amount kind="price" value={it.trade.price} />
                          </span>
                          {quote?.stale && (
                            <span className="tso-badge tso-badge--stale" style={{ marginLeft: 4 }} title="Live quote is stale">
                              STALE
                            </span>
                          )}
                          {err && (
                            <div className="tso-row-error" role="alert">
                              {err.conflict ? "409 Conflict: " : "Error: "}
                              {err.message}
                            </div>
                          )}
                        </td>
                        <td className="num">{notional !== null ? fmtMoneyGbp(notional) : "–"}</td>
                        <td>{it.trade.proposedBy ?? it.trade.createdBy}</td>
                        <td>
                          {it.trade.note ? (
                            <span className="tso-note-preview" title={it.trade.note}>
                              {it.trade.note}
                            </span>
                          ) : (
                            <span className="tso-muted">–</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Right: Sign-Off Inspector */}
          <div className="tso-pane" aria-label="Sign-off inspector">
            <div className="tso-pane__head">
              <span>Sign-Off Inspector</span>
              {selectedItem && (
                <span className="tso-muted">
                  v{selectedItem.trade.version} · {selectedItem.trade.tradeId}
                </span>
              )}
            </div>
            {selectedItem && inspector ? (
              <div className="tso-inspector">
                <div className="tso-insp-head">
                  <h2 className="tso-insp-title">
                    <span
                      className={`tso-badge ${
                        selectedItem.trade.side === "buy" || selectedItem.trade.side === "cover"
                          ? "tso-badge--up"
                          : "tso-badge--down"
                      }`}
                    >
                      {selectedItem.trade.side}
                    </span>
                    <span>
                      <Amount kind="qty" value={selectedItem.trade.quantity} /> {selectedItem.trade.symbol}
                    </span>
                    <span className="tso-muted" style={{ fontWeight: 400, fontSize: 12 }}>
                      {selectedItem.trade.exchange} · {selectedItem.trade.name}
                    </span>
                  </h2>
                  <span className="tso-badge tso-badge--accent">{selectedItem.portfolio.name}</span>
                </div>

                {selectedRowErr && (
                  <div className="tso-banner" role="alert">
                    {selectedRowErr.conflict ? "Version conflict (409): " : "Action failed: "}
                    {selectedRowErr.message}
                  </div>
                )}

                {inspector.crossMsg && (
                  <div className="tso-banner tso-banner--warn" role="status">
                    Crossing warning: {inspector.crossMsg}
                  </div>
                )}

                {inspector.limitBreaches.length > 0 && (
                  <div className="tso-banner" role="alert" data-testid="risk-breaches">
                    Risk limit breach: {inspector.limitBreaches.join(" | ")}
                  </div>
                )}

                {/* Trader rationale */}
                <div className="tso-section">
                  <h3 className="tso-section__title">Trader rationale</h3>
                  <p className={selectedItem.trade.note ? "tso-rationale" : "tso-rationale tso-muted"}>
                    {selectedItem.trade.note || "No rationale provided."}
                  </p>
                </div>

                {/* Proposal metadata */}
                <div className="tso-section">
                  <h3 className="tso-section__title">Order metadata</h3>
                  <div className="tso-kv">
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Proposed price</span>
                      <span className="tso-kv__val">
                        <Amount kind="price" value={selectedItem.trade.price} /> {inspector.secCcy}
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Sizing mode</span>
                      <span className="tso-kv__val">{selectedItem.trade.sizingMode ?? "–"}</span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Exec price source</span>
                      <span className="tso-kv__val">{selectedItem.trade.execPriceSource ?? "–"}</span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Settlement ccy</span>
                      <span className="tso-kv__val">
                        {selectedItem.trade.settlementCurrency ?? inspector.base}
                        {selectedItem.trade.fxPolicy === "topup" && ` + auto top-up from ${inspector.base}`}
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">FX rate (→{inspector.base})</span>
                      <span className="tso-kv__val">
                        {selectedItem.trade.fxRate
                          ? Number(selectedItem.trade.fxRate).toFixed(4)
                          : inspector.effFx.toFixed(4)}
                        {inspector.isForeign && inspector.inverseFx && (
                          <span className="tso-muted" style={{ fontWeight: 400 }}>
                            {" "}
                            (1:{inspector.inverseFx.toFixed(4)})
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Proposed by</span>
                      <span className="tso-kv__val">
                        {selectedItem.trade.proposedBy ?? selectedItem.trade.createdBy}
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Created (UK)</span>
                      <span className="tso-kv__val">{formatTimestamp(selectedItem.trade.createdAt)}</span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Trade / Settle</span>
                      <span className="tso-kv__val">
                        {formatDay(selectedItem.trade.tradeDate)}
                        {selectedItem.trade.settleDate ? ` / ${formatDay(selectedItem.trade.settleDate)}` : ""}
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Fees</span>
                      <span className="tso-kv__val">
                        <Amount kind="money" value={selectedItem.trade.fees} /> {inspector.secCcy}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Live quote vs proposed price slippage */}
                <div className="tso-section">
                  <h3 className="tso-section__title">Live quote &amp; slippage</h3>
                  {inspector.liveQuote && inspector.slippage ? (
                    <div className="tso-kv">
                      <div className="tso-kv__item">
                        <span className="tso-kv__label">Live quote</span>
                        <span className="tso-kv__val">
                          {inspector.slippage.livePx.toLocaleString("en-GB", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 4,
                          })}{" "}
                          {inspector.secCcy}{" "}
                          {inspector.liveQuote.stale && (
                            <span className="tso-badge tso-badge--stale">STALE</span>
                          )}
                        </span>
                      </div>
                      <div className="tso-kv__item">
                        <span className="tso-kv__label">Diff (proposed − live)</span>
                        <span
                          className={`tso-kv__val ${
                            Math.abs(inspector.slippage.diff) < 1e-9
                              ? ""
                              : inspector.slippage.adverse
                                ? "tso-down"
                                : "tso-up"
                          }`}
                        >
                          {fmtSigned(inspector.slippage.diff, 4)} {inspector.secCcy}
                        </span>
                      </div>
                      <div className="tso-kv__item">
                        <span className="tso-kv__label">Slippage (bps)</span>
                        <span
                          className={`tso-kv__val ${
                            Math.abs(inspector.slippage.bps) < 0.01
                              ? ""
                              : inspector.slippage.adverse
                                ? "tso-down"
                                : "tso-up"
                          }`}
                        >
                          {fmtSigned(inspector.slippage.bps, 1, " bps")}
                        </span>
                      </div>
                      <div className="tso-kv__item">
                        <span className="tso-kv__label">Quote source / time</span>
                        <span className="tso-kv__val">
                          {inspector.liveQuote.source} · {formatTimestamp(inspector.liveQuote.asOf)}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p className="tso-muted" style={{ margin: 0, fontSize: 12 }}>
                      No live quote available for {selectedItem.trade.symbol}. Slippage cannot be computed.
                    </p>
                  )}
                </div>

                {/* Pre-trade portfolio impact */}
                <div className="tso-section">
                  <h3 className="tso-section__title">Pre-trade portfolio impact</h3>
                  <div className="tso-kv">
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Quantity (cur → post)</span>
                      <span className="tso-kv__val">
                        {inspector.curQty.toLocaleString("en-GB", { maximumFractionDigits: 4 })} →{" "}
                        {inspector.newQty.toLocaleString("en-GB", { maximumFractionDigits: 4 })}
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Notional ({inspector.base})</span>
                      <span className="tso-kv__val">{fmtMoneyGbp(inspector.gbpNotional)}</span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">NAV weight Δ</span>
                      <span className="tso-kv__val">
                        {inspector.preWeightPct.toFixed(1)}% → {inspector.postWeightPct.toFixed(1)}%{" "}
                        <span className="tso-muted">({fmtSigned(inspector.weightDeltaPct, 1, " pp")})</span>
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">
                        {inspector.useFxCash ? `Cash impact (settles ${inspector.secCcy})` : "Free cash impact"}
                      </span>
                      <span className="tso-kv__val">
                        {fmtMoneyGbp(inspector.preFreeCash)} → {fmtMoneyGbp(inspector.postFreeCash)}{" "}
                        <span className="tso-muted">({fmtSignedGbp(inspector.cashDelta)})</span>
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Gross exposure Δ</span>
                      <span className="tso-kv__val">
                        {inspector.preGrossPct.toFixed(1)}% → {inspector.postGrossPct.toFixed(1)}%{" "}
                        <span className="tso-muted">({fmtSigned(inspector.postGrossPct - inspector.preGrossPct, 1, " pp")})</span>
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Net exposure Δ</span>
                      <span className="tso-kv__val">
                        {inspector.preNetPct.toFixed(1)}% → {inspector.postNetPct.toFixed(1)}%{" "}
                        <span className="tso-muted">({fmtSigned(inspector.postNetPct - inspector.preNetPct, 1, " pp")})</span>
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Short proceeds</span>
                      <span className="tso-kv__val">
                        {fmtMoneyGbp(inspector.preShortProceeds)} → {fmtMoneyGbp(inspector.postShortProceeds)}
                      </span>
                    </div>
                    <div className="tso-kv__item">
                      <span className="tso-kv__label">Est. NAV ({inspector.base})</span>
                      <span className="tso-kv__val">{fmtMoneyGbp(inspector.nav)}</span>
                    </div>
                  </div>
                </div>

                {/* Role-gated action bar */}
                <div className="tso-actions">
                  {canApprove ? (
                    rejectingKey === selectedItem.key ? (
                      <div className="tso-reject-box">
                        <label className="tso-reject-box__label" htmlFor="tso-reject-reason">
                          Rejection reason (optional, max 500 chars)
                        </label>
                        <input
                          id="tso-reject-reason"
                          ref={rejectInputRef}
                          type="text"
                          className="ui-input"
                          maxLength={500}
                          value={rejectReason}
                          placeholder="Reason for rejecting this proposal"
                          disabled={busy}
                          onChange={(e) => setRejectReason(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void rejectOne(selectedItem, rejectReason);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setRejectingKey(null);
                              setRejectReason("");
                            }
                          }}
                        />
                        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                          <Button disabled={busy} onClick={() => void rejectOne(selectedItem, rejectReason)}>
                            Confirm reject
                          </Button>
                          <Button
                            disabled={busy}
                            onClick={() => {
                              setRejectingKey(null);
                              setRejectReason("");
                            }}
                          >
                            Cancel
                          </Button>
                          <span className="tso-muted" style={{ fontSize: 11, marginLeft: "auto" }}>
                            {rejectReason.length}/500
                          </span>
                        </div>
                      </div>
                    ) : (
                      <>
                        <Button primary disabled={busy} onClick={() => void approveOne(selectedItem)}>
                          Approve
                        </Button>
                        <Button
                          disabled={busy}
                          onClick={() => {
                            setRejectingKey(selectedItem.key);
                            setRejectReason("");
                            setMessage(null);
                          }}
                        >
                          Reject
                        </Button>
                        {isOwnProposal(selectedItem.trade, user) && (
                          <Button disabled={busy} onClick={() => void withdrawOne(selectedItem)}>
                            Cancel
                          </Button>
                        )}
                        <span className="tso-hotkeys">Press a to approve, r to reject</span>
                      </>
                    )
                  ) : canTrade ? (
                    isOwnProposal(selectedItem.trade, user) ? (
                      <Button disabled={busy} onClick={() => void withdrawOne(selectedItem)}>
                        Withdraw
                      </Button>
                    ) : (
                      <span className="tso-muted" style={{ fontSize: 12 }}>
                        Proposed by {selectedItem.trade.proposedBy ?? selectedItem.trade.createdBy} — only the proposer can withdraw or a PM can sign off.
                      </span>
                    )
                  ) : (
                    <span className="tso-muted" style={{ fontSize: 12 }}>
                      Read-only — pm or admin role required to approve or reject.
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="tso-inspector">
                <EmptyState>Select a proposal from the queue to inspect.</EmptyState>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
