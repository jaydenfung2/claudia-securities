import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { parseCommand } from "@shell/commands/parse";
import { useRegistry } from "@shell/registryContext";
import { useFeedbackStore } from "@shell/feedbackStore";
import { selectActiveTicker, useWindowsStore, type OpenMode } from "@shell/windows/windowsStore";
import { useBookmarksStore } from "./bookmarksStore";
import { execute } from "./execute";
import { localHistoryStore, pushHistory, type HistoryStore } from "./historyStore";
import { accept, mergeSuggestions, suggest, tickerPrefixOf, type Suggestion } from "./suggest";
import { lookupTicker as defaultLookup, suggestTickers as defaultSuggestTickers } from "./tickerLookup";
import "./commandBar.css";

export interface CommandBarProps {
  historyStore?: HistoryStore;
  lookupTicker?: (word: string) => Promise<string | null>;
  suggestTickers?: typeof defaultSuggestTickers;
  /** Used by LOGOUT. Defaults to window.location.assign. */
  navigate?: (url: string) => void;
}

const TICKER_DEBOUNCE_MS = 250;
const MAX_SUGGESTIONS = 8;

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

function hasActiveDialog(): boolean {
  return document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]') !== null;
}

/** Score a history command against a fuzzy query (higher is better, null means no match). */
function fuzzyScore(candidate: string, query: string): number | null {
  const c = candidate.toLowerCase();
  const q = query.trim().toLowerCase();
  if (q === "") return 1;
  if (c === q) return 1000;
  if (c.startsWith(q)) return 500 - (c.length - q.length);
  const subIdx = c.indexOf(q);
  if (subIdx >= 0) return 300 - subIdx - (c.length - q.length) * 0.1;
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let i = 0; i < c.length && qi < q.length; i++) {
    if (c[i] === q[qi]) {
      streak++;
      score += 5 + streak * 2;
      qi++;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score : null;
}

function fuzzyHistoryMatches(entries: string[], query: string, limit: number): Suggestion[] {
  const seen = new Set<string>();
  const scored: { cmd: string; score: number; recency: number }[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const cmd = entries[i] ?? "";
    const key = cmd.toUpperCase();
    if (!cmd || seen.has(key)) continue;
    seen.add(key);
    const s = fuzzyScore(cmd, query);
    if (s !== null) scored.push({ cmd, score: s, recency: entries.length - 1 - i });
  }
  scored.sort((a, b) => b.score - a.score || a.recency - b.recency);
  return scored.slice(0, limit).map((item) => ({
    insert: item.cmd,
    label: item.cmd,
    detail: "history",
  }));
}

export function CommandBar({
  historyStore = localHistoryStore,
  lookupTicker = defaultLookup,
  suggestTickers = defaultSuggestTickers,
  navigate,
}: CommandBarProps) {
  const registry = useRegistry();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const history = useRef<string[] | null>(null);
  const [browse, setBrowse] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [fuzzyMode, setFuzzyMode] = useState(false);
  const [tickerHits, setTickerHits] = useState<{ prefix: string; items: Suggestion[] }>({ prefix: "", items: [] });
  const feedback = useFeedbackStore();
  // Subscribe so GO suggestions and aliases react to bookmark changes.
  useBookmarksStore((s) => s.bookmarks);

  if (history.current === null) history.current = historyStore.load();

  // Global focus shortcuts: Ctrl/Cmd+K, '/', Ctrl+R (fuzzy history), and typing a letter outside an input.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const ctrlOrMeta = e.ctrlKey || e.metaKey;
      if (ctrlOrMeta && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setFuzzyMode(false);
        setSelectedIdx(null);
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "r") {
        if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
        e.preventDefault();
        setFuzzyMode((prev) => !prev);
        setBrowse(null);
        setSelectedIdx(0);
        inputRef.current?.focus();
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === "/" && !isTypingTarget(e.target)) {
        e.preventDefault();
        setFuzzyMode(false);
        setSelectedIdx(null);
        inputRef.current?.focus();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!/^[a-zA-Z]$/.test(e.key) || isTypingTarget(e.target)) return;
      e.preventDefault();
      setText((t) => t + e.key);
      setBrowse(null);
      setSelectedIdx(null);
      setFuzzyMode(false);
      inputRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const baseSuggestions = useMemo(() => (fuzzyMode ? [] : suggest(text, registry)), [fuzzyMode, text, registry]);
  const prefix = fuzzyMode ? null : tickerPrefixOf(text, registry);

  // Debounced (250 ms) ticker suggestions from /api/securities/search.
  useEffect(() => {
    if (prefix === null) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void suggestTickers(prefix).then((hits) => {
        if (cancelled) return;
        const head = text.slice(0, text.length - prefix.length);
        setTickerHits({
          prefix,
          items: hits.map((h) => ({
            insert: `${head}${h.symbol}`,
            label: h.symbol,
            detail: h.exchange ? `${h.name} (${h.exchange})` : h.name,
          })),
        });
      });
    }, TICKER_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [prefix, text, suggestTickers]);

  const suggestions = useMemo(() => {
    if (fuzzyMode) {
      return fuzzyHistoryMatches(history.current ?? [], text, MAX_SUGGESTIONS);
    }
    const extra = prefix !== null && tickerHits.prefix === prefix ? tickerHits.items : [];
    // Commands, then tickers, then sub-pages (doc 02).
    const firstWord = text.trim().split(/\s+/).length === 1;
    return mergeSuggestions(baseSuggestions, extra, firstWord, MAX_SUGGESTIONS);
  }, [fuzzyMode, baseSuggestions, tickerHits, prefix, text]);

  const showSuggestions = focused && (fuzzyMode || browse === null) && suggestions.length > 0;
  const highlightedIdx = selectedIdx !== null && selectedIdx < suggestions.length ? selectedIdx : 0;

  async function run(mode: OpenMode, overrideInput?: string) {
    const input = (overrideInput ?? text).trim();
    setText("");
    setBrowse(null);
    setSelectedIdx(null);
    setFuzzyMode(false);
    if (input === "") return;
    history.current = pushHistory(history.current ?? [], input);
    historyStore.save(history.current);
    useFeedbackStore.getState().clear();
    const ws = useWindowsStore.getState();
    const personalAliases = useBookmarksStore.getState().aliasMap();
    const result = await parseCommand(input, {
      registry,
      activeTicker: selectActiveTicker(ws),
      lookupTicker,
      personalAliases,
    });
    execute(result, { registry, navigate, mode, lookupTicker });
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const list = history.current ?? [];
    if (e.key === "Enter") {
      e.preventDefault();
      const mode: OpenMode = e.altKey ? "split" : e.shiftKey ? "replace" : "tab";
      if (fuzzyMode) {
        const chosen = suggestions[highlightedIdx];
        void run(mode, chosen ? chosen.insert : text);
        return;
      }
      if (showSuggestions && selectedIdx !== null && suggestions[selectedIdx]) {
        setText(accept(suggestions[selectedIdx]));
        setSelectedIdx(null);
        setBrowse(null);
        return;
      }
      // Enter opens a tab, Shift+Enter replaces the focused window, Alt+Enter splits.
      void run(mode);
    } else if (e.key === "Tab") {
      const target = showSuggestions ? (suggestions[highlightedIdx] ?? suggestions[0]) : undefined;
      if (target && !e.shiftKey) {
        e.preventDefault();
        setText(fuzzyMode ? target.insert : accept(target));
        setFuzzyMode(false);
        setBrowse(null);
        setSelectedIdx(null);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (fuzzyMode) {
        setFuzzyMode(false);
        setSelectedIdx(null);
      } else if (text !== "") {
        setText("");
        setBrowse(null);
        setSelectedIdx(null);
      } else if (!hasActiveDialog()) {
        const { focusedId, closeWindow } = useWindowsStore.getState();
        if (focusedId) closeWindow(focusedId);
      }
    } else if (e.key === "ArrowDown") {
      if (showSuggestions) {
        e.preventDefault();
        setSelectedIdx((prev) => (prev === null ? 0 : Math.min(suggestions.length - 1, prev + 1)));
        return;
      }
      if (browse !== null) {
        e.preventDefault();
        const idx = browse + 1;
        if (idx >= list.length) {
          setBrowse(null);
          setText("");
        } else {
          setBrowse(idx);
          setText(list[idx] ?? "");
        }
      }
    } else if (e.key === "ArrowUp") {
      if (showSuggestions) {
        e.preventDefault();
        if (fuzzyMode) {
          setSelectedIdx((prev) => (prev === null ? 0 : Math.max(0, prev - 1)));
        } else {
          setSelectedIdx((prev) => (prev === null ? suggestions.length - 1 : prev === 0 ? null : prev - 1));
        }
        return;
      }
      if (text === "" || browse !== null) {
        e.preventDefault();
        if (list.length === 0) return;
        const idx = browse === null ? list.length - 1 : Math.max(0, browse - 1);
        setBrowse(idx);
        setText(list[idx] ?? "");
      }
    }
  }

  const activeOptionId = showSuggestions ? `cmdbar-opt-${highlightedIdx}` : undefined;

  return (
    <div className="cmdbar">
      <div className="cmdbar__row">
        <span
          className={fuzzyMode ? "cmdbar__prompt cmdbar__prompt--fuzzy" : "cmdbar__prompt"}
          aria-hidden="true"
        >
          {fuzzyMode ? "hist>" : ">"}
        </span>
        <input
          ref={inputRef}
          className="cmdbar__input"
          aria-label="Command"
          role="combobox"
          aria-expanded={showSuggestions}
          aria-controls="cmdbar-suggestions"
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={fuzzyMode ? "Search command history (Esc to cancel)" : "Type a command, e.g. HELP (Ctrl+K, /, Ctrl+R)"}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setBrowse(null);
            setSelectedIdx(fuzzyMode ? 0 : null);
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setSelectedIdx(null);
          }}
        />
        <div className={`cmdbar__feedback cmdbar__feedback--${feedback.kind}`} role="status" aria-live="polite">
          {feedback.message}
        </div>
      </div>
      {showSuggestions && (
        <ul
          className="cmdbar__suggestions"
          id="cmdbar-suggestions"
          role="listbox"
          aria-label={fuzzyMode ? "History search" : "Suggestions"}
        >
          {suggestions.map((s, i) => {
            const active = i === highlightedIdx;
            return (
              <li
                key={`${fuzzyMode ? "h" : "s"}:${s.insert}`}
                id={`cmdbar-opt-${i}`}
                role="option"
                aria-selected={active}
                className={
                  active
                    ? "cmdbar__suggestion cmdbar__suggestion--top cmdbar__suggestion--active"
                    : "cmdbar__suggestion"
                }
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (fuzzyMode) {
                    setText(s.insert);
                    setFuzzyMode(false);
                    setSelectedIdx(null);
                  } else {
                    setText(accept(s));
                    setSelectedIdx(null);
                  }
                  inputRef.current?.focus();
                }}
              >
                <span className="cmdbar__suggestion-label">{s.label}</span>
                <span className="cmdbar__suggestion-detail muted">{s.detail}</span>
                {active && <span className="cmdbar__suggestion-key muted">{fuzzyMode ? "Enter" : "Tab"}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
