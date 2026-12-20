import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, api, errorText, useApi, useConnectivityStore } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatPct, formatTimestamp } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  useOpenCommand,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  computeUpsidePct,
  countByStage,
  groupItemsByStage,
  nextActiveStage,
  normalizeSymbol,
  parsePositivePrice,
  prevActiveStage,
} from "../ideaLib";
import {
  ACTIVE_STAGES,
  IDEA_DIRECTIONS,
  IDEA_STAGES,
  STAGE_LABELS,
  type IdeaDirection,
  type IdeaItem,
  type IdeaStage,
} from "../types";
import "../idea.css";

type ViewMode = "board" | "table";

interface Draft {
  symbol: string;
  title: string;
  direction: IdeaDirection;
  stage: IdeaStage;
  conviction: number;
  entryPrice: string;
  targetPrice: string;
  passedPrice: string;
  ownerInitials: string;
  thesisSummary: string;
}

function emptyDraft(defaultTicker: string | null, defaultStage: IdeaStage, defaultDir: IdeaDirection): Draft {
  return {
    symbol: defaultTicker ? normalizeSymbol(defaultTicker) : "",
    title: "",
    direction: defaultDir,
    stage: defaultStage,
    conviction: 3,
    entryPrice: "",
    targetPrice: "",
    passedPrice: "",
    ownerInitials: "",
    thesisSummary: "",
  };
}

function draftFromItem(item: IdeaItem): Draft {
  return {
    symbol: item.symbol,
    title: item.title,
    direction: item.direction,
    stage: item.stage,
    conviction: item.conviction,
    entryPrice: item.entryPrice ?? "",
    targetPrice: item.targetPrice ?? "",
    passedPrice: item.passedPrice ?? "",
    ownerInitials: item.ownerInitials ?? "",
    thesisSummary: item.thesisSummary,
  };
}

function isConflictError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409;
}

function convictionStars(level: number): string {
  return "★".repeat(Math.max(1, Math.min(5, level))) + "☆".repeat(Math.max(0, 5 - level));
}

