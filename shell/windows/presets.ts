import type { Registry } from "@shell/commands/registry";
import type { DockController } from "./layout";
import { selectActiveTicker, useWindowsStore } from "./windowsStore";

/** One window of a preset. A sub-page the command does not have falls back, or the window is skipped. */
export interface PresetWindow {
  command: string;
  /** "" is the command's default page. */
  subpage: string;
  /** Used when `subpage` does not exist yet. Leave out to skip the window instead. */
  fallbackSubpage?: string;
}

/** A preset is a small tree: splits side by side (row) or one above the other (column), and tab stacks. */
export type PresetNode =
  | { split: "row" | "column"; weights: number[]; children: PresetNode[] }
  | { stack: PresetWindow[] };

export interface Preset {
  name: string;
  description: string;
  root: PresetNode;
}

export const PRESETS: readonly Preset[] = [
  {
    name: "BOOK",
    description: "PORT on the left (two thirds), TRADE on the right",
    root: {
      split: "row",
      weights: [2, 1],
      children: [{ stack: [{ command: "PORT", subpage: "" }] }, { stack: [{ command: "TRADE", subpage: "" }] }],
    },
  },
  {
    name: "REF",
    description: "SEC on the left, SEC DES and SEC PRICE as tabs on the right",
    root: {
      split: "row",
      weights: [1, 1],
      children: [
        { stack: [{ command: "SEC", subpage: "" }] },
        {
          stack: [
            { command: "SEC", subpage: "DES", fallbackSubpage: "" },
            { command: "SEC", subpage: "PRICE" },
          ],
        },
      ],
    },
  },
  {
    name: "RESEARCH",
    description: "SEC DES and GP on the left, DCF and THESIS tabbed on the right",
    root: {
      split: "row",
      weights: [1, 1],
      children: [
        {
          stack: [
            { command: "SEC", subpage: "DES", fallbackSubpage: "" },
            { command: "SEC", subpage: "GP" },
          ],
        },
        {
          stack: [
            { command: "DCF", subpage: "" },
            { command: "THESIS", subpage: "" },
            { command: "ERN", subpage: "" },
            { command: "OWN", subpage: "" },
          ],
        },
      ],
    },
  },
  {
    name: "PMDESK",
    description: "PORT and RISK on the left, ATTR, MON and TRADE SIGN tabbed on the right",
    root: {
      split: "row",
      weights: [3, 2],
      children: [
        {
          stack: [
            { command: "PORT", subpage: "" },
            { command: "RISK", subpage: "" },
          ],
        },
        {
          stack: [
            { command: "ATTR", subpage: "" },
            { command: "MON", subpage: "" },
            { command: "TRADE", subpage: "SIGN" },
          ],
        },
      ],
    },
  },
  {
    name: "FXDESK",
    description: "FX and FX RATES on the left, MACRO on the right",
    root: {
      split: "row",
      weights: [3, 2],
      children: [
        {
          stack: [
            { command: "FX", subpage: "" },
            { command: "FX", subpage: "RATES" },
          ],
        },
        { stack: [{ command: "MACRO", subpage: "" }] },
      ],
    },
  },
  {
    name: "RISKHEDGE",
    description: "RISK on the left, HEDGE and REBAL tabbed on the right",
    root: {
      split: "row",
      weights: [1, 1],
      children: [
        { stack: [{ command: "RISK", subpage: "" }] },
        {
          stack: [
            { command: "HEDGE", subpage: "" },
            { command: "REBAL", subpage: "" },
          ],
        },
      ],
    },
  },
  {
    name: "OPTIONS",
    description: "OPTS chain on the left, SEC GP and HEDGE tabbed on the right",
    root: {
      split: "row",
      weights: [3, 2],
      children: [
        { stack: [{ command: "OPTS", subpage: "" }] },
        {
          stack: [
            { command: "SEC", subpage: "GP" },
            { command: "HEDGE", subpage: "" },
          ],
        },
      ],
    },
  },
  {
    name: "MACROPOLY",
    description: "MACRO on the left, POLY and NEWS tabbed on the right",
    root: {
      split: "row",
      weights: [1, 1],
      children: [
        { stack: [{ command: "MACRO", subpage: "" }] },
        {
          stack: [
            { command: "POLY", subpage: "" },
            { command: "NEWS", subpage: "" },
          ],
        },
      ],
    },
  },
  {
    name: "CALENDAR",
    description: "CAL on the left, MON and NEWS tabbed on the right",
    root: {
      split: "row",
      weights: [3, 2],
      children: [
        { stack: [{ command: "CAL", subpage: "" }] },
        {
          stack: [
            { command: "MON", subpage: "" },
            { command: "NEWS", subpage: "" },
          ],
        },
      ],
    },
  },
];

