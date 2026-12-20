import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, errorText, useApi, useConnectivityStore } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatTimestamp } from "@shared/format";
import {
  Button,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
} from "@shared/ui";
import { MarkdownView } from "../MarkdownView";
import { countCharsAndWords, normalizeSymbols, normalizeTags } from "../notesLib";
import { FOLDER_LABELS, NOTE_FOLDERS, type NoteDoc, type NoteFolder } from "../types";
import "../notes.css";

type PreviewMode = "edit" | "split" | "preview";

interface Draft {
  title: string;
  body: string;
  folder: NoteFolder;
  tagsText: string;
  symbols: string[];
  pinned: boolean;
}

function emptyDraft(defaultFolder: NoteFolder, defaultTicker: string | null): Draft {
  return {
    title: "",
    body: "",
    folder: defaultFolder,
    tagsText: "",
    symbols: defaultTicker ? [defaultTicker.trim().toUpperCase()] : [],
    pinned: false,
  };
}

function draftFromDoc(doc: NoteDoc): Draft {
  return {
    title: doc.title,
    body: doc.body,
    folder: doc.folder,
    tagsText: doc.tags.join(", "),
    symbols: [...doc.symbols],
    pinned: doc.pinned,
  };
}

function isDirtyCompared(draft: Draft, doc: NoteDoc | null): boolean {
  if (!doc) {
    return draft.title.trim() !== "" || draft.body.trim() !== "" || draft.tagsText.trim() !== "" || draft.symbols.length > 0;
  }
  const tagsEq = JSON.stringify(normalizeTags(draft.tagsText)) === JSON.stringify(doc.tags);
  const symsEq = JSON.stringify(normalizeSymbols(draft.symbols)) === JSON.stringify(doc.symbols);
  return (
    draft.title !== doc.title ||
    draft.body !== doc.body ||
    draft.folder !== doc.folder ||
    draft.pinned !== doc.pinned ||
    !tagsEq ||
    !symsEq
  );
}

