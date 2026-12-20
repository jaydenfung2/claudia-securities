import { EmptyState } from "@shared/ui";
import { useRegistry } from "@shell/registryContext";
import { useWindowsStore } from "@shell/windows/windowsStore";
import "./pages.css";

/** Sub-page list for a feature. Choosing one opens it in the same window. */
export function MenuPage({ windowId, command }: { windowId: string; command: string | null }) {
  const manifest = useRegistry().resolve(command ?? "");
  const navigate = useWindowsStore((s) => s.navigate);
  if (!command) return <EmptyState>Terminal menu loading.</EmptyState>;
  if (!manifest) return <EmptyState>{command} is not available.</EmptyState>;
  return (
    <div className="page" data-testid="menu-page">
      <h2 className="page__heading">
        {manifest.command} <span className="muted">pages</span>
      </h2>
      <ul className="page__menu">
        {Object.entries(manifest.subpages).map(([key, def]) => (
          <li key={key}>
            <button
              type="button"
              className="page__link"
              onClick={() =>
                navigate(windowId, { kind: "open", command: manifest.command, subpage: key, options: {} })
              }
            >
              <span className="page__link-key">{key === "" ? "(default)" : key}</span> {def.title}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
