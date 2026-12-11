import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getDockController,
  isLayoutRecord,
  LAYOUT_VERSION,
  onLayoutChange,
  setDockController,
  type LayoutRecord,
} from "./layout";
import { emitLayoutChange } from "./layoutEvents";
import { useWindowsStore, type LinkGroup, type WindowState } from "./windowsStore";

const s = () => useWindowsStore.getState();
const noTickers = (): Record<LinkGroup, string | null> => ({ 0: null, 1: null, 2: null, 3: null, 4: null });

function record(over: Partial<LayoutRecord> = {}): LayoutRecord {
  return {
    version: 1,
    dock: { grid: {}, panels: {} },
    windows: [
      { id: "w3", content: { kind: "open", command: "OPTS", subpage: "CHAIN", options: { exp: "Jan27" } }, ticker: "MSFT", takesTicker: true, linkGroup: 1 },
      { id: "w9", content: { kind: "help", command: null }, ticker: null, takesTicker: false, linkGroup: 0 },
    ],
    tickers: { ...noTickers(), 1: "MSFT" },
    focusedId: "w3",
    ...over,
  };
}

beforeEach(() => {
  s().reset();
  setDockController(null);
});

describe("isLayoutRecord", () => {
  it("accepts a good record and survives a JSON round trip", () => {
    expect(LAYOUT_VERSION).toBe(1);
    expect(isLayoutRecord(record())).toBe(true);
    expect(isLayoutRecord(JSON.parse(JSON.stringify(record())))).toBe(true);
  });

  it.each<[string, unknown]>([
    ["null", null],
    ["a string", "x"],
    ["wrong version", { ...record(), version: 2 }],
    ["no dock", { ...record(), dock: null }],
    ["windows not an array", { ...record(), windows: {} }],
    ["bad content kind", record({ windows: [{ ...record().windows[0]!, content: { kind: "nope" } as never }] })],
    ["bad link group", record({ windows: [{ ...record().windows[0]!, linkGroup: 7 as LinkGroup }] })],
    ["duplicate ids", record({ windows: [record().windows[0]!, record().windows[0]!] })],
    ["tickers missing a group", { ...record(), tickers: { 0: null } }],
    ["focused id not a string", { ...record(), focusedId: 4 }],
  ])("rejects %s", (_name, value) => {
    expect(isLayoutRecord(value)).toBe(false);
  });
});

describe("store round trip", () => {
  it("windows, tickers and focus survive capture then load, and new ids do not collide", () => {
    const rec = record();
    s().load(rec.windows as WindowState[], rec.tickers, rec.focusedId);
    const captured = {
      windows: s().windows.map(({ id, content, ticker, takesTicker, linkGroup }) => ({ id, content, ticker, takesTicker, linkGroup })),
      tickers: { ...s().tickers },
      focusedId: s().focusedId,
    };
    expect(captured).toEqual({ windows: rec.windows, tickers: rec.tickers, focusedId: "w3" });

    s().reset();
    s().load(captured.windows, captured.tickers, captured.focusedId);
    expect(s().windows).toEqual(rec.windows);
    expect(s().focusedId).toBe("w3");
    const next = s().openWindow({ content: { kind: "search", text: "X" } });
    expect(rec.windows.map((w) => w.id)).not.toContain(next);
    expect(next).toBe("w10");
  });
});

describe("controller registry and change events", () => {
  it("holds and clears the controller", () => {
    expect(getDockController()).toBeNull();
    const c = { } as never;
    setDockController(c);
    expect(getDockController()).toBe(c);
    setDockController(null);
    expect(getDockController()).toBeNull();
  });

  it("onLayoutChange fires on dock changes and window content changes, and unsubscribes", () => {
    const cb = vi.fn();
    const off = onLayoutChange(cb);
    emitLayoutChange();
    expect(cb).toHaveBeenCalledTimes(1);
    const id = s().openWindow({ content: { kind: "help", command: null } });
    expect(cb).toHaveBeenCalledTimes(2);
    s().navigate(id, { kind: "search", text: "Q" });
    expect(cb).toHaveBeenCalledTimes(3);
    off();
    emitLayoutChange();
    s().closeWindow(id);
    expect(cb).toHaveBeenCalledTimes(3);
  });
});