export default function Workspace({ ticker, options }: FeaturePageProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canWrite = useHasRole("research");
  const online = useConnectivityStore((s) => s.online);
  const setActiveTicker = useSetActiveTicker();
  const setSubpage = useSetSubpage();
  const setOptions = useSetOptions();

  const initialFolderRaw = (options["folder"] ?? "all").toLowerCase();
  const initialFolder: NoteFolder | "all" = NOTE_FOLDERS.includes(initialFolderRaw as NoteFolder)
    ? (initialFolderRaw as NoteFolder)
    : "all";

  const [folderFilter, setFolderFilter] = useState<NoteFolder | "all">(initialFolder);
  const [searchQuery, setSearchQuery] = useState<string>(options["q"] ?? "");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [filterByTicker, setFilterByTicker] = useState<boolean>(Boolean(ticker));
  const [showArchived, setShowArchived] = useState<boolean>(false);

  const activeTicker = ticker ? ticker.trim().toUpperCase() : null;

  useEffect(() => {
    if (options["folder"]) {
      const f = options["folder"].toLowerCase();
      if (f === "all" || NOTE_FOLDERS.includes(f as NoteFolder)) {
        setFolderFilter(f as NoteFolder | "all");
      }
    }
  }, [options["folder"]]);

  const queryPath = useMemo(() => {
    const params = new URLSearchParams();
    if (folderFilter !== "all") params.set("folder", folderFilter);
    if (searchQuery.trim()) params.set("q", searchQuery.trim());
    if (tagFilter) params.set("tag", tagFilter);
    if (filterByTicker && activeTicker) params.set("symbol", activeTicker);
    if (showArchived) params.set("includeArchived", "true");
    const qs = params.toString();
    return qs ? `/api/notes/docs?${qs}` : "/api/notes/docs";
  }, [folderFilter, searchQuery, tagFilter, filterByTicker, activeTicker, showArchived]);

  const res = useApi<{ docs: NoteDoc[] }>(queryPath);
  const docs = useMemo(() => res.data?.docs ?? [], [res.data?.docs]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const d of docs) {
      for (const t of d.tags) set.add(t);
    }
    if (tagFilter) set.add(tagFilter);
    return [...set].sort();
  }, [docs, tagFilter]);

  const pinnedDocs = useMemo(() => docs.filter((d) => d.pinned && !d.archivedAt), [docs]);
  const regularDocs = useMemo(() => docs.filter((d) => !(d.pinned && !d.archivedAt)), [docs]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState<boolean>(false);
  const [draft, setDraft] = useState<Draft>(() =>
    emptyDraft(folderFilter === "all" ? "desk" : folderFilter, activeTicker),
  );
  const [symbolInput, setSymbolInput] = useState<string>("");
  const [previewMode, setPreviewMode] = useState<PreviewMode>("edit");
  const [saving, setSaving] = useState<boolean>(false);
  const [conflict, setConflict] = useState<boolean>(false);
  const [msg, setMsg] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const [loadedDoc, setLoadedDoc] = useState<NoteDoc | null>(null);

  // Pick initial doc when list arrives
  useEffect(() => {
    if (creatingNew) return;
    if (selectedId) {
      const found = docs.find((d) => d.noteId === selectedId);
      if (found) {
        // Keep unsaved draft intact during conflict or while editing the same doc
        if (!conflict && loadedDoc?.noteId !== found.noteId) {
          setLoadedDoc(found);
          setDraft(draftFromDoc(found));
        }
        return;
      }
    }
    if (!selectedId && docs.length > 0 && !loadedDoc) {
      const first = docs[0]!;
      setSelectedId(first.noteId);
      setLoadedDoc(first);
      setDraft(draftFromDoc(first));
    }
  }, [docs, selectedId, creatingNew, conflict, loadedDoc]);

  const selectDoc = (doc: NoteDoc) => {
    setCreatingNew(false);
    setSelectedId(doc.noteId);
    setLoadedDoc(doc);
    setDraft(draftFromDoc(doc));
    setConflict(false);
    setMsg(null);
  };

  const startNewNote = () => {
    setCreatingNew(true);
    setSelectedId(null);
    setLoadedDoc(null);
    setDraft(emptyDraft(folderFilter === "all" ? "desk" : folderFilter, activeTicker));
    setSymbolInput("");
    setConflict(false);
    setMsg(null);
  };

  const reloadLatest = async () => {
    res.reload();
    setConflict(false);
    if (selectedId) {
      try {
        const fresh = await api.get<{ docs: NoteDoc[] }>("/api/notes/docs?includeArchived=true");
        const match = fresh.docs.find((d) => d.noteId === selectedId);
        if (match) {
          setLoadedDoc(match);
          setDraft(draftFromDoc(match));
          setMsg({ kind: "info", text: `Reloaded latest version (v${match.version}).` });
          return;
        }
      } catch (e) {
        setMsg({ kind: "error", text: errorText(e) });
        return;
      }
    }
    setMsg({ kind: "info", text: "Reloaded notes list." });
  };

  const addSymbolChip = (raw: string) => {
    const added = normalizeSymbols(raw);
    if (added.length === 0) return;
    setDraft((prev) => ({ ...prev, symbols: normalizeSymbols([...prev.symbols, ...added]) }));
    setSymbolInput("");
  };

  const removeSymbolChip = (sym: string) => {
    setDraft((prev) => ({ ...prev, symbols: prev.symbols.filter((s) => s !== sym) }));
  };

  const handleSave = useCallback(async () => {
    if (!online) {
      setMsg({ kind: "error", text: "Offline — writes are disabled until back online." });
      return;
    }
    if (!canWrite) {
      setMsg({ kind: "error", text: noPermissionText("research") });
      return;
    }
    const trimmedTitle = draft.title.trim();
    if (!trimmedTitle) {
      setMsg({ kind: "error", text: "Enter a note title before saving." });
      return;
    }
    const tags = normalizeTags(draft.tagsText);
    const symbols = normalizeSymbols(draft.symbols);
    setSaving(true);
    setMsg(null);
    try {
      if (loadedDoc && !creatingNew) {
        const saved = await api.patch<{ doc: NoteDoc }>(
          `/api/notes/docs/${encodeURIComponent(loadedDoc.noteId)}`,
          {
            version: loadedDoc.version,
            title: trimmedTitle,
            body: draft.body,
            folder: draft.folder,
            tags,
            symbols,
            pinned: draft.pinned,
          },
        );
        setLoadedDoc(saved.doc);
        setDraft(draftFromDoc(saved.doc));
        setSelectedId(saved.doc.noteId);
        setConflict(false);
        setMsg({ kind: "success", text: `Saved "${saved.doc.title}" (v${saved.doc.version}).` });
      } else {
        const created = await api.post<{ doc: NoteDoc }>("/api/notes/docs", {
          title: trimmedTitle,
          body: draft.body,
          folder: draft.folder,
          tags,
          symbols,
          pinned: draft.pinned,
        });
        setCreatingNew(false);
        setLoadedDoc(created.doc);
        setSelectedId(created.doc.noteId);
        setDraft(draftFromDoc(created.doc));
        setConflict(false);
        setMsg({ kind: "success", text: `Created "${created.doc.title}" (v${created.doc.version}).` });
      }
      res.reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // Preserve unsaved draft so the user never loses edits.
        setConflict(true);
        setMsg({
          kind: "error",
          text: "Version conflict (409): someone else updated this note. Your draft is preserved below — reload latest or copy your changes before saving.",
        });
      } else {
        setMsg({ kind: "error", text: errorText(e) });
      }
    } finally {
      setSaving(false);
    }
  }, [online, canWrite, draft, loadedDoc, creatingNew, res]);

  const handleArchiveToggle = async () => {
    if (!loadedDoc || creatingNew || !online || !canWrite) return;
    setSaving(true);
    setMsg(null);
    const action = loadedDoc.archivedAt ? "restore" : "archive";
    try {
      const updated = await api.post<{ doc: NoteDoc }>(
        `/api/notes/docs/${encodeURIComponent(loadedDoc.noteId)}/${action}`,
        { version: loadedDoc.version },
      );
      setLoadedDoc(updated.doc);
      setDraft(draftFromDoc(updated.doc));
      setConflict(false);
      setMsg({
        kind: "success",
        text: action === "archive" ? "Note archived (soft-deleted)." : "Note restored.",
      });
      res.reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        setMsg({
          kind: "error",
          text: "Version conflict (409): could not update archive state. Your draft is preserved — reload latest first.",
        });
      } else {
        setMsg({ kind: "error", text: errorText(e) });
      }
    } finally {
      setSaving(false);
    }
  };

  // Attach Ctrl+S / Cmd+S to the window element's ownerDocument (never global window/document).
  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;
  useEffect(() => {
    const doc = rootRef.current?.ownerDocument;
    if (!doc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        // Only intercept if focus is inside this note workspace
        if (rootRef.current && doc.activeElement && rootRef.current.contains(doc.activeElement)) {
          e.preventDefault();
          void saveRef.current();
        }
      }
    };
    doc.addEventListener("keydown", onKeyDown);
    return () => doc.removeEventListener("keydown", onKeyDown);
  }, []);

  const dirty = useMemo(() => isDirtyCompared(draft, creatingNew ? null : loadedDoc), [draft, creatingNew, loadedDoc]);
  const counts = useMemo(() => countCharsAndWords(draft.body), [draft.body]);

  useWindowStatus({
    source: "D1 notes_docs",
    rows: docs.length,
    updatedAt: loadedDoc?.updatedAt ?? res.updatedAt,
    stale: conflict,
  });

  const renderItem = (doc: NoteDoc) => {
    const active = !creatingNew && selectedId === doc.noteId;
    return (
      <button
        key={doc.noteId}
        type="button"
        className={`nt-item${active ? " nt-item--active" : ""}${doc.archivedAt ? " nt-item--archived" : ""}`}
        onClick={() => selectDoc(doc)}
      >
        <span className="nt-item__title">
          {doc.pinned ? "[PIN] " : ""}
          {doc.archivedAt ? "[ARC] " : ""}
          {doc.title}
        </span>
        <span className="nt-item__meta">
          <span>{FOLDER_LABELS[doc.folder]}{doc.symbols[0] ? ` · ${doc.symbols[0]}` : ""}</span>
          <span>{doc.updatedBy}</span>
        </span>
      </button>
    );
  };

  return (
    <div ref={rootRef} className="nt-root">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Notes Workspace</h2>
          <span className="rs-head__sub">
            Shared markdown desk notes with folders, tags, multi-ticker chips, pinning, and soft-archive. Press Ctrl+S to save.
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("ALL")}>All Terminal Notes</Button>
          <Button onClick={() => setSubpage("SCRATCH")}>Scratchpad</Button>
        </div>
      </div>

      {!online ? (
        <div className="nt-banner">
          <span>Offline — reading cached view only. Writes are disabled until the connection returns.</span>
        </div>
      ) : !canWrite ? (
        <div className="nt-banner">
          <span>Read-only workspace: {noPermissionText("research")}</span>
        </div>
      ) : null}

      <div className="nt-workspace">
        <aside className="nt-sidebar" aria-label="Notes navigation">
          <div className="nt-side-row">
            <Button primary disabled={!online || !canWrite} onClick={startNewNote}>
              New Note
            </Button>
            <Button onClick={() => res.reload()} disabled={res.loading}>
              Refresh
            </Button>
          </div>

          <input
            type="text"
            className="nt-side-input"
            aria-label="Search notes"
            placeholder="Search notes…"
            value={searchQuery}
            onChange={(e) => {
              const v = e.target.value;
              setSearchQuery(v);
              setOptions({ q: v.trim() || null });
            }}
          />

          <select
            className="nt-side-input"
            aria-label="Filter by folder"
            value={folderFilter}
            onChange={(e) => {
              const v = e.target.value as NoteFolder | "all";
              setFolderFilter(v);
              setOptions({ folder: v === "all" ? null : v });
            }}
          >
            <option value="all">All folders</option>
            {NOTE_FOLDERS.map((f) => (
              <option key={f} value={f}>
                {FOLDER_LABELS[f]}
              </option>
            ))}
          </select>

          <select
            className="nt-side-input"
            aria-label="Filter by tag"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
          >
            <option value="">All tags</option>
            {allTags.map((t) => (
              <option key={t} value={t}>
                #{t}
              </option>
            ))}
          </select>

          {activeTicker ? (
            <label className="nt-check">
              <input
                type="checkbox"
                checked={filterByTicker}
                onChange={(e) => setFilterByTicker(e.target.checked)}
              />
              <span>Filter: {activeTicker}</span>
            </label>
          ) : null}

          <label className="nt-check">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            <span>Show archived</span>
          </label>

          {res.loading && docs.length === 0 ? (
            <LoadingRows rows={4} />
          ) : res.error ? (
            <ErrorState message={errorText(res.error)} onRetry={res.reload} />
          ) : docs.length === 0 ? (
            <EmptyState>No notes match the current filter.</EmptyState>
          ) : (
            <>
              {pinnedDocs.length > 0 ? (
                <div className="nt-list">
                  <div className="nt-section-label">Pinned ({pinnedDocs.length})</div>
                  {pinnedDocs.map(renderItem)}
                </div>
              ) : null}
              <div className="nt-list">
                <div className="nt-section-label">
                  {pinnedDocs.length > 0 ? `Notes (${regularDocs.length})` : `Notes (${docs.length})`}
                </div>
                {regularDocs.map(renderItem)}
              </div>
            </>
          )}
        </aside>

        <section className="nt-editor" aria-label="Note editor">
          {conflict ? (
            <div className="nt-banner nt-banner--warn" role="alert">
              <span>Conflict detected (409). Your unsaved draft is kept below.</span>
              <Button onClick={() => void reloadLatest()}>Reload latest</Button>
            </div>
          ) : null}

          {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}

          <div className="nt-editor__head">
            <input
              type="text"
              className="nt-title-input"
              aria-label="Note title"
              placeholder="Note title…"
              maxLength={200}
              disabled={!canWrite}
              value={draft.title}
              onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
            />
            <Button
              primary
              disabled={!online || !canWrite || saving || !draft.title.trim()}
              onClick={() => void handleSave()}
            >
              {saving ? "Saving…" : creatingNew || !loadedDoc ? "Create" : "Save"}
            </Button>
            {loadedDoc && !creatingNew ? (
              <Button
                disabled={!online || !canWrite || saving}
                onClick={() => void handleArchiveToggle()}
              >
                {loadedDoc.archivedAt ? "Restore" : "Archive"}
              </Button>
            ) : null}
          </div>

          <div className="nt-meta-grid">
            <label className="nt-field">
              <span className="nt-field__label">Folder</span>
              <select
                className="nt-side-input"
                disabled={!canWrite}
                value={draft.folder}
                onChange={(e) => setDraft((p) => ({ ...p, folder: e.target.value as NoteFolder }))}
              >
                {NOTE_FOLDERS.map((f) => (
                  <option key={f} value={f}>
                    {FOLDER_LABELS[f]}
                  </option>
                ))}
              </select>
            </label>

            <label className="nt-field">
              <span className="nt-field__label">Tags (comma-separated)</span>
              <input
                type="text"
                className="nt-side-input"
                placeholder="macro, earnings, ic"
                disabled={!canWrite}
                value={draft.tagsText}
                onChange={(e) => setDraft((p) => ({ ...p, tagsText: e.target.value }))}
              />
            </label>

            <div className="nt-side-row">
              <label className="nt-check">
                <input
                  type="checkbox"
                  disabled={!canWrite}
                  checked={draft.pinned}
                  onChange={(e) => setDraft((p) => ({ ...p, pinned: e.target.checked }))}
                />
                <span>Pinned</span>
              </label>

              <div className="rs-group" role="group" aria-label="Preview mode">
                <Button
                  className={previewMode === "edit" ? "rs-on" : undefined}
                  onClick={() => setPreviewMode("edit")}
                >
                  Edit
                </Button>
                <Button
                  className={previewMode === "split" ? "rs-on" : undefined}
                  onClick={() => setPreviewMode("split")}
                >
                  Split
                </Button>
                <Button
                  className={previewMode === "preview" ? "rs-on" : undefined}
                  onClick={() => setPreviewMode("preview")}
                >
                  Preview
                </Button>
              </div>
            </div>
          </div>

          <div className="nt-field">
            <span className="nt-field__label">Tickers (click chip to set active link group)</span>
            <div className="nt-chips">
              {draft.symbols.map((sym) => (
                <span key={sym} className="nt-chip">
                  <button
                    type="button"
                    className="nt-chip__sym"
                    title={`Set active ticker to ${sym}`}
                    onClick={() => setActiveTicker(sym)}
                  >
                    {sym}
                  </button>
                  {canWrite ? (
                    <button
                      type="button"
                      className="nt-chip__x"
                      aria-label={`Remove ${sym}`}
                      onClick={() => removeSymbolChip(sym)}
                    >
                      ×
                    </button>
                  ) : null}
                </span>
              ))}
              {canWrite ? (
                <span className="nt-side-row">
                  <input
                    type="text"
                    className="nt-side-input"
                    aria-label="Add ticker chip"
                    placeholder="Add ticker (e.g. NVDA)"
                    value={symbolInput}
                    onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        addSymbolChip(symbolInput);
                      }
                    }}
                  />
                  <Button disabled={!symbolInput.trim()} onClick={() => addSymbolChip(symbolInput)}>
                    Add
                  </Button>
                </span>
              ) : null}
            </div>
          </div>

          {previewMode === "split" ? (
            <div className="nt-body-split">
              <textarea
                className="nt-textarea"
                aria-label="Note body"
                placeholder="Write markdown notes… (# Heading, **bold**, *italic*, - list, > quote, [link](https://...))"
                disabled={!canWrite}
                value={draft.body}
                onChange={(e) => setDraft((p) => ({ ...p, body: e.target.value }))}
              />
              <MarkdownView source={draft.body} />
            </div>
          ) : previewMode === "preview" ? (
            <MarkdownView source={draft.body} />
          ) : (
            <textarea
              className="nt-textarea"
              aria-label="Note body"
              placeholder="Write markdown notes… (# Heading, **bold**, *italic*, - list, > quote, [link](https://...))"
              disabled={!canWrite}
              value={draft.body}
              onChange={(e) => setDraft((p) => ({ ...p, body: e.target.value }))}
            />
          )}

          <div className="nt-foot">
            <span>
              {counts.words.toLocaleString("en-GB")} words · {counts.chars.toLocaleString("en-GB")} chars
              {dirty ? " · Unsaved changes" : ""}
            </span>
            <span>
              {loadedDoc && !creatingNew
                ? `v${loadedDoc.version} · Updated ${formatTimestamp(loadedDoc.updatedAt)} by ${loadedDoc.updatedBy}${loadedDoc.archivedAt ? ` · Archived ${formatTimestamp(loadedDoc.archivedAt)}` : ""}`
                : "New note draft"}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
