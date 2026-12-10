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
  return (
    <>
      <CommandBar {...props} />
      <Dock />
      <StatusLine />
    </>
  );
}