export function findPreset(name: string): Preset | undefined {
  return PRESETS.find((p) => p.name === name.toUpperCase());
}

export interface PresetResult {
  opened: number;
  /** Windows left out because their command or sub-page is not in the registry. */
  skipped: string[];
}

function resolveWindow(w: PresetWindow, registry: Registry) {
  const m = registry.resolve(w.command);
  if (!m) return null;
  const has = (sub: string) => Object.hasOwn(m.subpages, sub);
  const subpage = has(w.subpage) ? w.subpage : w.fallbackSubpage !== undefined && has(w.fallbackSubpage) ? w.fallbackSubpage : null;
  return subpage === null ? null : { manifest: m, subpage };
}

const label = (w: PresetWindow) => [w.command, w.subpage].filter(Boolean).join(" ");

/**
 * Replaces all windows with the preset. Windows open through the store (split
 * beside the previous one, or as a tab for a stack), then the top-level split
 * is sized to its weights when that is possible. Commands the registry lacks
 * are skipped.
 */
export function applyPreset(preset: Preset, registry: Registry, controller: DockController): PresetResult {
  controller.reset();
  const result: PresetResult = { opened: 0, skipped: [] };
  const store = useWindowsStore;

  const place = (node: PresetNode): string | null => {
    if ("stack" in node) {
      let firstId: string | null = null;
      for (const w of node.stack) {
        const r = resolveWindow(w, registry);
        if (!r) {
          result.skipped.push(label(w));
          continue;
        }
        const takesTicker = r.manifest.ticker !== "none";
        const id = store.getState().openWindow({
          content: { kind: "open", command: r.manifest.command, subpage: r.subpage, options: {} },
          ticker: takesTicker ? selectActiveTicker(store.getState()) : null,
          takesTicker,
          mode: firstId ? "tab" : "split",
        });
        result.opened++;
        firstId ??= id;
      }
      return firstId;
    }
    let firstId: string | null = null;
    for (const child of node.children) {
      if (firstId) store.getState().focusWindow(firstId);
      const id = place(child);
      firstId ??= id;
    }
    return firstId;
  };

  const firstId = place(preset.root);
  if (firstId && result.skipped.length === 0 && "split" in preset.root) sizeTopLevel(controller, preset.root.weights);
  if (firstId) store.getState().focusWindow(firstId);
  return result;
}

interface BranchLike {
  type?: unknown;
  data?: unknown;
  size?: unknown;
}

/** Sets the sizes of the dock's top-level split to the weights. Quietly does nothing when the shape differs. */
function sizeTopLevel(controller: DockController, weights: number[]): void {
  try {
    const record = controller.capture();
    const root = (record.dock as { grid?: { root?: BranchLike } } | null)?.grid?.root;
    if (!root || root.type !== "branch" || !Array.isArray(root.data) || root.data.length !== weights.length) return;
    const children = root.data as BranchLike[];
    const total = children.reduce((sum, c) => sum + (typeof c.size === "number" ? c.size : 0), 0);
    const weightSum = weights.reduce((a, b) => a + b, 0);
    if (total <= 0 || weightSum <= 0) return;
    children.forEach((c, i) => {
      c.size = Math.round((total * (weights[i] ?? 0)) / weightSum);
    });
    controller.apply(record);
  } catch {
    // sizing is a nicety: the windows are already open
  }
}
