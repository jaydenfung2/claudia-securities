import { ApiError } from "@shared/api/client";
import { errorText } from "@shared/api/errorText";
import type { Registry } from "@shell/commands/registry";
import { useFeedbackStore } from "@shell/feedbackStore";
import { getDockController, isLayoutRecord, LAYOUT_VERSION, type DockController } from "./layout";
import { checkLayoutName, layoutApi, type LayoutApi } from "./layoutApi";
import { applyPreset, findPreset } from "./presets";
import { useWindowsStore, type OpenMode } from "./windowsStore";

export interface LayoutCommandDeps {
  registry: Registry;
  /** Defaults to the server. */
  api?: LayoutApi;
  /** Defaults to the dock's controller. */
  controller?: DockController | null;
  mode?: OpenMode;
}

const NOT_READY = "The window area is not ready yet.";

function fail(message: string): void {
  useFeedbackStore.getState().error(message);
}

function failText(e: unknown): void {
  fail(e instanceof ApiError && e.status === 0 ? "Could not reach layouts on the server." : errorText(e));
}

/** `LAYOUT ...` with the words after LAYOUT. Reports through the feedback line. Never throws. */
export async function runLayoutCommand(args: string[], deps: LayoutCommandDeps): Promise<void> {
  try {
    await run(args, deps);
  } catch (e) {
    failText(e);
  }
}

async function run(args: string[], deps: LayoutCommandDeps): Promise<void> {
  const feedback = useFeedbackStore.getState();
  const first = args[0];
  if (first === undefined) {
    useWindowsStore.getState().openWindow({ content: { kind: "layouts" }, mode: deps.mode });
    return;
  }
  const controller = deps.controller === undefined ? getDockController() : deps.controller;
  const api = deps.api ?? layoutApi;

  switch (first) {
    case "RESET": {
      if (!controller) return fail(NOT_READY);
      controller.reset();
      feedback.notice("Layout reset. All windows closed.");
      return;
    }
    case "SAVE": {
      if (args.length !== 2) return fail("LAYOUT SAVE takes one name, e.g. LAYOUT SAVE MYDESK.");
      const check = checkLayoutName(args[1] ?? "");
      if (!check.ok) return fail(check.message);
      if (!controller) return fail(NOT_READY);
      await api.put(check.name, controller.capture());
      feedback.notice(`Layout ${check.name} saved`);
      return;
    }
    case "DELETE": {
      if (args.length !== 2) return fail("LAYOUT DELETE takes one name, e.g. LAYOUT DELETE MYDESK.");
      const check = checkLayoutName(args[1] ?? "");
      if (!check.ok) return fail(check.message);
      if (await api.remove(check.name)) {
        feedback.notice(`Layout ${check.name} deleted`);
      } else if (findPreset(check.name)) {
        fail(`${check.name} is a preset and cannot be deleted.`);
      } else {
        fail(`No layout called ${check.name}. Type LAYOUT for the list.`);
      }
      return;
    }
  }
  if (args.length > 1) return fail("LAYOUT takes one name. Type LAYOUT for the list.");
  await loadLayout(first, { ...deps, api, controller });
}

/** Loads a person's own layout, else the preset of that name. Replaces the current windows. */
export async function loadLayout(raw: string, deps: LayoutCommandDeps): Promise<void> {
  const feedback = useFeedbackStore.getState();
  const controller = deps.controller === undefined ? getDockController() : deps.controller;
  const api = deps.api ?? layoutApi;
  const name = raw.toUpperCase();
  const check = checkLayoutName(name);
  let unreachable = false;

  if (check.ok) {
    let stored = null;
    try {
      stored = await api.get(check.name);
    } catch {
      unreachable = true;
    }
    if (stored) {
      if (stored.version !== LAYOUT_VERSION || !isLayoutRecord(stored.body)) {
        return fail(`Layout ${check.name} was saved by a different version and cannot be loaded.`);
      }
      if (!controller) return fail(NOT_READY);
      try {
        controller.apply(stored.body);
      } catch {
        return fail(`Layout ${check.name} could not be loaded.`);
      }
      feedback.notice(`Layout ${check.name} loaded`);
      return;
    }
  }

  const preset = findPreset(name);
  if (preset) {
    if (!controller) return fail(NOT_READY);
    const result = applyPreset(preset, deps.registry, controller);
    if (result.opened === 0) return fail(`Layout ${preset.name} has no windows here yet.`);
    feedback.notice(
      result.skipped.length > 0
        ? `Layout ${preset.name} loaded. Left out ${result.skipped.join(", ")} (not available yet)`
        : `Layout ${preset.name} loaded`,
    );
    return;
  }
  if (unreachable) return fail("Could not reach your saved layouts.");
  fail(`No layout called ${name}. Type LAYOUT for the list.`);
}
