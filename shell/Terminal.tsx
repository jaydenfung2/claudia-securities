import { useEffect } from "react";
import { openExternalUrl } from "@shared/platform";
import { CommandBar, type CommandBarProps } from "./commandBar/CommandBar";
import { StatusLine } from "./StatusLine";
import { Dock } from "./windows/Dock";
import { useGlobalKeys } from "./windows/shortcuts";
import { useUrlSync } from "./urlSync";
import { useRegistry } from "./registryContext";

/** The signed-in terminal: command bar, tiling windows, status line. */
export function Terminal(props: CommandBarProps) {
  const registry = useRegistry();
  useGlobalKeys(registry);
  useUrlSync(registry);

  // Tauri webviews block target="_blank" popups; route external http(s) links to the system browser.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute("href") ?? "";
      if (!/^https?:\/\//i.test(href)) return;
      if (anchor.origin === window.location.origin) return;
      e.preventDefault();
      void openExternalUrl(href);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return (
    <>
      <CommandBar {...props} />
      <Dock />
      <StatusLine />
    </>
  );
}
