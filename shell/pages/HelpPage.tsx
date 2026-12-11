import type { FeatureGroup, FeatureManifest } from "@shared/feature/defineFeature";
import { EmptyState } from "@shared/ui";
import { SHELL_COMMAND_HELP } from "@shell/commandBar/suggest";
import { HELP_KEYS_TOPIC, isReserved, RESERVED_WORDS } from "@shell/commands/reserved";
import { detectPlatform, keyNames, type KeyNames } from "@shell/platform";
import { useRegistry } from "@shell/registryContext";
import "./pages.css";

const GROUPS: { key: FeatureGroup; title: string }[] = [
  { key: "analytics", title: "Analytics" },
  { key: "operations", title: "Operations" },
  { key: "reference", title: "Reference" },
];

/** Key rows for the platform. Alt and Ctrl are named as the computer names them. */
export function keyRows({ alt, ctrl }: KeyNames): [string, string][] {
  return [
    ["Any letter", "Focuses the command bar"],
    ["Enter", "Runs the command in a new window"],
    ["Shift+Enter", "Runs the command in the focused window, replacing it"],
    [`${alt}+Enter`, "Runs the command as a new tab in the focused window"],
    ["Tab", "Accepts the suggestion"],
    ["Up, Down", "Command history when the bar is empty"],
    ["Esc", "Clears the bar, or closes the focused window"],
    [`${ctrl}+1 to 9`, "Focuses window 1 to 9"],
    [`${ctrl}+Left, ${ctrl}+Right`, "Previous and next sub-page tab"],
    ["F1", "Help for the focused window"],
    [`${alt}+Arrow`, "Focuses the window to the left, right, above or below"],
    [`${alt}+Shift+Arrow`, "Moves the focused window to that side"],
    [`${alt}+= and ${alt}+−`, "Grows or shrinks the focused window"],
    [`${alt}+M`, "Maximises or restores the focused window"],
    [`${alt}+F`, "Floats the focused window, or docks it again"],
    [`${alt}+[ and ${alt}+]`, "Previous and next tab in the focused group"],
    ["Drag a title bar", "Moves the window, or stacks it as a tab"],
    ["Double-click a title bar", "Maximises or restores the window"],
    ["Drag a divider", "Resizes the windows either side of it"],
  ];
}

function KeysSection() {
  const platform = detectPlatform();
  const rows = keyRows(keyNames(platform));
  return (
    <section data-testid="help-keys">
      <h3 className="page__subheading">Keys</h3>
      <dl className="page__list">
        {rows.map(([k, v]) => (
          <div key={k} className="page__item">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="muted">
        On a Mac, use Control, not Command, for the Ctrl keys. Option is the Mac&apos;s Alt key. Control with Left or
        Right also switches desktops on a Mac unless turned off in System Settings, Keyboard, Keyboard Shortcuts,
        Mission Control.
      </p>
    </section>
  );
}

const TICKER_TEXT = {
  none: "Takes no ticker.",
  optional: "Ticker is optional. Without one it uses the active ticker, or shows the whole book.",
  required: "Needs a ticker.",
} as const;

export function HelpPage({ command }: { command: string | null }) {
  return command === null ? <HelpAll /> : <HelpOne command={command} />;
}

function HelpAll() {
  const registry = useRegistry();
  const all = registry.list();
  return (
    <div className="page" data-testid="help-all">
      <h2 className="page__heading">Commands</h2>
      {all.length === 0 ? (
        <EmptyState>No features yet. Features are added from briefs in features/.</EmptyState>
      ) : (
        GROUPS.map(({ key, title }) => {
          const items = all.filter((m) => m.group === key);
          if (items.length === 0) return null;
          return (
            <section key={key}>
              <h3 className="page__subheading">{title}</h3>
              <dl className="page__list">
                {items.map((m) => (
                  <div key={m.command} className="page__item">
                    <dt>
                      {m.command}
                      {m.aliases.length > 0 && <span className="muted"> ({m.aliases.join(", ")})</span>}
                    </dt>
                    <dd>
                      {m.title}. {m.description}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })
      )}
      <section>
        <h3 className="page__subheading">Shell commands</h3>
        <dl className="page__list">
          {RESERVED_WORDS.map((w) => (
            <div key={w} className="page__item">
              <dt>{w}</dt>
              <dd>{SHELL_COMMAND_HELP[w]}</dd>
            </div>
          ))}
        </dl>
      </section>
      <KeysSection />
    </div>
  );
}

function HelpOne({ command }: { command: string }) {
  if (command.toUpperCase() === HELP_KEYS_TOPIC) {
    return (
      <div className="page">
        <KeysSection />
      </div>
    );
  }
  const registry = useRegistry();
  const manifest = registry.resolve(command);
  if (manifest) return <ManifestHelp manifest={manifest} />;
  if (isReserved(command)) {
    const word = command.toUpperCase() as (typeof RESERVED_WORDS)[number];
    return (
      <div className="page">
        <h2 className="page__heading">{word}</h2>
        <p>{SHELL_COMMAND_HELP[word]}</p>
      </div>
    );
  }
  return (
    <div className="page">
      <EmptyState>Unknown command {command}. Type HELP for the list.</EmptyState>
    </div>
  );
}

function ManifestHelp({ manifest: m }: { manifest: FeatureManifest }) {
  const subpages = Object.entries(m.subpages);
  const options = Object.entries(m.options);
  return (
    <div className="page" data-testid="help-one">
      <h2 className="page__heading">
        {m.command} <span className="muted">{m.title}</span>
      </h2>
      <p>{m.description}</p>
      {m.aliases.length > 0 && <p className="muted">Aliases: {m.aliases.join(", ")}</p>}
      <h3 className="page__subheading">Ticker</h3>
      <p>{TICKER_TEXT[m.ticker]}</p>
      <h3 className="page__subheading">Sub-pages</h3>
      <dl className="page__list">
        {subpages.map(([key, def]) => (
          <div key={key} className="page__item">
            <dt>{key === "" ? "(default)" : key}</dt>
            <dd>{def.title}</dd>
          </div>
        ))}
      </dl>
      <h3 className="page__subheading">Options</h3>
      {options.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <dl className="page__list">
          {options.map(([name, type]) => (
            <div key={name} className="page__item">
              <dt>{name}=</dt>
              <dd>{type}</dd>
            </div>
          ))}
        </dl>
      )}
      <h3 className="page__subheading">Examples</h3>
      {m.examples.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <ul className="page__examples">
          {m.examples.map((ex) => (
            <li key={ex}>{ex}</li>
          ))}
        </ul>
      )}
      {m.minRole !== "view" && <p className="muted">Needs role {m.minRole}.</p>}
    </div>
  );
}
