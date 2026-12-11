import { formatTimestamp } from "@shared/format";
import { useEffect, useState } from "react";
import { EmptyState, ErrorState, LoadingRows } from "@shared/ui";
import { useRegistry } from "@shell/registryContext";
import { CURRENT_LAYOUT, layoutApi, type LayoutApi, type LayoutSummary } from "@shell/windows/layoutApi";
import { loadLayout } from "@shell/windows/layoutCommands";
import { PRESETS } from "@shell/windows/presets";
import "./pages.css";

type State =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ok"; layouts: LayoutSummary[] };

/** The person's saved layouts and the presets. Click one to load it, replacing the current windows. */
export function LayoutsPage({ api = layoutApi }: { api?: LayoutApi }) {
  const registry = useRegistry();
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    api.list().then(
      (all) => {
        if (!cancelled) setState({ status: "ok", layouts: all.filter((l) => l.name !== CURRENT_LAYOUT) });
      },
      () => {
        if (!cancelled) setState({ status: "error" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, attempt]);

  const load = (name: string) => void loadLayout(name, { registry, api });

  let mine;
  if (state.status === "loading") mine = <LoadingRows rows={3} />;
  else if (state.status === "error") {
    mine = <ErrorState message="Could not load your saved layouts." onRetry={() => setAttempt((n) => n + 1)} />;
  } else if (state.layouts.length === 0) {
    mine = <EmptyState>No saved layouts yet. Type LAYOUT SAVE name to keep the current windows.</EmptyState>;
  } else {
    mine = (
      <ul className="page__menu">
        {state.layouts.map((l) => (
          <li key={l.name}>
            <button type="button" className="page__link" onClick={() => load(l.name)}>
              <span className="page__link-key">{l.name}</span> saved {formatTimestamp(l.updatedAt)}
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="page" data-testid="layouts-page">
      <h2 className="page__heading">Layouts</h2>
      <p className="muted">Click a layout, or type LAYOUT name. Loading replaces the current windows.</p>
      <h3 className="page__subheading">Yours</h3>
      {mine}
      <h3 className="page__subheading">Presets</h3>
      <ul className="page__menu">
        {PRESETS.map((p) => (
          <li key={p.name}>
            <button type="button" className="page__link" onClick={() => load(p.name)}>
              <span className="page__link-key">{p.name}</span> {p.description}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