export default function Pipeline({ ticker, options }: FeaturePageProps) {
  const canWrite = useHasRole("research");
  const online = useConnectivityStore((s) => s.online);
  const openCommand = useOpenCommand();
  const setActiveTicker = useSetActiveTicker();
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const initialStageRaw = (options["stage"] ?? "all").toLowerCase();
  const initialStage: IdeaStage | "all" = IDEA_STAGES.includes(initialStageRaw as IdeaStage)
    ? (initialStageRaw as IdeaStage)
    : "all";
  const initialDirRaw = (options["dir"] ?? "all").toLowerCase();
  const initialDir: IdeaDirection | "all" = IDEA_DIRECTIONS.includes(initialDirRaw as IdeaDirection)
    ? (initialDirRaw as IdeaDirection)
    : "all";

  const [stageFilter, setStageFilter] = useState<IdeaStage | "all">(initialStage);
  const [dirFilter, setDirFilter] = useState<IdeaDirection | "all">(initialDir);
  const [filterByTicker, setFilterByTicker] = useState<boolean>(Boolean(ticker));
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<ViewMode>("board");

  const activeTicker = ticker ? normalizeSymbol(ticker) : null;

  useEffect(() => {
    const s = (options["stage"] ?? "").toLowerCase();
    if (s === "all" || IDEA_STAGES.includes(s as IdeaStage)) {
      setStageFilter(s as IdeaStage | "all");
    }
  }, [options["stage"]]);

  useEffect(() => {
    const d = (options["dir"] ?? "").toLowerCase();
    if (d === "all" || IDEA_DIRECTIONS.includes(d as IdeaDirection)) {
      setDirFilter(d as IdeaDirection | "all");
    }
  }, [options["dir"]]);

  // Fetch all items for the funnel bar (filtered by archive flag and optional direction/ticker).
  const queryPath = useMemo(() => {
    const params = new URLSearchParams();
    if (showArchived) params.set("includeArchived", "true");
    if (dirFilter !== "all") params.set("dir", dirFilter);
    if (filterByTicker && activeTicker) params.set("symbol", activeTicker);
    const qs = params.toString();
    return qs ? `/api/idea/items?${qs}` : "/api/idea/items";
  }, [showArchived, dirFilter, filterByTicker, activeTicker]);

  const res = useApi<{ items: IdeaItem[] }>(queryPath);
  const allItems = useMemo(() => res.data?.items ?? [], [res.data?.items]);
  const stageCounts = useMemo(() => countByStage(allItems), [allItems]);

  const visibleItems = useMemo(
    () => (stageFilter === "all" ? allItems : allItems.filter((item) => item.stage === stageFilter)),
    [allItems, stageFilter],
  );
  const grouped = useMemo(() => groupItemsByStage(visibleItems), [visibleItems]);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [creatingNew, setCreatingNew] = useState(false);
  const [selectedItem, setSelectedItem] = useState<IdeaItem | null>(null);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(activeTicker, "sourcing", "long"));
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  useWindowStatus({
    source: !online ? "offline" : res.error ? "error" : "idea_items",
    rows: allItems.length,
    stale: !online,
  });

  const openCreate = () => {
    setCreatingNew(true);
    setSelectedItem(null);
    setConflict(false);
    setMsg(null);
    setDraft(
      emptyDraft(
        activeTicker,
        stageFilter === "all" ? "sourcing" : stageFilter,
        dirFilter === "all" ? "long" : dirFilter,
      ),
    );
    setDrawerOpen(true);
  };

  const openEdit = useCallback(
    (item: IdeaItem) => {
      setCreatingNew(false);
      setSelectedItem(item);
      setConflict(false);
      setMsg(null);
      setDraft(draftFromItem(item));
      setDrawerOpen(true);
      setActiveTicker(item.symbol);
    },
    [setActiveTicker],
  );

  const closeDrawer = () => {
    setDrawerOpen(false);
    setConflict(false);
    setMsg(null);
  };

  const updateStageFilter = (next: IdeaStage | "all") => {
    setStageFilter(next);
    setOptions({ stage: next === "all" ? null : next });
  };

  const updateDirFilter = (next: IdeaDirection | "all") => {
    setDirFilter(next);
    setOptions({ dir: next === "all" ? null : next });
  };

  const validatePriceField = (raw: string, label: string): string | null | undefined => {
    if (!raw.trim()) return null;
    const parsed = parsePositivePrice(raw);
    if (parsed === null) {
      setMsg({ kind: "error", text: `${label} must be a positive decimal.` });
      return undefined;
    }
    return parsed;
  };

  const saveDraft = async (overrideVersion?: number) => {
    if (!canWrite) {
      setMsg({ kind: "error", text: noPermissionText("research") });
      return;
    }
    if (!online) {
      setMsg({ kind: "error", text: "Offline mode is read-only." });
      return;
    }
    const cleanSymbol = normalizeSymbol(draft.symbol);
    if (!cleanSymbol) {
      setMsg({ kind: "error", text: "Symbol is required." });
      return;
    }
    if (!draft.title.trim()) {
      setMsg({ kind: "error", text: "Title is required." });
      return;
    }
    const entryPrice = validatePriceField(draft.entryPrice, "Entry price");
    if (entryPrice === undefined) return;
    const targetPrice = validatePriceField(draft.targetPrice, "Target price");
    if (targetPrice === undefined) return;
    const passedPrice = validatePriceField(draft.passedPrice, "Passed price");
    if (passedPrice === undefined) return;

    setSaving(true);
    setMsg(null);
    try {
      if (creatingNew || !selectedItem) {
        const result = await api.post<{ item: IdeaItem }>("/api/idea/items", {
          symbol: cleanSymbol,
          title: draft.title.trim(),
          direction: draft.direction,
          stage: draft.stage,
          conviction: draft.conviction,
          entryPrice,
          targetPrice,
          passedPrice,
          ownerInitials: draft.ownerInitials.trim() ? draft.ownerInitials.trim().toUpperCase() : undefined,
          thesisSummary: draft.thesisSummary,
        });
        setCreatingNew(false);
        setSelectedItem(result.item);
        setDraft(draftFromItem(result.item));
        setConflict(false);
        setMsg({ kind: "success", text: `Created ${result.item.symbol} in ${STAGE_LABELS[result.item.stage]}.` });
        res.reload();
      } else {
        const result = await api.patch<{ item: IdeaItem }>(`/api/idea/items/${encodeURIComponent(selectedItem.ideaId)}`, {
          version: overrideVersion ?? selectedItem.version,
          symbol: cleanSymbol,
          title: draft.title.trim(),
          direction: draft.direction,
          stage: draft.stage,
          conviction: draft.conviction,
          entryPrice,
          targetPrice,
          passedPrice,
          ownerInitials: draft.ownerInitials.trim() ? draft.ownerInitials.trim().toUpperCase() : null,
          thesisSummary: draft.thesisSummary,
        });
        setSelectedItem(result.item);
        setDraft(draftFromItem(result.item));
        setConflict(false);
        setMsg({ kind: "success", text: `Saved v${result.item.version}.` });
        res.reload();
      }
    } catch (err) {
      if (isConflictError(err)) {
        setConflict(true);
        setMsg({
          kind: "error",
          text: "409 Conflict: someone else updated this idea. Your unsaved draft is preserved.",
        });
      } else {
        setMsg({ kind: "error", text: errorText(err) });
      }
    } finally {
      setSaving(false);
    }
  };

  const reloadLatestKeepOrReplace = async (replaceDraft: boolean) => {
    if (!selectedItem) return;
    setSaving(true);
    try {
      const latestRes = await api.get<{ items: IdeaItem[] }>("/api/idea/items?includeArchived=true");
      const fresh = latestRes.items.find((i) => i.ideaId === selectedItem.ideaId);
      if (!fresh) {
        setMsg({ kind: "error", text: "Idea could not be reloaded." });
        return;
      }
      setSelectedItem(fresh);
      if (replaceDraft) {
        setDraft(draftFromItem(fresh));
        setConflict(false);
        setMsg({ kind: "info", text: `Loaded latest version v${fresh.version}.` });
      } else {
        setConflict(false);
        setMsg({ kind: "info", text: `Synced to v${fresh.version}. Click Save to apply your draft.` });
      }
      res.reload();
    } catch (err) {
      setMsg({ kind: "error", text: errorText(err) });
    } finally {
      setSaving(false);
    }
  };

  const moveStage = useCallback(
    async (item: IdeaItem, targetStage: IdeaStage) => {
      if (!canWrite) {
        setMsg({ kind: "error", text: noPermissionText("research") });
        return;
      }
      if (!online) {
        setMsg({ kind: "error", text: "Offline mode is read-only." });
        return;
      }
      setSaving(true);
      setMsg(null);
      try {
        const result = await api.patch<{ item: IdeaItem }>(`/api/idea/items/${encodeURIComponent(item.ideaId)}`, {
          version: item.version,
          stage: targetStage,
        });
        if (selectedItem?.ideaId === item.ideaId) {
          setSelectedItem(result.item);
          setDraft(draftFromItem(result.item));
          setConflict(false);
        }
        setMsg({ kind: "info", text: `${item.symbol} moved to ${STAGE_LABELS[targetStage]}.` });
        res.reload();
      } catch (err) {
        if (isConflictError(err)) {
          setMsg({ kind: "error", text: `409 Conflict moving ${item.symbol}. Reloaded latest pipeline.` });
          res.reload();
        } else {
          setMsg({ kind: "error", text: errorText(err) });
        }
      } finally {
        setSaving(false);
      }
    },
    [canWrite, online, selectedItem?.ideaId, res],
  );

  const toggleArchive = async (item: IdeaItem) => {
    if (!canWrite || !online) return;
    const action = item.archivedAt ? "restore" : "archive";
    setSaving(true);
    setMsg(null);
    try {
      const result = await api.post<{ item: IdeaItem }>(
        `/api/idea/items/${encodeURIComponent(item.ideaId)}/${action}`,
        { version: item.version },
      );
      if (selectedItem?.ideaId === item.ideaId) {
        setSelectedItem(result.item);
        setDraft(draftFromItem(result.item));
        setConflict(false);
      }
      setMsg({
        kind: "info",
        text: action === "archive" ? `Archived ${item.symbol}.` : `Restored ${item.symbol}.`,
      });
      res.reload();
    } catch (err) {
      setMsg({ kind: "error", text: errorText(err) });
    } finally {
      setSaving(false);
    }
  };

  const drillDown = useCallback(
    (cmd: "THESIS" | "DCF" | "COMP" | "NOTES", symbol: string) => {
      openCommand(cmd, { ticker: symbol, mode: "tab" });
    },
    [openCommand],
  );

  const columns: Column<IdeaItem>[] = useMemo(
    () => [
      {
        key: "symbol",
        header: "Symbol",
        sortValue: (r) => r.symbol,
        render: (r) => <span className="id-sym">{r.symbol}</span>,
      },
      {
        key: "direction",
        header: "Dir",
        sortValue: (r) => r.direction,
        render: (r) => (
          <span className={`id-badge id-badge--${r.direction}`}>{r.direction.toUpperCase()}</span>
        ),
      },
      {
        key: "stage",
        header: "Stage",
        sortValue: (r) => IDEA_STAGES.indexOf(r.stage),
        csvValue: (r) => STAGE_LABELS[r.stage],
        render: (r) => <span className="id-badge">{STAGE_LABELS[r.stage]}</span>,
      },
      {
        key: "title",
        header: "Title",
        sortValue: (r) => r.title,
        render: (r) => (
          <span className={r.archivedAt ? "id-muted" : undefined}>
            {r.title}
            {r.archivedAt ? " (archived)" : ""}
          </span>
        ),
      },
      {
        key: "conviction",
        header: "Conv",
        numeric: true,
        sortValue: (r) => r.conviction,
        render: (r) => <span title={`${r.conviction}/5`}>{convictionStars(r.conviction)}</span>,
      },
      {
        key: "entry",
        header: "Entry",
        numeric: true,
        sortValue: (r) => (r.entryPrice ? Number(r.entryPrice) : null),
        render: (r) => r.entryPrice ?? "—",
      },
      {
        key: "target",
        header: "Target",
        numeric: true,
        sortValue: (r) => (r.targetPrice ? Number(r.targetPrice) : null),
        render: (r) => r.targetPrice ?? "—",
      },
      {
        key: "upside",
        header: "Upside",
        numeric: true,
        sortValue: (r) => computeUpsidePct(r.direction, r.entryPrice, r.targetPrice),
        render: (r) => {
          const u = computeUpsidePct(r.direction, r.entryPrice, r.targetPrice);
          if (u === null) return "—";
          return <span className={u >= 0 ? "id-up" : "id-down"}>{formatPct(u, { signed: true })}</span>;
        },
      },
      {
        key: "owner",
        header: "Owner",
        sortValue: (r) => r.ownerInitials ?? r.createdBy,
        render: (r) => r.ownerInitials ?? r.createdBy,
      },
      {
        key: "updated",
        header: "Updated",
        sortValue: (r) => r.updatedAt,
        render: (r) => <span className="id-muted">{formatTimestamp(r.updatedAt)}</span>,
      },
      {
        key: "actions",
        header: "Actions",
        render: (r) => {
          const next = nextActiveStage(r.stage);
          return (
            <div className="id-toolbar-group" onClick={(e) => e.stopPropagation()}>
              {next && !r.archivedAt && (
                <button
                  type="button"
                  className="id-mini-btn id-mini-btn--accent"
                  disabled={!canWrite || !online || saving}
                  onClick={() => void moveStage(r, next)}
                >
                  → {STAGE_LABELS[next]}
                </button>
              )}
              {r.stage !== "passed" && !r.archivedAt && (
                <button
                  type="button"
                  className="id-mini-btn"
                  disabled={!canWrite || !online || saving}
                  onClick={() => void moveStage(r, "passed")}
                >
                  Pass
                </button>
              )}
            </div>
          );
        },
      },
    ],
    [canWrite, online, saving, moveStage],
  );

  const renderCard = (item: IdeaItem) => {
    const upside = computeUpsidePct(item.direction, item.entryPrice, item.targetPrice);
    const prev = prevActiveStage(item.stage);
    const next = nextActiveStage(item.stage);
    const active = selectedItem?.ideaId === item.ideaId && drawerOpen && !creatingNew;

    return (
      <div
        key={item.ideaId}
        className={`id-card${active ? " id-card--active" : ""}${item.archivedAt ? " id-card--archived" : ""}`}
        onClick={() => openEdit(item)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openEdit(item);
          }
        }}
      >
        <div className="id-card__top">
          <span className="id-sym">{item.symbol}</span>
          <span className={`id-badge id-badge--${item.direction}`}>{item.direction}</span>
        </div>
        <div className="id-card__title">{item.title}</div>
        <div className="id-card__meta">
          <span title={`Conviction ${item.conviction}/5`}>{convictionStars(item.conviction)}</span>
          <span>
            {upside !== null ? (
              <span className={upside >= 0 ? "id-up" : "id-down"}>{formatPct(upside, { signed: true })}</span>
            ) : (
              "—"
            )}
          </span>
          <span>{item.ownerInitials ?? item.createdBy}</span>
        </div>
        <div className="id-card__actions" onClick={(e) => e.stopPropagation()}>
          {prev && !item.archivedAt && (
            <button
              type="button"
              className="id-mini-btn"
              title={`Move back to ${STAGE_LABELS[prev]}`}
              disabled={!canWrite || !online || saving}
              onClick={() => void moveStage(item, prev)}
            >
              ←
            </button>
          )}
          {next && !item.archivedAt && (
            <button
              type="button"
              className="id-mini-btn id-mini-btn--accent"
              title={`Advance to ${STAGE_LABELS[next]}`}
              disabled={!canWrite || !online || saving}
              onClick={() => void moveStage(item, next)}
            >
              → {STAGE_LABELS[next]}
            </button>
          )}
          {item.stage !== "passed" && !item.archivedAt && (
            <button
              type="button"
              className="id-mini-btn"
              disabled={!canWrite || !online || saving}
              onClick={() => void moveStage(item, "passed")}
            >
              Pass
            </button>
          )}
          <button
            type="button"
            className="id-mini-btn"
            onClick={() => drillDown("THESIS", item.symbol)}
          >
            THESIS
          </button>
          <button
            type="button"
            className="id-mini-btn"
            onClick={() => drillDown("DCF", item.symbol)}
          >
            DCF
          </button>
        </div>
      </div>
    );
  };

  const boardStages: readonly IdeaStage[] =
    stageFilter === "all" ? [...ACTIVE_STAGES, "passed"] : [stageFilter];

  return (
    <div className="id-root">
      <div className="id-toolbar">
        <div className="id-toolbar-group">
          <Button primary disabled={!canWrite || !online} onClick={openCreate}>
            + New Idea
          </Button>
          <Button onClick={() => setSubpage("SHADOW")}>Shadow Tracker ({stageCounts.passed})</Button>
          <select
            className="id-select"
            aria-label="Filter direction"
            style={{ width: 100 }}
            value={dirFilter}
            onChange={(e) => updateDirFilter(e.target.value as IdeaDirection | "all")}
          >
            <option value="all">All dirs</option>
            <option value="long">Long</option>
            <option value="short">Short</option>
          </select>
          {activeTicker && (
            <label className="id-check">
              <input
                type="checkbox"
                checked={filterByTicker}
                onChange={(e) => setFilterByTicker(e.target.checked)}
              />
              {activeTicker} only
            </label>
          )}
          <label className="id-check">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            Archived
          </label>
        </div>
        <div className="id-toolbar-group">
          <Button primary={viewMode === "board"} onClick={() => setViewMode("board")}>
            Board
          </Button>
          <Button primary={viewMode === "table"} onClick={() => setViewMode("table")}>
            Table
          </Button>
          <Button onClick={res.reload}>Refresh</Button>
        </div>
      </div>

      {/* Stage Funnel Summary Bar */}
      <div className="id-funnel" role="tablist" aria-label="Idea pipeline stages">
        <button
          type="button"
          className={`id-funnel-step${stageFilter === "all" ? " id-funnel-step--active" : ""}`}
          onClick={() => updateStageFilter("all")}
        >
          <span className="id-funnel-step__label">All Stages</span>
          <span className="id-funnel-step__count">{allItems.length}</span>
        </button>
        {IDEA_STAGES.map((stage) => (
          <button
            key={stage}
            type="button"
            className={`id-funnel-step${stageFilter === stage ? " id-funnel-step--active" : ""}`}
            onClick={() => updateStageFilter(stage)}
          >
            <span className="id-funnel-step__label">{STAGE_LABELS[stage]}</span>
            <span className="id-funnel-step__count">{stageCounts[stage]}</span>
          </button>
        ))}
      </div>

      {!online && (
        <div className="id-banner">Offline mode — pipeline is read-only. Writes are disabled.</div>
      )}
      {msg && !drawerOpen && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}

      {res.loading && !res.data ? (
        <LoadingRows rows={6} />
      ) : res.error ? (
        <ErrorState message={errorText(res.error)} onRetry={res.reload} />
      ) : (
        <div className={drawerOpen ? "id-main-split" : "id-main-full"}>
          <div style={{ minWidth: 0, minHeight: 0, overflow: "auto" }}>
            {visibleItems.length === 0 ? (
              <EmptyState>
                No ideas match the current filters.
                {canWrite && online ? " Click + New Idea to add one." : ""}
              </EmptyState>
            ) : viewMode === "board" ? (
              <div className="id-board">
                {boardStages.map((stage) => (
                  <section key={stage} className="id-col" aria-label={STAGE_LABELS[stage]}>
                    <header className="id-col__head">
                      <span>{STAGE_LABELS[stage]}</span>
                      <span className="id-col__count">{grouped[stage].length}</span>
                    </header>
                    {grouped[stage].length === 0 ? (
                      <div className="id-muted" style={{ fontSize: 11, padding: "4px 2px" }}>
                        Empty
                      </div>
                    ) : (
                      grouped[stage].map(renderCard)
                    )}
                  </section>
                ))}
              </div>
            ) : (
              <DataTable
                label="Idea pipeline"
                columns={columns}
                rows={visibleItems}
                rowKey={(r) => r.ideaId}
                onRowClick={openEdit}
                selectedKey={selectedItem?.ideaId ?? null}
                filterable
                exportCsv="idea-pipeline"
              />
            )}
          </div>

          {drawerOpen && (
            <aside className="id-drawer" aria-label="Idea editor">
              <div className="id-drawer__head">
                <span className="id-drawer__title">
                  {creatingNew ? "New Idea" : `${selectedItem?.symbol ?? ""} · v${selectedItem?.version ?? 1}`}
                </span>
                <Button onClick={closeDrawer}>Close</Button>
              </div>

              {conflict && selectedItem && (
                <div className="id-banner id-banner--warn">
                  <span>Version conflict (409). Draft preserved.</span>
                  <div className="id-toolbar-group">
                    <button
                      type="button"
                      className="id-mini-btn"
                      onClick={() => void reloadLatestKeepOrReplace(false)}
                    >
                      Keep Draft & Sync
                    </button>
                    <button
                      type="button"
                      className="id-mini-btn"
                      onClick={() => void reloadLatestKeepOrReplace(true)}
                    >
                      Load Latest
                    </button>
                  </div>
                </div>
              )}

              {msg && <FormMessage kind={msg.kind}>{msg.text}</FormMessage>}

              <div className="id-form-grid">
                <label className="id-field">
                  <span className="id-field__label">Symbol</span>
                  <input
                    className="id-input"
                    value={draft.symbol}
                    disabled={!canWrite || !online}
                    placeholder="NVDA"
                    onChange={(e) => setDraft((d) => ({ ...d, symbol: e.target.value.toUpperCase() }))}
                  />
                </label>

                <label className="id-field">
                  <span className="id-field__label">Direction</span>
                  <select
                    className="id-select"
                    value={draft.direction}
                    disabled={!canWrite || !online}
                    onChange={(e) => setDraft((d) => ({ ...d, direction: e.target.value as IdeaDirection }))}
                  >
                    <option value="long">Long</option>
                    <option value="short">Short</option>
                  </select>
                </label>

                <label className="id-field id-field--full">
                  <span className="id-field__label">Title</span>
                  <input
                    className="id-input"
                    value={draft.title}
                    disabled={!canWrite || !online}
                    placeholder="Short investment hook"
                    onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                  />
                </label>

                <label className="id-field">
                  <span className="id-field__label">Stage</span>
                  <select
                    className="id-select"
                    value={draft.stage}
                    disabled={!canWrite || !online}
                    onChange={(e) => setDraft((d) => ({ ...d, stage: e.target.value as IdeaStage }))}
                  >
                    {IDEA_STAGES.map((s) => (
                      <option key={s} value={s}>
                        {STAGE_LABELS[s]}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="id-field">
                  <span className="id-field__label">Conviction (1–5)</span>
                  <select
                    className="id-select"
                    value={draft.conviction}
                    disabled={!canWrite || !online}
                    onChange={(e) => setDraft((d) => ({ ...d, conviction: Number(e.target.value) }))}
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n} — {convictionStars(n)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="id-field">
                  <span className="id-field__label">Entry Price</span>
                  <input
                    className="id-input"
                    inputMode="decimal"
                    value={draft.entryPrice}
                    disabled={!canWrite || !online}
                    placeholder="e.g. 125.50"
                    onChange={(e) => setDraft((d) => ({ ...d, entryPrice: e.target.value }))}
                  />
                </label>

                <label className="id-field">
                  <span className="id-field__label">Target Price</span>
                  <input
                    className="id-input"
                    inputMode="decimal"
                    value={draft.targetPrice}
                    disabled={!canWrite || !online}
                    placeholder="e.g. 165.00"
                    onChange={(e) => setDraft((d) => ({ ...d, targetPrice: e.target.value }))}
                  />
                </label>

                <label className="id-field">
                  <span className="id-field__label">Passed Price</span>
                  <input
                    className="id-input"
                    inputMode="decimal"
                    value={draft.passedPrice}
                    disabled={!canWrite || !online}
                    placeholder="Used by SHADOW"
                    onChange={(e) => setDraft((d) => ({ ...d, passedPrice: e.target.value }))}
                  />
                </label>

                <label className="id-field">
                  <span className="id-field__label">Owner Initials</span>
                  <input
                    className="id-input"
                    value={draft.ownerInitials}
                    disabled={!canWrite || !online}
                    placeholder="e.g. JF"
                    onChange={(e) => setDraft((d) => ({ ...d, ownerInitials: e.target.value.toUpperCase() }))}
                  />
                </label>

                <label className="id-field id-field--full">
                  <span className="id-field__label">Thesis Summary</span>
                  <textarea
                    className="id-textarea"
                    value={draft.thesisSummary}
                    disabled={!canWrite || !online}
                    placeholder="Variant perception, key catalyst, why now..."
                    onChange={(e) => setDraft((d) => ({ ...d, thesisSummary: e.target.value }))}
                  />
                </label>
              </div>

              {selectedItem && (
                <div className="id-toolbar-group" aria-label="Research drill-downs">
                  <span className="id-field__label">Open:</span>
                  <button type="button" className="id-mini-btn" onClick={() => drillDown("THESIS", selectedItem.symbol)}>
                    THESIS
                  </button>
                  <button type="button" className="id-mini-btn" onClick={() => drillDown("DCF", selectedItem.symbol)}>
                    DCF
                  </button>
                  <button type="button" className="id-mini-btn" onClick={() => drillDown("COMP", selectedItem.symbol)}>
                    COMP
                  </button>
                  <button type="button" className="id-mini-btn" onClick={() => drillDown("NOTES", selectedItem.symbol)}>
                    NOTES
                  </button>
                </div>
              )}

              <div className="id-toolbar-group">
                <Button primary disabled={!canWrite || !online || saving} onClick={() => void saveDraft()}>
                  {saving ? "Saving..." : creatingNew ? "Create Idea" : "Save"}
                </Button>
                {selectedItem && !creatingNew && (
                  <Button disabled={!canWrite || !online || saving} onClick={() => void toggleArchive(selectedItem)}>
                    {selectedItem.archivedAt ? "Restore" : "Archive"}
                  </Button>
                )}
              </div>

              {!canWrite && (
                <div className="id-foot">{noPermissionText("research")}</div>
              )}

              {selectedItem && !creatingNew && (
                <div className="id-foot">
                  Created {formatTimestamp(selectedItem.createdAt)} by {selectedItem.createdBy}
                  <br />
                  Updated {formatTimestamp(selectedItem.updatedAt)} by {selectedItem.updatedBy}
                  {selectedItem.passedAt ? (
                    <>
                      <br />
                      Passed {formatTimestamp(selectedItem.passedAt)}
                    </>
                  ) : null}
                </div>
              )}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
