import { useEffect, useMemo, useState, type FormEvent, type MouseEvent } from "react";
import { errorText } from "@shared/api/errorText";
import { formatTimestamp } from "@shared/format";
import { EmptyState } from "@shared/ui";
import { useBookmarksStore } from "@shell/commandBar/bookmarksStore";
import { execute } from "@shell/commandBar/execute";
import { localHistoryStore, type HistoryStore } from "@shell/commandBar/historyStore";
import { lookupTicker } from "@shell/commandBar/tickerLookup";
import { parseCommand } from "@shell/commands/parse";
import { useFeedbackStore } from "@shell/feedbackStore";
import { useRegistry } from "@shell/registryContext";
import { loadLayout } from "@shell/windows/layoutCommands";
import { PRESETS } from "@shell/windows/presets";
import { selectActiveTicker, useWindowsStore, type OpenMode } from "@shell/windows/windowsStore";
import "./pages.css";

function modeFromEvent(e?: MouseEvent): OpenMode {
  if (e?.altKey) return "split";
  if (e?.shiftKey) return "replace";
  return "tab";
}

/**
 * `GO` launcher page: saved personal bookmarks (launch/delete/save),
 * recent commands from historyStore, and layout presets.
 */
export function GoPage({ historyStore = localHistoryStore }: { historyStore?: HistoryStore }) {
  const registry = useRegistry();
  const bookmarks = useBookmarksStore((s) => s.bookmarks);
  const loading = useBookmarksStore((s) => s.loading);
  const loadBookmarks = useBookmarksStore((s) => s.loadBookmarks);
  const saveBookmark = useBookmarksStore((s) => s.saveBookmark);
  const deleteBookmark = useBookmarksStore((s) => s.deleteBookmark);

  const [name, setName] = useState("");
  const [commandText, setCommandText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void loadBookmarks();
  }, [loadBookmarks]);

  const recent = useMemo(() => {
    const raw = historyStore.load();
    const seen = new Set<string>();
    const out: string[] = [];
    for (let i = raw.length - 1; i >= 0; i--) {
      const cmd = (raw[i] ?? "").trim();
      const key = cmd.toUpperCase();
      if (!cmd || seen.has(key)) continue;
      seen.add(key);
      out.push(cmd);
      if (out.length >= 12) break;
    }
    return out;
  }, [historyStore]);

  const runCommand = (cmd: string, e?: MouseEvent) => {
    const mode = modeFromEvent(e);
    const activeTicker = selectActiveTicker(useWindowsStore.getState());
    void parseCommand(cmd, { registry, activeTicker, lookupTicker }).then((res) => {
      execute(res, { registry, mode, lookupTicker });
    });
  };

  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    const feedback = useFeedbackStore.getState();
    const n = name.trim().toUpperCase();
    const c = commandText.trim();
    if (!n || !c) {
      feedback.error("Enter both a bookmark name and a command.");
      return;
    }
    setSaving(true);
    try {
      const saved = await saveBookmark(n, c);
      feedback.notice(`Bookmark ${saved.name} saved (${saved.commandText})`);
      setName("");
      setCommandText("");
    } catch (err) {
      feedback.error(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async (bookmarkName: string) => {
    const feedback = useFeedbackStore.getState();
    try {
      await deleteBookmark(bookmarkName);
      feedback.notice(`Bookmark ${bookmarkName} deleted`);
    } catch (err) {
      feedback.error(errorText(err));
    }
  };

  return (
    <div className="page" data-testid="go-page">
      <h2 className="page__heading">Go</h2>
      <p className="muted">
        Type <strong>&lt;bookmark&gt;</strong> directly in the command bar, or use{" "}
        <strong>GO SAVE &lt;name&gt;</strong> to bookmark the focused window.
      </p>

      <section data-testid="go-bookmarks">
        <h3 className="page__subheading">Bookmarks</h3>
        <form
          onSubmit={(e) => void onSave(e)}
          style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}
        >
          <input
            type="text"
            className="help__search"
            style={{ flex: "0 0 140px", minWidth: 110 }}
            aria-label="Bookmark name"
            placeholder="Name (e.g. DESK)"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            type="text"
            className="help__search"
            style={{ flex: "1 1 200px" }}
            aria-label="Bookmark command"
            placeholder="Command (e.g. TRADE SIGN)"
            value={commandText}
            onChange={(e) => setCommandText(e.target.value)}
          />
          <button type="submit" className="help__primary" disabled={saving}>
            {saving ? "Saving..." : "Save"}
          </button>
        </form>

        {loading && bookmarks.length === 0 ? (
          <p className="muted">Loading bookmarks...</p>
        ) : bookmarks.length === 0 ? (
          <EmptyState>No saved bookmarks yet. Save one above or type GO SAVE NAME.</EmptyState>
        ) : (
          <div className="help__grid">
            {bookmarks.map((b) => (
              <div key={b.name} className="help__row">
                <div className="help__row-main">
                  <div className="help__row-head">
                    <button
                      type="button"
                      className="help__cmd"
                      title="Click tab · Shift+Click replace · Alt+Click split"
                      onClick={(e) => runCommand(b.commandText, e)}
                    >
                      {b.name}
                    </button>
                    {b.label && <span className="muted">{b.label}</span>}
                  </div>
                  <div className="help__desc">
                    <span>{b.commandText}</span>{" "}
                    <span className="muted">· {formatTimestamp(b.updatedAt)}</span>
                  </div>
                </div>
                <div className="help__row-actions">
                  <button
                    type="button"
                    className="help__docs"
                    aria-label={`Delete bookmark ${b.name}`}
                    onClick={() => void onDelete(b.name)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section data-testid="go-recent">
        <h3 className="page__subheading">Recent commands</h3>
        {recent.length === 0 ? (
          <EmptyState>No recent commands yet.</EmptyState>
        ) : (
          <div className="help__subpages">
            {recent.map((cmd) => (
              <button
                key={cmd}
                type="button"
                className="help__chip"
                title={`Run ${cmd}`}
                onClick={(e) => runCommand(cmd, e)}
              >
                {cmd}
              </button>
            ))}
          </div>
        )}
      </section>

      <section data-testid="go-presets">
        <h3 className="page__subheading">Layout presets</h3>
        <ul className="page__menu">
          {PRESETS.map((p) => (
            <li key={p.name}>
              <button
                type="button"
                className="page__link"
                onClick={() => void loadLayout(p.name, { registry })}
              >
                <span className="page__link-key">{p.name}</span> {p.description}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
