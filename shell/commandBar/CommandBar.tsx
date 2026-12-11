import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { parseCommand } from "@shell/commands/parse";
import { useRegistry } from "@shell/registryContext";
import { useFeedbackStore } from "@shell/feedbackStore";
import { selectActiveTicker, useWindowsStore, type OpenMode } from "@shell/windows/windowsStore";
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
  const [tickerHits, setTickerHits] = useState<{ prefix: string; items: Suggestion[] }>({ prefix: "", items: [] });
  const feedback = useFeedbackStore();

  if (history.current === null) history.current = historyStore.load();

  // Any letter typed while focus is outside an input goes to the bar.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!/^[a-zA-Z]$/.test(e.key) || isTypingTarget(e.target)) return;
      e.preventDefault();
      setText((t) => t + e.key);
      setBrowse(null);
      inputRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const baseSuggestions = useMemo(() => suggest(text, registry), [text, registry]);
  const prefix = tickerPrefixOf(text, registry);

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
    const extra = prefix !== null && tickerHits.prefix === prefix ? tickerHits.items : [];
    // Commands, then tickers, then sub-pages (doc 02).
    const firstWord = text.trim().split(/\s+/).length === 1;
    return mergeSuggestions(baseSuggestions, extra, firstWord, MAX_SUGGESTIONS);
  }, [baseSuggestions, tickerHits, prefix, text]);

  const showSuggestions = focused && browse === null && suggestions.length > 0;

  async function run(mode: OpenMode) {
    const input = text.trim();
    setText("");
    setBrowse(null);
    if (input === "") return;
    history.current = pushHistory(history.current ?? [], input);
    historyStore.save(history.current);
    useFeedbackStore.getState().clear();
    const ws = useWindowsStore.getState();
    const result = await parseCommand(input, { registry, activeTicker: selectActiveTicker(ws), lookupTicker });
    execute(result, { registry, navigate, mode });
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const list = history.current ?? [];
    if (e.key === "Enter") {
      e.preventDefault();
      // Enter splits, Shift+Enter replaces the focused window, Alt+Enter opens a tab.
      void run(e.altKey ? "tab" : e.shiftKey ? "replace" : "split");
    } else if (e.key === "Tab") {
      const top = suggestions[0];
      if (top && !e.shiftKey) {
        e.preventDefault();
        setText(accept(top));
        setBrowse(null);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (text !== "") {
        setText("");
        setBrowse(null);
      } else {
        const { focusedId, closeWindow } = useWindowsStore.getState();
        if (focusedId) closeWindow(focusedId);
      }
    } else if (e.key === "ArrowUp" && (text === "" || browse !== null)) {
      e.preventDefault();
      if (list.length === 0) return;
      const idx = browse === null ? list.length - 1 : Math.max(0, browse - 1);
      setBrowse(idx);
      setText(list[idx] ?? "");
    } else if (e.key === "ArrowDown" && browse !== null) {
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
  }

  return (
    <div className="cmdbar">
      <div className="cmdbar__row">
        <span className="cmdbar__prompt" aria-hidden="true">&gt;</span>
        <input
          ref={inputRef}
          className="cmdbar__input"
          aria-label="Command"
          role="combobox"
          aria-expanded={showSuggestions}
          aria-controls="cmdbar-suggestions"
          aria-autocomplete="list"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="Type a command, e.g. HELP"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setBrowse(null);
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
        <div className={`cmdbar__feedback cmdbar__feedback--${feedback.kind}`} role="status" aria-live="polite">
          {feedback.message}
        </div>
      </div>
      {showSuggestions && (
        <ul className="cmdbar__suggestions" id="cmdbar-suggestions" role="listbox">
          {suggestions.map((s, i) => (
            <li
              key={s.insert}
              role="option"
              aria-selected={i === 0}
              className={i === 0 ? "cmdbar__suggestion cmdbar__suggestion--top" : "cmdbar__suggestion"}
              onMouseDown={(e) => {
                e.preventDefault();
                setText(accept(s));
                inputRef.current?.focus();
              }}
            >
              <span className="cmdbar__suggestion-label">{s.label}</span>
              <span className="cmdbar__suggestion-detail muted">{s.detail}</span>
              {i === 0 && <span className="cmdbar__suggestion-key muted">Tab</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
