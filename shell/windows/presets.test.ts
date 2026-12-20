import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineFeature } from "@shared/feature/defineFeature";
import { buildRegistry } from "@shell/commands/registry";
import { fixture } from "@shell/commands/fixtures";
import type { DockController, LayoutRecord } from "./layout";
import { applyPreset, findPreset, PRESETS } from "./presets";
import { takePlacement, useWindowsStore } from "./windowsStore";

const page = () => Promise.resolve({ default: () => null });
const reg = (...manifests: ReturnType<typeof defineFeature>[]) =>
  buildRegistry(manifests.map((manifest) => ({ manifest }))).registry;

const port = fixture({ command: "PORT", group: "reference" });
const trade = fixture({ command: "TRADE", group: "operations" });
const secBase = { command: "SEC", group: "reference" as const };
const secNoDes = fixture({ ...secBase, subpages: { "": { title: "List", page }, PRICE: { title: "Price", page } } });
const secDes = fixture({
  ...secBase,
  subpages: { "": { title: "List", page }, DES: { title: "Description", page }, PRICE: { title: "Price", page } },
});

function controller(dock?: unknown): DockController & { apply: ReturnType<typeof vi.fn>; reset: ReturnType<typeof vi.fn> } {
  const record = (): LayoutRecord => ({
    version: 1,
    dock: dock ?? {},
    windows: [],
    tickers: { 0: null, 1: null, 2: null, 3: null, 4: null },
    focusedId: null,
  });
  return {
    capture: vi.fn(record),
    apply: vi.fn(),
    reset: vi.fn(() => useWindowsStore.getState().reset()),
    toggleMaximise: vi.fn(),
    toggleFloat: vi.fn(),
    focusDirection: vi.fn(),
    moveFocused: vi.fn(),
    resizeFocused: vi.fn(),
    cycleTab: vi.fn(),
  } as never;
}

const opened = () =>
  useWindowsStore.getState().windows.map((w) => (w.content.kind === "open" ? `${w.content.command} ${w.content.subpage}`.trim() : "?"));

beforeEach(() => useWindowsStore.getState().reset());

describe("presets", () => {
  it("are found by name in any case", () => {
    expect(PRESETS.map((p) => p.name)).toEqual(["BOOK", "REF", "RESEARCH", "PMDESK", "FXDESK", "RISKHEDGE", "OPTIONS", "MACROPOLY", "CALENDAR"]);
    expect(findPreset("book")?.name).toBe("BOOK");
    expect(findPreset("fxdesk")?.name).toBe("FXDESK");
    expect(findPreset("calendar")?.name).toBe("CALENDAR");
    expect(findPreset("nope")).toBeUndefined();
  });

  it("PMDESK includes TRADE SIGN and FXDESK opens FX, FX RATES and MACRO", () => {
    const pmdesk = findPreset("PMDESK")!;
    const fx = fixture({ command: "FX", group: "analytics", subpages: { "": { title: "FX", page }, RATES: { title: "Rates", page } } });
    const macro = fixture({ command: "MACRO", group: "analytics" });
    const portM = fixture({ command: "PORT", group: "reference" });
    const riskM = fixture({ command: "RISK", group: "analytics" });
    const attrM = fixture({ command: "ATTR", group: "analytics" });
    const monM = fixture({ command: "MON", group: "analytics" });
    const tradeM = fixture({ command: "TRADE", group: "operations", subpages: { "": { title: "Trades", page }, SIGN: { title: "Sign", page } } });

    applyPreset(pmdesk, reg(portM, riskM, attrM, monM, tradeM), controller());
    expect(opened()).toEqual(["PORT", "RISK", "ATTR", "MON", "TRADE SIGN"]);

    useWindowsStore.getState().reset();
    applyPreset(findPreset("FXDESK")!, reg(fx, macro), controller());
    expect(opened()).toEqual(["FX", "FX RATES", "MACRO"]);
  });

  it("BOOK opens PORT then TRADE and sizes the split two to one", () => {
    const dock = { grid: { root: { type: "branch", size: 900, data: [{ type: "leaf", size: 450 }, { type: "leaf", size: 450 }] } } };
    const c = controller(dock);
    const r = applyPreset(findPreset("BOOK")!, reg(port, trade), c);
    expect(c.reset).toHaveBeenCalled();
    expect(opened()).toEqual(["PORT", "TRADE"]);
    expect(r).toEqual({ opened: 2, skipped: [] });
    const applied = c.apply.mock.calls[0]![0] as LayoutRecord;
    const sizes = ((applied.dock as typeof dock).grid.root.data as { size: number }[]).map((n) => n.size);
    expect(sizes).toEqual([600, 300]);
  });

  it("skips commands the registry lacks and does not size a partial preset", () => {
    const c = controller();
    const r = applyPreset(findPreset("BOOK")!, reg(port), c);
    expect(opened()).toEqual(["PORT"]);
    expect(r).toEqual({ opened: 1, skipped: ["TRADE"] });
    expect(c.apply).not.toHaveBeenCalled();
  });

  it("opens nothing when no command exists", () => {
    const r = applyPreset(findPreset("BOOK")!, reg(), controller());
    expect(r.opened).toBe(0);
    expect(opened()).toEqual([]);
  });

  it("REF uses SEC DES when it exists", () => {
    applyPreset(findPreset("REF")!, reg(secDes), controller());
    expect(opened()).toEqual(["SEC", "SEC DES", "SEC PRICE"]);
  });

  it("REF falls back to SEC List without DES, and skips PRICE when missing", () => {
    applyPreset(findPreset("REF")!, reg(secNoDes), controller());
    expect(opened()).toEqual(["SEC", "SEC", "SEC PRICE"]);
    useWindowsStore.getState().reset();
    const bare = fixture({ ...secBase });
    const r = applyPreset(findPreset("REF")!, reg(bare), controller());
    expect(opened()).toEqual(["SEC", "SEC"]);
    expect(r.skipped).toEqual(["SEC PRICE"]);
  });

  it("places the right-hand windows as a split, then a tab of that window", () => {
    applyPreset(findPreset("REF")!, reg(secDes), controller());
    const [a, b, c] = useWindowsStore.getState().windows.map((w) => w.id);
    expect(takePlacement(a!)).toEqual({ mode: "split", referenceId: null });
    expect(takePlacement(b!)).toEqual({ mode: "split", referenceId: a });
    expect(takePlacement(c!)).toEqual({ mode: "tab", referenceId: b });
  });
});
